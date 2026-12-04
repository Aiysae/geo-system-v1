"""One visual/icon sweep of the existing disposable workspace fixture."""
import json
import os
from pathlib import Path
import sys
import traceback
from urllib.parse import quote, urlparse

from playwright.sync_api import expect, sync_playwright


data = json.loads(Path(sys.argv[1]).read_text())
dom_only = "--dom-only" in sys.argv[2:]
origin, evidence, brand = data["origin"], Path(data["evidence"]), data["brands"][0]
assert urlparse(origin).hostname == "127.0.0.1"
expect.set_options(timeout=60000)
shots, measurements, passed, issues, page_errors, blocked_remote = [], [], [], [], [], []


def save_results():
    (evidence / "icon-geometry.json").write_text(json.dumps(measurements, ensure_ascii=False, indent=2))
    (evidence / "browser-results.json").write_text(json.dumps({
        "passed": passed, "screenshots": shots, "issues": issues,
        "pageErrors": page_errors, "blockedRemote": blocked_remote, "framesChecked": len(measurements),
    }, ensure_ascii=False, indent=2))


def settle(page):
    page.wait_for_load_state("networkidle", timeout=90000)
    page.evaluate("() => document.fonts.ready")
    page.wait_for_function("() => [...document.images].filter(i => i.getBoundingClientRect().width > 0).every(i => i.complete)")
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")


def capture(page, name):
    settle(page)
    result = page.evaluate("""() => {
      const visible = e => {
        const r=e.getBoundingClientRect();
        return e.checkVisibility({checkVisibilityCSS:true,checkOpacity:true}) && r.width>0 && r.height>0 && r.right>0 && r.left<innerWidth && r.bottom>0 && r.top<innerHeight;
      };
      const name = e => e.getAttribute('aria-label') ||
        (e.getAttribute('aria-labelledby')||'').split(/\\s+/).map(id=>document.getElementById(id)?.textContent||'').join(' ').trim() ||
        (e.innerText||'').trim() || e.getAttribute('title') || [...e.querySelectorAll('img')].map(i=>i.alt).join(' ').trim();
      const controls = [...document.querySelectorAll('button,a,[role=button]')].filter(e=>visible(e)&&e.querySelector('svg,img')&&!e.closest('nextjs-portal'));
      const icons = [...document.querySelectorAll('[data-module-icon]')].filter(visible).map(e=>{
        const r=e.getBoundingClientRect(),s=getComputedStyle(e);
        return {module:e.getAttribute('data-module-icon'),width:r.width,height:r.height,color:s.color,strokeWidth:e.getAttribute('stroke-width'),x:r.x,y:r.y};
      });
      const header = document.querySelector('main header,body>div header');
      return {viewport:innerWidth,documentWidth:document.documentElement.scrollWidth,
        header:header?{clientWidth:header.clientWidth,scrollWidth:header.scrollWidth}:null,
        icons,unnamedControls:controls.filter(e=>!name(e)).map(e=>e.outerHTML.slice(0,500)),
        brokenImages:[...document.images].filter(i=>visible(i)&&i.complete&&i.naturalWidth===0).map(i=>i.getAttribute('src'))};
    }""")
    result["frame"] = name
    measurements.append(result)
    if result["documentWidth"] > result["viewport"] + 1:
        issues.append(name + ": document exceeds viewport")
    if result["unnamedControls"]:
        issues.append(name + ": visible icon-only controls lack accessible names")
    if result["brokenImages"]:
        issues.append(name + ": broken visible images")
    if any(icon["width"] < 10 or abs(icon["width"] - icon["height"]) > 1 for icon in result["icons"]):
        issues.append(name + ": semantic icon collapsed or stretched")
    if not dom_only:
        filename = name + ".png"
        page.screenshot(path=str(evidence / filename), full_page=False, animations="disabled")
        shots.append(filename)
    save_results()


def select_actor(context, actor):
    context.clear_cookies()
    context.add_cookies([{"name": "geo_session", "value": data["cookies"][actor].split("=", 1)[1], "url": origin}])


brand_id = quote(brand["id"])
routes = [(module, "/workspace?clientId=" + brand_id + "&module=" + module, "owner")
          for module in ["penetration", "research", "diagnosis", "difficulty", "keyword", "plan", "article", "video", "feedback"]]
routes += [("premium-" + kind, "/account/premium/" + brand_id + "/" + kind, "owner")
           for kind in ["brand", "site", "insights", "media"]]
routes += [
    ("premium-cards", "/account/premium/cards/" + brand_id, "owner"),
    ("premium-quota", "/account/premium?brand=" + brand_id, "owner"),
    ("publishing", "/publishing?clientId=" + brand_id, "owner"),
    ("account", "/account?tab=clients", "owner"),
    ("team", "/account?tab=teams", "owner"),
    ("agent-manager", "/account/agents", "owner"),
    ("help", "/help", "owner"),
    ("agent-guide", "/agent", "owner"),
    ("admin-models", "/admin/ai-models", "operator"),
]


with sync_playwright() as p:
    cache = Path.home() / ("Library/Caches/ms-playwright" if sys.platform == "darwin" else ".cache/ms-playwright")
    candidates = sorted(cache.glob("chromium_headless_shell-*/**/chrome-headless-shell"), reverse=True)
    executable = os.environ.get("PLAYWRIGHT_CHROMIUM_EXECUTABLE") or (str(candidates[0]) if candidates else None)
    browser = p.chromium.launch(headless=True, executable_path=executable)
    context = browser.new_context(viewport={"width": 1440, "height": 1000})

    def network(route):
        url = route.request.url
        if url.startswith((origin, "data:", "blob:")):
            route.continue_()
        else:
            blocked_remote.append(url)
            route.abort()

    context.route("**/*", network)
    page = context.new_page()
    page.set_default_timeout(60000)
    page.on("pageerror", lambda error: page_errors.append({"url": page.url, "message": str(error)}))
    page.on("console", lambda message: (evidence / "browser-console.log").open("a").write(message.type + ": " + message.text + "\n") if message.type in ["error", "warning"] else None)
    try:
        for viewport, size in [("desktop", {"width": 1440, "height": 1000}), ("mobile", {"width": 390, "height": 844})]:
            page.set_viewport_size(size)
            actor = None
            for kind, route, target_actor in routes:
                if actor != target_actor:
                    select_actor(context, target_actor)
                    actor = target_actor
                response = page.goto(origin + route, wait_until="domcontentloaded", timeout=90000)
                assert response and response.ok, (kind, response.status if response else None)
                settle(page)
                if route.startswith("/workspace?"):
                    expect(page.get_by_role("button", name="切换当前客户", exact=True)).to_have_text(brand["name"])
                    expect(page.locator("main [data-module-icon='" + kind + "']").first).to_be_attached()
                capture(page, viewport + "-" + kind)
                if kind == "penetration":
                    page.get_by_text("检测模型 *", exact=True).evaluate("e => e.scrollIntoView({block: 'center'})")
                    capture(page, viewport + "-model-selector")
                if kind == "article":
                    page.get_by_role("button", name="打开任务中心", exact=True).click()
                    expect(page.get_by_role("dialog", name="任务中心", exact=True)).to_be_visible()
                    capture(page, viewport + "-task-center")
                    page.get_by_role("dialog", name="任务中心", exact=True).get_by_role("button", name="关闭任务中心", exact=True).click()
                    page.get_by_role("button", name="账号菜单", exact=True).click()
                    capture(page, viewport + "-account-menu")
                    page.get_by_role("button", name="账号菜单", exact=True).click()
                    if viewport == "mobile":
                        page.get_by_role("button", name="打开功能导航", exact=True).click()
                        page.locator("aside").evaluate("async e => {await new Promise(r=>requestAnimationFrame(r));await Promise.all(e.getAnimations().map(a=>a.finished.catch(()=>{})))}")
                        capture(page, "mobile-navigation")
                if kind == "account":
                    page.locator("article").filter(has=page.get_by_text(brand["name"], exact=True)).get_by_role("button", name="资料库", exact=True).click()
                    expect(page.get_by_role("dialog", name=brand["name"] + "资料库", exact=True)).to_be_visible()
                    expect(page.get_by_role("button", name="资料概览", exact=True)).to_be_visible()
                    capture(page, viewport + "-knowledge")
                    page.get_by_role("button", name="批量导入", exact=True).click()
                    capture(page, viewport + "-knowledge-import")
                    page.get_by_role("button", name="关闭资料库", exact=True).click()
                if kind == "help":
                    page.locator("#modules").scroll_into_view_if_needed()
                    capture(page, viewport + "-help-modules")
                print("PASS", viewport, kind, flush=True)
            passed.append(str(size["width"]) + "px 业务模块、高级版、账号、帮助与后台图标及可访问名称检查完成")
            save_results()
    except Exception:
        issues.append(traceback.format_exc())
        if not dom_only:
            page.screenshot(path=str(evidence / "icon-failure.png"), full_page=True, animations="disabled")
        (evidence / "icon-failure.html").write_text(page.content())
        raise
    finally:
        save_results()
        browser.close()
    print(json.dumps({"passed": passed, "issues": issues, "pageErrors": page_errors, "framesChecked": len(measurements), "screenshots": len(shots)}, ensure_ascii=False), flush=True)
    assert not issues and not page_errors, {"issues": issues, "pageErrors": page_errors}
