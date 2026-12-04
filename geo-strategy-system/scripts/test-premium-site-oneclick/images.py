"""Manual image acceptance for the existing loopback demo; never invokes a model.

Run only after the image-enabled local build is ready:
  python3 scripts/test-premium-site-oneclick/images.py --run-local
"""
import argparse
import copy
import json
import re
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, urlsplit

from playwright.sync_api import expect, sync_playwright


REPO = Path(__file__).resolve().parents[2]
ROOT = REPO / "tmp/site-oneclick-20261109/live"
OUT = ROOT / "evidence"
EXPECTED_CREDITS = {"expired": 0, "granted": 60000, "held": 0, "spent": 21, "available": 59979}


def without_images(layout):
    result = copy.deepcopy(layout)
    result.pop("images", None)
    for page in result.get("pages", []):
        page.pop("image", None)
    return result


def audit():
    result = subprocess.run(
        ["node", "scripts/test-premium-site-oneclick/run.mjs", "audit"],
        cwd=REPO, capture_output=True, text=True, timeout=60,
    )
    assert result.returncode == 0, "Local ledger audit failed; inspect private/audit.log"
    data = json.loads((OUT / "audit.json").read_text())
    return {key: data[key] for key in ("ordinary", "balances", "usageSummary")}


def make_material(page, name, variant, square=False):
    """Render an explicitly labelled neutral local screenshot, not a company photo."""
    width, height = (560, 560) if square else (1600, 900)
    material_id = datetime.now(timezone.utc).strftime("%H%M%S%f")
    page.set_viewport_size({"width": width, "height": height})
    page.set_content(f"""<!doctype html><html lang="zh-CN"><meta charset="utf-8">
      <style>*{{box-sizing:border-box}}body{{margin:0;background:#eaf2ee;color:#153b33;font-family:Arial,sans-serif}}
      main{{position:relative;width:100vw;height:100vh;overflow:hidden;background:linear-gradient(130deg,#edf3ec,#cadbd4)}}
      .frame{{position:absolute;inset:8%;border:1px solid #789c8d55}}
      .block{{position:absolute;bottom:12%;width:22%;background:linear-gradient(95deg,#436f63,#86a99c);box-shadow:20px 14px 0 #aec8bd}}
      .one{{left:20%;height:{35 + variant * 4}%}}.two{{left:45%;height:55%}}.three{{left:70%;height:30%}}
      .line{{position:absolute;width:85%;height:1px;left:7%;bottom:12%;background:#719186}}
      header{{position:absolute;z-index:1;top:9%;left:9%;max-width:76%}}small{{font-size:{18 if square else 22}px;letter-spacing:3px}}
      h1{{font-size:{30 if square else 52}px;line-height:1.35;margin:20px 0 12px;font-weight:500}}
      p{{font-size:{17 if square else 25}px;line-height:1.7;margin:0}}footer{{position:absolute;bottom:4%;left:9%;font-size:{13 if square else 18}px;color:#456b60}}
      </style><main><div class="frame"></div><div class="block one"></div><div class="block two"></div>
      <div class="block three"></div><div class="line"></div><header><small>LOCAL IMAGE PREVIEW · {variant:02d}</small>
      <h1>{'通用测试标记' if square else '空间 · 结构 · 秩序'}</h1><p>本地图片展示验收素材</p></header>
      <footer>{'非企业官方 Logo' if square else '通用几何示意图 · 非企业项目实拍'} · {material_id}</footer></main></html>""", wait_until="load")
    path = OUT / "image-fixtures" / name
    path.parent.mkdir(parents=True, exist_ok=True)
    page.screenshot(path=str(path), animations="disabled")
    return path


def loaded_images(page, scope="body"):
    images = page.locator(scope).locator("img[src*='/images/amia_']")
    result = []
    for image in images.all():
        image.scroll_into_view_if_needed()
        image.evaluate("async image => { await image.decode(); }")
        value = image.evaluate("image => ({src:image.getAttribute('src'),alt:image.alt,width:image.naturalWidth,height:image.naturalHeight})")
        assert value["width"] > 0 and value["height"] > 0, value
        assert value["alt"], value
        result.append(value)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-local", action="store_true", help="Execute on the prepared loopback-only demo")
    args = parser.parse_args()
    if not args.run_local:
        parser.print_help()
        return
    data = json.loads((ROOT / "private/browser.json").read_text())
    origin, client = data["origin"], data["brand"]["id"]
    assert urlsplit(origin).hostname == "127.0.0.1"
    assert client == "mingkang-oneclick-local"
    endpoint = f"/api/account/premium/{client}/site"
    builder = endpoint + "/builder"
    report = {"status": "running", "checkedAt": datetime.now(timezone.utc).isoformat(),
              "origin": origin, "clientId": client, "checks": [], "screenshots": [],
              "materialNote": "Playwright 渲染的本地通用几何示意图；非企业官方 Logo、非企业项目实拍。"}
    before_audit = audit()
    report["ledgerBefore"] = before_audit
    changed, successful = False, False
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        owner = browser.new_context(viewport={"width": 1440, "height": 1000},
                                    storage_state=str(ROOT / "private/storage-state.json"))
        guest = browser.new_context(viewport={"width": 1440, "height": 1000})
        blocked = []

        def local_requests(route):
            request = route.request
            address = urlsplit(request.url)
            if f"{address.scheme}://{address.netloc}" != origin:
                route.abort()
                return
            permitted = request.method in ("GET", "HEAD")
            if request.method == "POST" and address.path == endpoint + "/images":
                permitted = True
            elif request.method == "POST" and address.path == builder:
                permitted = (request.post_data_json or {}).get("action") in ("builderEdit", "builderPublish")
            if permitted:
                route.continue_()
            else:
                blocked.append({"method": request.method, "path": address.path})
                route.abort()

        owner.route("**/*", local_requests)
        guest.route("**/*", local_requests)
        editor, public = owner.new_page(), guest.new_page()
        errors = []
        public.on("pageerror", lambda error: errors.append(str(error)))

        def get(path):
            response = owner.request.get(origin + path)
            assert response.ok, (path, response.status)
            return response.json()

        def post(payload):
            assert payload["action"] in ("builderEdit", "builderPublish")
            response = owner.request.post(origin + builder, data=payload, headers={"Origin": origin})
            assert response.ok, (payload["action"], response.status, response.text()[:250])
            return response.json()

        before = get(builder)
        original = copy.deepcopy(before["draft"]["layout"])
        assert before["draft"]["publishedVersion"] == before["draft"]["version"], "Start with a published draft"
        assert before["credits"] == EXPECTED_CREDITS, before["credits"]
        assert get("/api/credits")["credits"] == 0
        site_id = before["config"]["siteId"]
        home = f"/premium-public/{site_id}"
        image_api = f"/api/premium-public/sites/{site_id}/images/"
        detail_slug = next(page["slug"] for page in original["pages"] if page.get("kind") == "service")
        report["publicUrl"] = origin + home
        assets = {}

        def edit(layout, allow_section_visibility=False):
            nonlocal changed
            current = get(builder)
            def unchanged_content(value):
                value = without_images(value)
                if allow_section_visibility:
                    original_nav = {item["key"]: item for item in original["nav"]}
                    for item in value["nav"]:
                        if item["key"] in ("products", "cases", "about"):
                            item["visible"] = original_nav[item["key"]]["visible"]
                return value == without_images(original)
            assert unchanged_content(current["draft"]["layout"]), "Website text changed concurrently"
            assert unchanged_content(layout), "Only image fields and the explicit section visibility check may change"
            saved = post({"action": "builderEdit", "version": current["draft"]["version"], "layout": layout})
            changed = True
            assert saved["credits"] == EXPECTED_CREDITS
            return saved

        def publish(saved):
            result = post({"action": "builderPublish", "version": saved["draft"]["version"], "liveRevision": saved["liveRevision"]})
            assert result["credits"] == EXPECTED_CREDITS
            return result

        def upload(path, alt):
            response = owner.request.post(origin + endpoint + "/images", data=path.read_bytes(), headers={
                "Origin": origin, "Content-Type": "image/png", "X-File-Name": quote(path.name, safe="")})
            assert response.ok, (response.status, response.text()[:250])
            image = response.json()["image"]
            assert re.fullmatch(r"amia_[a-f0-9]{32}", image["assetId"])
            return {"assetId": image["assetId"], "alt": alt}

        def upload_in_editor(label, path):
            nonlocal changed
            expect(editor.get_by_label(label, exact=True)).to_be_enabled()
            with editor.expect_response(lambda response: response.url == origin + builder
                                        and response.request.method == "POST"
                                        and response.request.post_data_json.get("action") == "builderEdit", timeout=30000) as saved_event:
                with editor.expect_response(lambda response: response.url == origin + endpoint + "/images"
                                            and response.request.method == "POST", timeout=30000) as uploaded_event:
                    editor.get_by_label(label, exact=True).set_input_files(str(path))
            assert uploaded_event.value.ok, uploaded_event.value.status
            assert saved_event.value.ok, saved_event.value.status
            changed = True
            return saved_event.value.json()["draft"]["layout"]

        def image_status(image, expected):
            response = guest.request.get(origin + image_api + image["assetId"])
            assert response.status == expected, (image["assetId"], response.status, expected)
            if expected == 200:
                assert response.headers.get("content-type", "").startswith("image/")
                assert len(response.body()) > 0

        def visit(path, expected_ids):
            assert public.goto(origin + path, wait_until="networkidle").status == 200
            loaded = loaded_images(public)
            for asset_id in expected_ids:
                assert any(asset_id in image["src"] for image in loaded), (path, asset_id, loaded)
            assert public.evaluate("document.documentElement.scrollWidth <= innerWidth"), "Horizontal overflow"
            return loaded

        try:
            materials_page = guest.new_page()
            logo_file = make_material(materials_page, "本地验收通用标记-非企业官方Logo.png", 1, square=True)
            hero_a = make_material(materials_page, "本地验收首页示意图-A.png", 2)
            hero_b = make_material(materials_page, "本地验收首页示意图-B.png", 3)
            section_file = make_material(materials_page, "本地验收栏目示意图-非项目实拍.png", 4)
            materials_page.close()

            # Exercise each real file input and its normal automatic draft save.
            editor.goto(origin + f"/account/premium/{client}/site?tab=editor", wait_until="networkidle")
            expect(editor.get_by_role("heading", name="预览与修改", exact=True)).to_be_visible()
            editor.get_by_label("编辑页面", exact=True).select_option("")
            uploaded = upload_in_editor("选择企业 Logo文件", logo_file)
            assets["logo"] = uploaded["images"]["logo"]
            assert "非企业官方" in assets["logo"]["alt"]
            preview_images = loaded_images(editor, "[data-site-preview]")
            assert any(assets["logo"]["assetId"] in image["src"] for image in preview_images)
            uploaded = upload_in_editor("选择首页主图文件", hero_a)
            assets["heroA"] = uploaded["images"]["hero"]
            editor.locator("#site-draft-fields").get_by_role("button", name="产品与服务", exact=True).click()
            uploaded = upload_in_editor("选择栏目配图文件", section_file)
            assets["section"] = uploaded["images"]["products"]
            editor.get_by_label("编辑页面", exact=True).select_option(detail_slug)
            uploaded = upload_in_editor("选择页面封面文件", section_file)
            cover = next(page["image"] for page in uploaded["pages"] if page["slug"] == detail_slug)
            assert cover["assetId"] == assets["section"]["assetId"], "Identical local material should reuse the existing asset"
            report["checks"].append("Logo、首页图、栏目图、页面封面 4 个真实上传入口均自动保存到对应字段，私有预览显示图片")
            assets["heroB"] = upload(hero_b, "本地验收首页示意图；通用几何示意，非企业项目实拍")
            draft = copy.deepcopy(original)
            draft["images"] = {**draft.get("images", {}), "logo": assets["logo"], "hero": assets["heroA"],
                               **{slot: assets["section"] for slot in ("products", "cases", "about")}}
            next(page for page in draft["pages"] if page["slug"] == detail_slug)["image"] = assets["section"]
            saved = edit(draft)
            for image in assets.values():
                assert owner.request.get(origin + endpoint + "/images/" + image["assetId"]).status == 200
                image_status(image, 404)
            old_html = guest.request.get(origin + home).text()
            assert not any(image["assetId"] in old_html for image in assets.values())
            report["checks"].append("新图片仅授权账号可读；草稿图片匿名 404，公开网站保持原内容")

            editor.reload(wait_until="networkidle")
            editor.get_by_label("预览页面", exact=True).select_option("")
            home_preview = loaded_images(editor, "[data-site-preview]")
            for key in ("logo", "heroA", "section"):
                assert any(assets[key]["assetId"] in image["src"] for image in home_preview)
            editor.get_by_label("预览页面", exact=True).select_option(detail_slug)
            detail_preview = loaded_images(editor, "[data-site-preview]")
            assert any(assets["section"]["assetId"] in image["src"] for image in detail_preview)
            report["draftPreview"] = {"home": home_preview, "detail": detail_preview}
            editor.screenshot(path=str(OUT / "13-image-editor-preview.png"), full_page=True, animations="disabled")
            editor.get_by_label("编辑页面", exact=True).select_option("")
            editor.locator("#site-draft-fields").get_by_role("button", name="首页简介", exact=True).click()
            editor.locator("#site-draft-fields").get_by_role("heading", name="企业 Logo", exact=True).scroll_into_view_if_needed()
            editor.screenshot(path=str(OUT / "14-image-upload-entry.png"), animations="disabled")

            # Confirm once through the actual publish UI; later revisions use the same API.
            editor.get_by_role("button", name="前往确认发布", exact=True).click()
            editor.get_by_label("我已检查网站内容，确认对外发布", exact=True).check()
            with editor.expect_response(lambda response: response.url == origin + builder
                                        and response.request.method == "POST"
                                        and response.request.post_data_json.get("action") == "builderPublish") as published_event:
                editor.get_by_role("button", name="确认发布官网", exact=True).click()
            assert published_event.value.ok, published_event.value.status
            for key in ("logo", "heroA", "section"):
                image_status(assets[key], 200)
            image_status(assets["heroB"], 404)
            report["publishedImages"] = visit(home, [assets[key]["assetId"] for key in ("logo", "heroA", "section")])
            report["publishedDetailImages"] = visit(home + "/pages/" + detail_slug, [assets["section"]["assetId"]])
            report["checks"].append("确认发布后 Logo、首页图、3 个栏目图及详情封面公开可读，均无破图")

            hidden = copy.deepcopy(draft)
            for item in hidden["nav"]:
                if item["key"] in ("products", "cases", "about"):
                    item["visible"] = False
            publish(edit(hidden, allow_section_visibility=True))
            image_status(assets["section"], 404)
            image_status(assets["heroA"], 200)
            assert guest.request.get(origin + home + "/pages/" + detail_slug).status == 404
            publish(edit(draft, allow_section_visibility=True))
            image_status(assets["section"], 200)
            report["checks"].append("隐藏配图所在的全部栏目后图片匿名 404，恢复栏目并发布后图片 200")

            replacement = copy.deepcopy(draft)
            replacement["images"]["hero"] = assets["heroB"]
            saved = edit(replacement)
            image_status(assets["heroA"], 200)
            image_status(assets["heroB"], 404)
            assert assets["heroA"]["assetId"] in guest.request.get(origin + home).text()
            publish(saved)
            image_status(assets["heroA"], 404)
            image_status(assets["heroB"], 200)
            html = guest.request.get(origin + home).text()
            assert assets["heroB"]["assetId"] in html and assets["heroA"]["assetId"] not in html
            report["checks"].append("替换图片先进入草稿；发布前旧图保留，确认发布后切换且旧图匿名 404")

            rejected = []
            for name, mime, body, expected in [
                ("invalid.svg", "image/svg+xml", b"<svg xmlns='http://www.w3.org/2000/svg'/>", (400, 415)),
                ("fake.png", "image/png", b"This is not an image.", (400, 415)),
                ("too-large.png", "image/png", b"\x89PNG\r\n\x1a\n" + bytes(12 * 1024 * 1024), (413,)),
            ]:
                response = owner.request.post(origin + endpoint + "/images", data=body, headers={
                    "Origin": origin, "Content-Type": mime, "X-File-Name": quote(name, safe="")})
                assert response.status in expected, (name, response.status)
                rejected.append({"file": name, "bytes": len(body), "status": response.status})
            current = get(builder)
            foreign = copy.deepcopy(current["draft"]["layout"])
            foreign["images"]["hero"] = {"assetId": "amia_" + "0" * 32, "alt": "不存在的图片引用"}
            response = owner.request.post(origin + builder, data={"action": "builderEdit", "version": current["draft"]["version"], "layout": foreign}, headers={"Origin": origin})
            assert response.status in (400, 403, 404), response.status
            assert get(builder)["draft"] == current["draft"], "Rejected reference changed the draft"
            rejected.append({"case": "unknown-or-unassociated-asset-reference", "status": response.status})
            report["rejectedInputs"] = rejected
            report["checks"].append("SVG、伪图片、12 MiB 超限文件及不存在/未关联图片引用均被拒绝")

            # Preserve every original content field; retain only an explicitly neutral hero.
            final_layout = copy.deepcopy(original)
            final_layout["images"] = {**final_layout.get("images", {}), "hero": assets["heroB"]}
            final_layout["images"].pop("logo", None)
            publish(edit(final_layout))
            for key in ("logo", "heroA", "section"):
                image_status(assets[key], 404)
            image_status(assets["heroB"], 200)
            report["desktopImages"] = visit(home, [assets["heroB"]["assetId"]])
            public.evaluate("scrollTo(0,0)")
            public.screenshot(path=str(OUT / "11-website-images-desktop.png"), full_page=True, animations="disabled")
            public.set_viewport_size({"width": 390, "height": 844})
            report["mobileImages"] = visit(home, [assets["heroB"]["assetId"]])
            public.evaluate("scrollTo(0,0)")
            public.screenshot(path=str(OUT / "12-website-images-mobile.png"), full_page=True, animations="disabled")
            domain = get(endpoint).get("domain")
            if domain and domain.get("verifiedAt"):
                custom = {"hostname": domain["hostname"], "status": "passed", "requests": []}
                for path in ("/", "/pages/" + detail_slug, image_api + assets["heroB"]["assetId"]):
                    response = guest.request.get(origin + path, headers={"Host": domain["hostname"]})
                    assert response.status == 200, (path, response.status)
                    custom["requests"].append({"path": path, "status": response.status})
                report["customHostname"] = custom
            else:
                report["customHostname"] = {"status": "not-run", "reason": "现有本机 fixture 未绑定已验证的自定义域名；测试未新增域名绑定。"}
            after = get(builder)
            assert after["draft"]["layout"] == final_layout
            assert after["draft"]["version"] == after["draft"]["publishedVersion"]
            assert after["credits"] == EXPECTED_CREDITS and get("/api/credits")["credits"] == 0
            assert not errors, errors
            assert not blocked, blocked
            report.update({"assets": assets, "credits": after["credits"], "ordinary": 0,
                           "contentPreserved": True, "logoRemoved": True, "retainedImage": "neutral-local-test-hero",
                           "pageErrors": errors, "blockedUnexpectedMutations": blocked,
                           "screenshots": ["11-website-images-desktop.png", "12-website-images-mobile.png", "13-image-editor-preview.png", "14-image-upload-entry.png"]})
            report["checks"].append("移除并发布后旧图片匿名 404；最终移除测试 Logo、保留中性首页图，正文及 7 个页面完整保留")
            report["checks"].append("1440px 桌面及 390px 手机无横向溢出、无破图、无浏览器脚本错误")
            successful = True
        except Exception as error:
            report["error"] = f"{type(error).__name__}: {str(error)[:1000]}"
            report["failedStatePreserved"] = changed
            try:
                editor.screenshot(path=str(OUT / "images-failure.png"), animations="disabled")
            except Exception:
                pass
            raise
        finally:
            browser.close()
            report["status"] = "passed" if successful else "failed"
            try:
                after_audit = audit()
                report["ledgerAfter"] = after_audit
                assert after_audit == before_audit, "Credits or AI usage changed during manual image acceptance"
                report["additionalModelCalls"] = 0
                report["checks"].append("前后账本一致：普通余额 0、高级积分 59979，AI usage 无新增")
            except Exception as error:
                report["status"] = "failed"
                report["ledgerError"] = f"{type(error).__name__}: {str(error)[:500]}"
                successful = False
            (OUT / "images-acceptance.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    assert successful, "Image acceptance failed; see evidence/images-acceptance.json"
    print(json.dumps({key: report[key] for key in ("status", "checks", "credits", "ordinary", "additionalModelCalls", "screenshots")}, ensure_ascii=False))


if __name__ == "__main__":
    main()
