"""Read-only final display check after the manual-image acceptance has passed."""
import argparse
import json
from datetime import datetime, timezone
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright
from images import ROOT, OUT, EXPECTED_CREDITS, audit, loaded_images


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-local", action="store_true")
    if not parser.parse_args().run_local:
        parser.print_help()
        return
    config = json.loads((ROOT / "private/browser.json").read_text())
    origin, client = config["origin"], config["brand"]["id"]
    assert urlsplit(origin).hostname == "127.0.0.1" and client == "mingkang-oneclick-local"
    endpoint = f"/api/account/premium/{client}/site"
    report = {"status": "running", "checkedAt": datetime.now(timezone.utc).isoformat(),
              "origin": origin, "httpPolicy": "GET/HEAD only", "screenshots": []}
    before_audit = audit()
    report["ledgerBefore"] = before_audit
    blocked, errors = [], []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            owner = browser.new_context(viewport={"width": 1600, "height": 1200},
                                        storage_state=str(ROOT / "private/storage-state.json"))
            guest = browser.new_context(viewport={"width": 1440, "height": 1000})

            def allow_reads(route):
                request = route.request
                address = urlsplit(request.url)
                if f"{address.scheme}://{address.netloc}" == origin and request.method in ("GET", "HEAD"):
                    route.continue_()
                else:
                    if request.method not in ("GET", "HEAD"):
                        blocked.append({"method": request.method, "path": address.path})
                    route.abort()

            owner.route("**/*", allow_reads)
            guest.route("**/*", allow_reads)
            response = owner.request.get(origin + endpoint + "/builder")
            assert response.ok, response.status
            before = response.json()
            assert before["credits"] == EXPECTED_CREDITS
            assert before["draft"]["publishedVersion"] == before["draft"]["version"]
            layout = before["draft"]["layout"]
            assert not layout.get("images", {}).get("logo"), "The temporary test logo must be removed"
            hero = layout["images"]["hero"]
            site_id = before["config"]["siteId"]
            home = f"/premium-public/{site_id}"
            public = guest.new_page()
            public.on("pageerror", lambda error: errors.append(str(error)))

            def check_page(path, title):
                response = public.goto(origin + path, wait_until="networkidle")
                assert response.status == 200, (path, response.status)
                expect(public.get_by_role("heading", level=1)).to_have_text(title)
                images = loaded_images(public)
                assert public.evaluate("document.documentElement.scrollWidth <= innerWidth"), path
                return images

            def check_hero():
                image = public.locator(f"img[src*='{hero['assetId']}']")
                expect(image).to_have_count(1)
                fit = image.evaluate("img => ({objectFit:getComputedStyle(img).objectFit,width:img.naturalWidth,height:img.naturalHeight,boxWidth:img.clientWidth,boxHeight:img.clientHeight})")
                assert fit["objectFit"] == "contain", fit
                assert fit["width"] == 1600 and fit["height"] == 900, fit
                return fit

            report["desktopImages"] = check_page(home, before["config"]["displayName"])
            report["desktopHero"] = check_hero()
            public.evaluate("scrollTo(0,0)")
            public.screenshot(path=str(OUT / "11-website-images-desktop.png"), full_page=True, animations="disabled")
            public.screenshot(path=str(OUT / "15-website-images-hero.png"), animations="disabled")
            report["pages"] = []
            for content_page in layout.get("pages", []):
                path = home + "/pages/" + content_page["slug"]
                images = check_page(path, content_page["title"])
                report["pages"].append({"slug": content_page["slug"], "status": 200, "loadedImages": len(images)})
            assert len(report["pages"]) == 7
            public.set_viewport_size({"width": 390, "height": 844})
            report["mobileImages"] = check_page(home, before["config"]["displayName"])
            report["mobileHero"] = check_hero()
            public.evaluate("scrollTo(0,0)")
            public.screenshot(path=str(OUT / "12-website-images-mobile.png"), full_page=True, animations="disabled")
            editor = owner.new_page()
            editor.on("pageerror", lambda error: errors.append(str(error)))
            editor.goto(origin + f"/account/premium/{client}/site?tab=editor", wait_until="networkidle")
            expect(editor.get_by_role("heading", name="预览与修改", exact=True)).to_be_visible()
            expect(editor.get_by_role("button", name="上传企业 Logo", exact=True)).to_be_visible()
            editor.get_by_label("预览页面", exact=True).select_option("")
            editor.locator("#site-draft-fields").get_by_role("button", name="首页简介", exact=True).click()
            report["draftImages"] = loaded_images(editor, "[data-site-preview]")
            hero_upload = editor.get_by_role("region", name="首页主图", exact=True)
            preview = hero_upload.locator("img")
            preview.scroll_into_view_if_needed()
            preview.evaluate("async img => { await img.decode(); }")
            report["editorThumbnailFit"] = preview.evaluate("img => getComputedStyle(img).objectFit")
            assert report["editorThumbnailFit"] == "contain"
            editor.locator("[data-site-preview] [data-site-theme]").evaluate("element => { element.parentElement.scrollTop = 0; }")
            editor.locator("#site-draft-fields").evaluate("element => element.scrollIntoView({block:'start'})")
            editor.screenshot(path=str(OUT / "14-image-upload-entry.png"), animations="disabled")
            after = owner.request.get(origin + endpoint + "/builder").json()
            assert after["draft"] == before["draft"], "Read-only display check changed the draft"
            assert after["credits"] == EXPECTED_CREDITS
            assert owner.request.get(origin + "/api/credits").json()["credits"] == 0
            assert not blocked, blocked
            assert not errors, errors
            browser.close()
            report.update({"status": "passed", "credits": EXPECTED_CREDITS, "ordinary": 0,
                           "publicUrl": origin + home, "draftUnchanged": True,
                           "temporaryLogoRemoved": True, "blockedMutations": blocked, "pageErrors": errors,
                           "screenshots": ["11-website-images-desktop.png", "12-website-images-mobile.png",
                                           "14-image-upload-entry.png", "15-website-images-hero.png"]})
    except Exception as error:
        report["status"] = "failed"
        report["error"] = f"{type(error).__name__}: {str(error)[:1000]}"
        raise
    finally:
        try:
            report["ledgerAfter"] = audit()
            assert report["ledgerAfter"] == before_audit, "Credits or AI usage changed"
            report["additionalModelCalls"] = 0
        except Exception as error:
            report["status"] = "failed"
            report["ledgerError"] = f"{type(error).__name__}: {str(error)[:500]}"
        (OUT / "images-final-readonly.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    assert report["status"] == "passed", "See evidence/images-final-readonly.json"
    print(json.dumps({key: report[key] for key in ("status", "credits", "ordinary", "draftUnchanged", "additionalModelCalls", "screenshots")}, ensure_ascii=False))


if __name__ == "__main__":
    main()
