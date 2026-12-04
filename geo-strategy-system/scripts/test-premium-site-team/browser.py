"""Focused readonly team views; the full editor journey reuses site-builder/browser.py."""
import json
import os
import re
import sys
import traceback
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse

from playwright.sync_api import expect, sync_playwright

data = json.loads(Path(sys.argv[1]).read_text())
origin, evidence, brand = data["origin"], Path(data["evidence"]), data["brand"]
results = []
errors = []

with sync_playwright() as p:
    launch = {"headless": True}
    executable = os.environ.get("PLAYWRIGHT_CHROMIUM_EXECUTABLE")
    if not executable:
        cache = Path.home() / ("Library/Caches/ms-playwright" if sys.platform == "darwin" else ".cache/ms-playwright")
        candidates = sorted(cache.glob("chromium_headless_shell-*/**/chrome-headless-shell"), reverse=True)
        if candidates:
            executable = str(candidates[0])
    if executable:
        launch["executable_path"] = executable
    browser = p.chromium.launch(**launch)
    try:
        for label, actor, team_id in [("viewer", "teamViewer", data["teamId"]), ("expired-team", "teamMember", data["readOnlyTeamId"])]:
            context = browser.new_context(viewport={"width": 1440, "height": 1050})
            context.set_default_timeout(30000)
            context.add_cookies([{"name": "geo_session", "value": data["cookies"][actor].split("=", 1)[1], "url": origin}])
            context.route("**/*", lambda route: route.continue_() if route.request.url.startswith((origin, "data:", "blob:")) else route.abort())
            page = context.new_page()
            page.on("pageerror", lambda error: errors.append(str(error)))
            try:
                page.goto(origin + "/workspace?clientId=" + quote(brand["id"]) + "&teamId=" + quote(team_id) + "&module=article", wait_until="networkidle", timeout=90000)
                site_link = page.locator("aside").get_by_role("link", name="我的官网", exact=True)
                expect(site_link).to_be_visible()
                site_path = site_link.get_attribute("href")
                assert parse_qs(urlparse(site_path).query)["teamId"] == [team_id]
                site_link.click()
                page.wait_for_load_state("networkidle", timeout=90000)
                scope = page.get_by_role("region", name="AI 企业官网工作台", exact=True)
                expect(scope).to_be_visible()
                expect(page.get_by_text(re.compile("当前为只读访问，可查看官网与草稿预览"))).to_be_visible()
                if "--discover" not in sys.argv:
                    expect(scope.get_by_role("textbox", name="首页简介", exact=True)).to_be_disabled()
                    expect(scope.get_by_role("button", name="保存草稿", exact=True)).to_be_disabled()
                    scope.get_by_role("button", name="查看发布状态", exact=True).click()
                    expect(scope.get_by_role("button", name="确认发布官网", exact=True)).to_have_count(0)
                    expect(scope.get_by_role("link", name="打开已发布官网", exact=True)).to_be_visible()
                    scope.get_by_role("navigation", name="官网创建步骤").get_by_role("button", name=re.compile("预览与修改")).click()
                    scope.get_by_role("button", name="手机预览", exact=True).click()
                    expect(scope.locator("[data-site-preview=mobile]")).to_contain_text(data["fact"])
                    expect(page.locator("aside").get_by_role("link", name="客户线索", exact=True)).to_have_count(0)
                    expect(page.locator("aside").get_by_role("link", name="域名与客服设置", exact=True)).to_have_count(0)
                    response = context.request.post(origin + "/api/account/premium/" + brand["id"] + "/site/builder?teamId=" + quote(team_id),
                        headers={"origin": origin}, data={"action": "builderEdit", "version": 1, "layout": {"intro": "readonly write"}})
                    assert response.status == 403, response.text()
                (evidence / (label + "-page.html")).write_text(page.content())
                page.screenshot(path=str(evidence / (label + "-desktop.png")), full_page=True, animations="disabled")
                page.set_viewport_size({"width": 390, "height": 844})
                page.screenshot(path=str(evidence / (label + "-mobile.png")), full_page=True, animations="disabled")
                results.append({"actor": actor, "teamId": team_id, "case": label, "readOnly": True})
                print("BROWSER PASS", label + " 官网入口可见，预览可用，写入与敏感栏目受限", flush=True)
            except Exception:
                (evidence / (label + "-failure.txt")).write_text(traceback.format_exc())
                (evidence / (label + "-failure.html")).write_text(page.content())
                page.screenshot(path=str(evidence / (label + "-failure.png")), full_page=True)
                raise
            finally:
                context.close()
        assert errors == [], errors
        (evidence / "team-permission-results.json").write_text(json.dumps({"results": results, "pageErrors": errors}, ensure_ascii=False, indent=2))
    finally:
        browser.close()
