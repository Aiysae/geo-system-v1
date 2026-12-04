"""Focused real-page geometry and settled-frame screenshots after the full browser suite."""
import json
import os
from pathlib import Path
import re
import sys
import traceback
from playwright.sync_api import sync_playwright, expect

data = json.loads(Path(sys.argv[1]).read_text())
origin, evidence, brand = data["origin"], Path(data["evidence"]), data["brands"][0]
assert origin.startswith("http://127.0.0.1:")
expect.set_options(timeout=60000)
shots, measurements, passed, issues = [], [], [], []


def route(kind):
    if kind == "workspace":
        return "/workspace?clientId=" + brand["id"] + "&module=article"
    if kind == "quota":
        return "/account/premium?brand=" + brand["id"]
    if kind == "cards":
        return "/account/premium/cards/" + brand["id"]
    return "/account/premium/" + brand["id"] + "/" + kind


def ready(page):
    page.wait_for_load_state("networkidle", timeout=90000)
    expect(page.get_by_role("button", name="切换当前客户", exact=True)).to_have_text(brand["name"])
    page.wait_for_function("() => {const a=[...document.querySelectorAll('aside img,main header img')];return a.length>0&&a.every(i=>i.complete&&i.naturalWidth>0)}")
    page.evaluate("() => document.fonts.ready")
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")


def screenshot(page, name, top=True):
    if top:
        page.locator("main").evaluate("e => e.scrollTo(0, 0)")
    page.evaluate("() => document.fonts.ready")
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
    page.screenshot(path=str(evidence / name), full_page=True, animations="disabled")
    shots.append(name)


with sync_playwright() as p:
    cache = Path.home() / ("Library/Caches/ms-playwright" if sys.platform == "darwin" else ".cache/ms-playwright")
    candidates = sorted(cache.glob("chromium_headless_shell-*/**/chrome-headless-shell"), reverse=True)
    executable = os.environ.get("PLAYWRIGHT_CHROMIUM_EXECUTABLE") or (str(candidates[0]) if candidates else None)
    browser = p.chromium.launch(headless=True, executable_path=executable)
    context = browser.new_context(viewport={"width": 1440, "height": 1100})
    context.add_cookies([{"name": "geo_session", "value": data["cookies"]["owner"].split("=", 1)[1], "url": origin}])
    context.route("**/*", lambda r: r.continue_() if r.request.url.startswith((origin, "data:", "blob:")) else r.abort())
    page = context.new_page()
    page.set_default_timeout(60000)
    try:
        for kind in ["workspace", "site", "insights", "cards", "media", "quota", "brand"]:
            suffix = "?source=workspace" if kind in ["site", "media"] else ""
            page.goto(origin + route(kind) + suffix, wait_until="domcontentloaded", timeout=90000)
            ready(page)
            if kind == "workspace":
                expect(page.get_by_role("link", name="投放媒体", exact=True)).to_be_visible()
            if kind == "media":
                page.get_by_role("combobox", name="稿件来源", exact=True).select_option(data["outputs"][brand["id"]]["id"])
                expect(page.get_by_role("textbox", name="定稿正文", exact=True)).to_have_value(re.compile(re.escape(brand["body"])))
            account = page.get_by_role("button", name="账号菜单", exact=True)
            expect(account).to_be_visible()
            box = account.bounding_box()
            header = page.locator("main header").first.evaluate("e=>({left:e.getBoundingClientRect().left,right:e.getBoundingClientRect().right,clientWidth:e.clientWidth,scrollWidth:e.scrollWidth})")
            controls = page.locator("main header").first.locator("a,button").evaluate_all("els=>els.filter(e=>e.getBoundingClientRect().width>0).map(e=>({label:e.getAttribute('aria-label')||e.textContent.trim(),left:e.getBoundingClientRect().left,right:e.getBoundingClientRect().right}))")
            measurements.append({"kind": kind, "viewportWidth": 1440, "account": box, "header": header, "controls": controls})
            if box["x"] + box["width"] > 1441 or header["scrollWidth"] > header["clientWidth"] + 1:
                issues.append(kind + " 顶栏越出视口")
            screenshot(page, "desktop-" + kind + ".png")
            if kind == "site":
                page.get_by_role("region", name="自有域名", exact=True).scroll_into_view_if_needed()
                screenshot(page, "desktop-site-domain.png", top=False)
            if kind == "cards":
                page.get_by_role("combobox", name=re.compile("^资料类型")).select_option("recording")
                page.get_by_role("combobox", name=re.compile("^任务")).select_option("meeting")
                page.get_by_role("heading", name="制作办公交付物", exact=True).scroll_into_view_if_needed()
                screenshot(page, "desktop-employee-meeting.png", top=False)
                page.get_by_role("combobox", name=re.compile("^任务")).select_option("presentation")
                screenshot(page, "desktop-employee-ppt.png", top=False)
            if kind == "media":
                page.get_by_role("link", name="甲品牌已有见刊回执", exact=True).click()
                page.wait_for_url(lambda u: "order=" in u, timeout=90000)
                ready(page)
                page.locator("#media").scroll_into_view_if_needed()
                screenshot(page, "desktop-media-receipt.png", top=False)
        passed.append("1440px七类真实页面已等待字体、图片和绘制帧，输出完整导航截图与顶栏控件坐标")
        page.set_viewport_size({"width": 390, "height": 844})
        for kind in ["site", "insights", "cards", "media", "quota", "brand"]:
            page.goto(origin + route(kind), wait_until="domcontentloaded", timeout=90000)
            ready(page)
            screenshot(page, "mobile-" + kind + "-390px.png")
        page.get_by_role("button", name="打开功能导航", exact=True).click()
        page.locator("aside").evaluate("async e => {await new Promise(r=>requestAnimationFrame(r));await Promise.all(e.getAnimations().map(a=>a.finished.catch(()=>{})))}")
        page.wait_for_function("() => {const r=document.querySelector('aside').getBoundingClientRect();return Math.abs(r.x)<0.5 && Math.abs(r.width-248)<0.5}")
        drawer = page.locator("aside").evaluate("e=>e.getBoundingClientRect().toJSON()")
        selector = page.get_by_role("button", name="切换当前客户", exact=True).evaluate("e=>e.getBoundingClientRect().toJSON()")
        measurements.append({"kind": "mobile-drawer", "viewportWidth": 390, "drawer": drawer, "brandSelector": selector})
        assert abs(drawer["x"]) < 0.5 and abs(drawer["width"] - 248) < 0.5, drawer
        assert selector["x"] >= 0 and selector["right"] <= 248, selector
        screenshot(page, "mobile-navigation-390px.png")
        passed.append("390px抽屉已完成300ms过渡，x=0/宽248且品牌选择完整可见；六页补截图均为稳定帧")
    except Exception:
        issues.append(traceback.format_exc())
        page.screenshot(path=str(evidence / "geometry-failure.png"), full_page=True, animations="disabled")
        raise
    finally:
        (evidence / "header-geometry.json").write_text(json.dumps(measurements, ensure_ascii=False, indent=2))
        (evidence / "browser-results.json").write_text(json.dumps({"passed": passed, "screenshots": shots, "issues": issues}, ensure_ascii=False, indent=2))
        browser.close()
    print(json.dumps({"passed": passed, "issues": issues, "screenshots": len(shots)}, ensure_ascii=False), flush=True)
    assert not issues, issues
