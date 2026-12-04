"""Local acceptance of standalone sites, image matching, and deployment handoff.
Uses the existing Mingkang Qwen output. Never invokes a model or external host.
"""
import copy
import json
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

REPO = Path(__file__).resolve().parents[2]
ROOT = REPO / "tmp/site-oneclick-20261109/live"
OUT = ROOT / "evidence"


def main():
    settings = json.loads((ROOT / "private/browser.json").read_text())
    origin, client = settings["origin"], settings["brand"]["id"]
    assert urlsplit(origin).hostname == "127.0.0.1" and client == "mingkang-oneclick-local"
    report = {"checkedAt": datetime.now(timezone.utc).isoformat(), "origin": origin,
              "checks": [], "screenshots": [], "newModelCalls": 0}
    base = f"/api/account/premium/{client}/site"
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        owner = browser.new_context(storage_state=str(ROOT / "private/storage-state.json"), viewport={"width": 1512, "height": 1040})
        guest = browser.new_context(viewport={"width": 1440, "height": 1000})
        errors, paid = [], []
        page, public = owner.new_page(), guest.new_page()
        page.on("pageerror", lambda value: errors.append(str(value)))

        def guard(route):
            url = urlsplit(route.request.url)
            if f"{url.scheme}://{url.netloc}" != origin:
                route.abort()
            elif route.request.method == "POST" and (route.request.post_data_json or {}).get("action") == "builderGenerate":
                paid.append(url.path)
                route.abort()
            else:
                route.continue_()

        owner.route("**/*", guard)
        guest.route("**/*", guard)

        def api(path, body=None, status=200):
            assert path.startswith(base) or path == "/api/credits"
            response = owner.request.get(origin + path) if body is None else owner.request.post(origin + path, data=body, headers={"Origin": origin})
            assert response.status == status, (path, response.status, response.text()[:300])
            return response.json()

        before = api(base + "/builder")
        assert before["draft"] and before["config"]["enabled"]
        credits = before["credits"]
        assert api("/api/credits")["credits"] == 0
        primary = before["config"]["siteId"]
        features = before["draft"]["layout"]["features"]
        assert features["cities"] and features["thirdParty"]
        collection = api(base + "/satellites", {"action": "sync", "version": before["draft"]["version"]})
        sites = collection["sites"]
        children = [site for site in sites if site["kind"] != "primary"]
        assert {site["kind"] for site in children} == {"city", "third-party"}, sites
        assert len({site["siteId"] for site in sites}) == len(sites)
        assert all(site["parentSiteId"] == primary for site in children)
        report["sites"] = sites
        report["checks"].append("城市/第三方各自拥有独立siteId与草稿；主站仍为原id")
        repeated = api(base + "/satellites", {"action": "sync", "version": before["draft"]["version"]})
        assert repeated["createdSiteIds"] == []
        api(base + "/satellites", {"action": "sync", "version": before["draft"]["version"] - 1}, 409)
        report["checks"].append("同步幂等、旧草稿版本冲突保护")

        auto = api(base + "/auto-images", {"version": before["draft"]["version"]})
        assert auto["credits"] == 0
        assert auto["view"]["credits"] == credits
        assert auto["view"]["draft"]["layout"].get("images", {}).get("hero") == before["draft"]["layout"].get("images", {}).get("hero")
        report["automaticImages"] = {key: auto[key] for key in ("selected", "unchanged", "missing", "available", "credits", "message")}
        report["checks"].append("自动配图免费且保留现有手动主图；缺图明确列出")

        for site in children:
            sid = site["siteId"]
            suffix = f"?siteId={sid}"
            child = api(base + "/builder" + suffix)
            original = copy.deepcopy(child["draft"]["layout"])
            edited = copy.deepcopy(original)
            edited["intro"] += "\n\n本地验收临时修改：验证独立编辑。"
            changed = api(base + "/builder" + suffix, {"action": "builderEdit", "version": child["draft"]["version"], "layout": edited})
            api(base + "/satellites", {"action": "sync", "version": auto["view"]["draft"]["version"]})
            assert api(base + "/builder" + suffix)["draft"]["layout"] == changed["draft"]["layout"]
            assert api(base + "/builder")["draft"] == auto["view"]["draft"]
            restored = api(base + "/builder" + suffix, {"action": "builderEdit", "version": changed["draft"]["version"], "layout": original})
            published = api(base + "/builder" + suffix, {"action": "builderPublish", "version": restored["draft"]["version"], "liveRevision": restored["liveRevision"]})
            assert published["config"]["enabled"] and published["draft"]["publishedVersion"] == published["draft"]["version"]
            assert published["credits"] == credits
            report["checks"].append(site["kind"] + "：单独编辑、同步保留修改、单独发布、主站不变")
            public.goto(origin + f"/premium-public/{sid}", wait_until="networkidle")
            expect(public.locator("h1")).to_be_visible()
            canonical = public.locator('link[rel="canonical"]').get_attribute("href")
            assert sid in canonical and primary not in canonical
            assert public.locator('script[type="application/ld+json"]').count() > 0
            assert guest.request.get(origin + f"/premium-public/{sid}/sitemap.xml").ok
            public.screenshot(path=str(OUT / ("expansion-" + site["kind"] + ".png")), full_page=True, animations="disabled")
            report["screenshots"].append(str(OUT / ("expansion-" + site["kind"] + ".png")))
            report["checks"].append(site["kind"] + "：独立公开页、canonical、结构化数据和sitemap")

            page.goto(origin + f"/account/premium/{client}/site?siteId={sid}&tab=editor", wait_until="networkidle")
            expect(page.get_by_role("navigation", name="切换网站")).to_be_visible()
            expect(page.get_by_role("button", name="手机预览")).to_be_visible()
            page.get_by_role("button", name="手机预览").click()
            expect(page.locator('[data-site-preview="mobile"]')).to_be_visible()
            page.get_by_role("link", name="设置", exact=True).last.click()
            page.wait_for_load_state("networkidle")
            assert f"siteId={sid}" in page.url
            expect(page.get_by_role("region", name="自动上线")).to_be_visible()
            report["checks"].append(site["kind"] + "：工作台切换、手机预览、设置导航保留选站")

        not_owned = "f" * 32
        assert owner.request.get(origin + base + f"/builder?siteId={not_owned}").status in (403, 404)
        assert guest.request.get(origin + base + "/builder").status == 401
        report["checks"].append("未登录和越权siteId拦截")
        hosting = api(base + "/deployment", {"action": "deploy"})
        assert hosting["status"] == "unconfigured" and hosting["checks"]
        assert api(base + "/deployment")["status"] == "unconfigured"
        report["hosting"] = hosting
        report["checks"].append("未配置公网托管时明确待配置，不误报已上线；GET不发起部署")
        final = api(base + "/builder")
        assert final["credits"] == credits and api("/api/credits")["credits"] == 0
        assert final["config"] == before["config"]
        assert final["liveRevision"] == before["liveRevision"]
        assert not paid and not errors, {"paid": paid, "pageErrors": errors}
        report["ledgerBefore"] = credits
        report["ledgerAfter"] = final["credits"]
        report["ordinaryBalance"] = 0
        # Simulate a list loaded before a newer saved draft, then use the real sync API.
        list_reads = 0

        def older_collection(route):
            nonlocal list_reads
            if route.request.method == "GET":
                list_reads += 1
                if list_reads == 1:
                    response = route.fetch()
                    old = response.json()
                    old["sourceVersion"] -= 1
                    route.fulfill(response=response, json=old)
                    return
            route.continue_()

        page.route("**/site/satellites", older_collection)
        page.goto(origin + f"/account/premium/{client}/site?tab=editor", wait_until="networkidle")
        page.get_by_role("button", name="整理独立站 · 免费").click()
        expect(page.get_by_role("status").filter(has_text="独立站已在列表中，原有修改均保留")).to_be_visible()
        assert list_reads >= 2
        page.unroute("**/site/satellites", older_collection)
        report["checks"].append("列表版本落后时整理独立站自动读取最新草稿，无需刷新页面")
        page.screenshot(path=str(OUT / "expansion-workbench.png"), full_page=True, animations="disabled")
        public.goto(origin + f"/premium-public/{primary}", wait_until="networkidle")
        for site in children:
            expect(public.locator(f'a[href="{origin}/premium-public/{site["siteId"]}"]').first).to_be_visible()
        report["checks"].append("主站城市/行业参考卡片直达已发布独立站，旧内页仍保留")
        public.screenshot(path=str(OUT / "expansion-main-site.png"), full_page=True, animations="disabled")
        report["screenshots"] += [str(OUT / "expansion-workbench.png"), str(OUT / "expansion-main-site.png")]
        report["checks"].append("普通余额0，拆站/配图/修改/发布/上线检查前后高级版积分一致，无新模型调用")
        browser.close()
    report["status"] = "passed"
    (OUT / "expansion-browser.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps({"status": "passed", "checks": len(report["checks"]), "evidence": str(OUT / "expansion-browser.json")}, ensure_ascii=False))


if __name__ == "__main__":
    main()
