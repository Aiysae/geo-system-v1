"""Focused app-icon visuals, using the existing disposable workspace fixture."""
import json
import os
from pathlib import Path
import sys
import traceback
from urllib.parse import quote, urlparse

from playwright.sync_api import expect, sync_playwright


data = json.loads(Path(sys.argv[1]).read_text())
dom_only = "--dom-only" in sys.argv[2:]
confirm_only = "--confirm" in sys.argv[2:]
origin, evidence, brand = data["origin"], Path(data["evidence"]), data["brands"][0]
assert urlparse(origin).hostname == "127.0.0.1"
expect.set_options(timeout=60000)
shots, frames, interactions, passed, issues, page_errors, blocked_remote, videos = [], [], [], [], [], [], [], []
brand_id = quote(brand["id"])
home_route = "/workspace?clientId=" + brand_id + "&view=overview"
routes = [
    ("home", home_route, "owner"),
    ("article", "/workspace?clientId=" + brand_id + "&module=article", "owner"),
    ("media", "/account/premium/" + brand_id + "/media", "owner"),
    ("site", "/account/premium/" + brand_id + "/site", "owner"),
    ("models", "/workspace?clientId=" + brand_id + "&module=penetration", "owner"),
    ("model-admin", "/admin/ai-models", "operator"),
]
if confirm_only:
    routes = [routes[0], routes[1], ("research", "/workspace?clientId=" + brand_id + "&module=research", "owner")]


def save_results():
    (evidence / "app-icon-geometry.json").write_text(json.dumps({"frames": frames, "interactions": interactions}, ensure_ascii=False, indent=2))
    (evidence / "browser-results.json").write_text(json.dumps({
        "passed": passed, "screenshots": shots, "videos": videos, "issues": issues,
        "pageErrors": page_errors, "blockedRemote": blocked_remote, "framesChecked": len(frames),
        "routes": [route for _, route, _ in routes], "scope": "visual only; no model, publishing or payment action",
    }, ensure_ascii=False, indent=2))


def network(route):
    url = route.request.url
    if url.startswith((origin, "data:", "blob:")):
        route.continue_()
    else:
        blocked_remote.append(url)
        route.abort()


def select_actor(context, actor):
    context.clear_cookies()
    context.add_cookies([{"name": "geo_session", "value": data["cookies"][actor].split("=", 1)[1], "url": origin}])


def settle(page):
    page.wait_for_load_state("networkidle", timeout=90000)
    page.evaluate("() => document.fonts.ready")
    page.wait_for_function("""() => [...document.images].filter(i => {
      const r=i.getBoundingClientRect();
      return i.checkVisibility({checkVisibilityCSS:true,checkOpacity:true}) && r.width>0 && r.height>0 && r.bottom>0 && r.top<innerHeight && r.right>0 && r.left<innerWidth;
    }).every(i => i.complete)""")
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
      const controls = [...document.querySelectorAll('button,a,summary,[role=button]')].filter(e=>visible(e)&&e.querySelector('svg,img')&&!e.closest('nextjs-portal'));
      const icons = [...document.querySelectorAll('[data-module-icon]')].filter(visible).map(e=>{
        const r=e.getBoundingClientRect(),s=getComputedStyle(e);
        return {module:e.getAttribute('data-module-icon'),width:r.width,height:r.height,color:s.color,x:r.x,y:r.y};
      });
      const badges = [...document.querySelectorAll('.geo-module-badge')].filter(visible).map(e=>{
        const r=e.getBoundingClientRect(),s=getComputedStyle(e),b=getComputedStyle(e,'::before');
        return {module:e.getAttribute('data-module'),width:r.width,height:r.height,background:s.backgroundImage,overlay:b.backgroundImage,overlayOpacity:b.opacity};
      });
      return {viewport:innerWidth,documentWidth:document.documentElement.scrollWidth,
        scrollContainers:[...document.querySelectorAll('main,main header,aside')].filter(visible).map(e=>({element:e.tagName,clientWidth:e.clientWidth,scrollWidth:e.scrollWidth})),
        icons,badges,unnamedControls:controls.filter(e=>!name(e)).map(e=>e.outerHTML.slice(0,500)),
        modelImages:[...document.querySelectorAll('img[src*="/model-logos/"]')].filter(visible).map(i=>({src:i.getAttribute('src'),name:i.closest('[title]')?.getAttribute('title'),width:i.getBoundingClientRect().width,naturalWidth:i.naturalWidth})),
        brokenImages:[...document.images].filter(i=>visible(i)&&i.complete&&i.naturalWidth===0).map(i=>i.getAttribute('src'))};
    }""")
    result["frame"] = name
    frames.append(result)
    if result["documentWidth"] > result["viewport"] + 1 or any(item["scrollWidth"] > item["clientWidth"] + 1 for item in result["scrollContainers"]):
        issues.append(name + ": horizontal overflow")
    if result["unnamedControls"]:
        issues.append(name + ": visible icon controls lack accessible names")
    if result["brokenImages"]:
        issues.append(name + ": broken visible images")
    if any(icon["width"] < 10 or abs(icon["width"] - icon["height"]) > 1 for icon in result["icons"]):
        issues.append(name + ": semantic icon collapsed or stretched")
    if not dom_only:
        filename = name + ".png"
        page.screenshot(path=str(evidence / filename), full_page=False, animations="disabled", style="nextjs-portal{visibility:hidden!important}")
        shots.append(filename)
    save_results()


def badge_state(trigger):
    return trigger.evaluate("""e => {
      const b=e.querySelector('.geo-module-badge'),svg=b?.querySelector('svg');
      if(!b||!svg) throw new Error('Expected an app badge on the real control');
      const props=s=>({color:s.color,background:s.backgroundImage,opacity:s.opacity,transform:s.transform,transition:s.transitionDuration,filter:s.filter});
      const s=getComputedStyle(e);
      return {module:b.dataset.module,badge:props(getComputedStyle(b)),before:props(getComputedStyle(b,'::before')),after:props(getComputedStyle(b,'::after')),
        glyph:props(getComputedStyle(svg)),focusVisible:e.matches(':focus-visible'),outline:s.outlineStyle,outlineWidth:s.outlineWidth,boxShadow:s.boxShadow};
    }""")


def reset_pointer(page):
    page.evaluate("() => document.activeElement instanceof HTMLElement && document.activeElement.blur()")
    page.mouse.move(1430, 990)
    page.wait_for_timeout(300)


def check_interaction(page, trigger, name):
    trigger.scroll_into_view_if_needed()
    reset_pointer(page)
    baseline = badge_state(trigger)
    trigger.hover()
    page.wait_for_timeout(300)
    hovered = badge_state(trigger)
    capture(page, "desktop-" + name + "-hover")
    reset_pointer(page)
    left = badge_state(trigger)
    trigger.focus()
    page.keyboard.press("Shift+Tab")
    page.keyboard.press("Tab")
    page.wait_for_timeout(300)
    focused = badge_state(trigger)
    capture(page, "desktop-" + name + "-focus")
    reset_pointer(page)
    page.emulate_media(reduced_motion="reduce")
    reduced_baseline = badge_state(trigger)
    trigger.hover()
    page.wait_for_timeout(50)
    reduced_hover = badge_state(trigger)
    capture(page, "desktop-" + name + "-reduced-motion")
    reset_pointer(page)
    reduced_left = badge_state(trigger)
    page.emulate_media(reduced_motion="no-preference")
    interactions.append({"control": name, "baseline": baseline, "hover": hovered, "mouseleave": left,
                         "keyboardFocus": focused, "reducedBaseline": reduced_baseline, "reducedHover": reduced_hover, "reducedMouseleave": reduced_left})
    if "gradient" not in baseline["badge"]["background"] or "gradient" not in hovered["before"]["background"]:
        issues.append(name + ": actual gradient layers missing")
    if float(baseline["before"]["opacity"]) > .01 or float(hovered["before"]["opacity"]) < .99:
        issues.append(name + ": hover did not reveal the second gradient")
    if left["before"]["opacity"] != baseline["before"]["opacity"] or left["badge"]["transform"] != baseline["badge"]["transform"]:
        issues.append(name + ": mouseleave did not restore the badge")
    if not focused["focusVisible"] or (focused["outline"] == "none" and focused["boxShadow"] == "none"):
        issues.append(name + ": keyboard focus indicator missing")
    if float(focused["before"]["opacity"]) < .99:
        issues.append(name + ": keyboard focus lacks gradient feedback")
    durations = [float(value.strip().removesuffix("s")) for part in ["badge", "before", "after", "glyph"] for value in reduced_hover[part]["transition"].split(",")]
    if max(durations) > .01 or reduced_hover["badge"]["transform"] != "none":
        issues.append(name + ": reduced motion still transitions or moves")
    if float(reduced_hover["before"]["opacity"]) < .99 or reduced_left["before"]["opacity"] != reduced_baseline["before"]["opacity"]:
        issues.append(name + ": reduced motion lacks stable hover/reset feedback")
    save_results()


with sync_playwright() as p:
    cache = Path.home() / ("Library/Caches/ms-playwright" if sys.platform == "darwin" else ".cache/ms-playwright")
    candidates = sorted(cache.glob("chromium_headless_shell-*/**/chrome-headless-shell"), reverse=True)
    executable = os.environ.get("PLAYWRIGHT_CHROMIUM_EXECUTABLE") or (str(candidates[0]) if candidates else None)
    browser = p.chromium.launch(headless=True, executable_path=executable)
    context = browser.new_context(viewport={"width": 1440, "height": 1000})
    context.route("**/*", network)
    page = context.new_page()
    page.set_default_timeout(60000)
    page.on("pageerror", lambda error: page_errors.append({"url": page.url, "message": str(error)}))
    page.on("console", lambda message: (evidence / "browser-console.log").open("a").write(message.type + ": " + message.text + "\n") if message.type in ["error", "warning"] else None)
    try:
        for viewport, size in [("desktop", {"width": 1440, "height": 1000}), ("mobile", {"width": 390, "height": 844})]:
            page.set_viewport_size(size)
            if viewport == "mobile":
                context.close()
                context = browser.new_context(viewport=size, has_touch=True)
                context.route("**/*", network)
                page = context.new_page()
                page.set_default_timeout(60000)
                page.on("pageerror", lambda error: page_errors.append({"url": page.url, "message": str(error)}))
            for kind, route, actor in routes:
                try:
                    select_actor(context, actor)
                    response = page.goto(origin + route, wait_until="domcontentloaded", timeout=180000)
                    assert response and response.ok, (kind, response.status if response else None)
                    settle(page)
                    capture(page, viewport + "-" + kind)
                    if kind == "home":
                        expect(page.locator("section[aria-label='常用操作']")).to_be_visible()
                        if viewport == "desktop" and not confirm_only:
                            check_interaction(page, page.get_by_role("navigation", name="工作台主导航").get_by_role("link", name="内容创作", exact=True), "navigation")
                            check_interaction(page, page.locator("section[aria-label='常用操作']").get_by_role("link", name="发布内容", exact=True), "home-action")
                        if confirm_only:
                            page.locator("section[aria-label='常用操作']").get_by_role("button").filter(has_text="企业资料").click()
                            expect(page.get_by_role("dialog", name=brand["name"] + "资料库", exact=True)).to_be_visible()
                            capture(page, viewport + "-knowledge")
                            page.get_by_role("button", name="关闭资料库", exact=True).click()
                        if viewport == "mobile":
                            page.get_by_role("button", name="打开功能导航", exact=True).click()
                            page.wait_for_function("() => Math.abs(document.querySelector('aside').getBoundingClientRect().x) < .5")
                            capture(page, "mobile-navigation")
                            expect(page.get_by_role("navigation", name="工作台主导航").get_by_role("link", name="内容创作", exact=True)).to_be_visible()
                            target = page.get_by_role("navigation", name="工作台主导航").get_by_role("link", name="工作台", exact=True)
                            touch = page.evaluate("() => ({fineHover:matchMedia('(hover:hover) and (pointer:fine)').matches,coarsePointer:matchMedia('(pointer:coarse)').matches,touchPoints:navigator.maxTouchPoints})")
                            before_tap = badge_state(target)
                            target.tap()
                            settle(page)
                            after_tap = badge_state(target)
                            interactions.append({"control": "mobile-tap", "capabilities": touch, "beforeTap": before_tap, "afterTap": after_tap})
                            if touch["fineHover"] or not touch["coarsePointer"] or touch["touchPoints"] < 1 or float(after_tap["before"]["opacity"]) > .01 or after_tap["badge"]["transform"] != "none":
                                issues.append("mobile-tap: touch context retained a hover effect")
                            page.get_by_role("button", name="打开功能导航", exact=True).tap()
                            page.wait_for_function("() => Math.abs(document.querySelector('aside').getBoundingClientRect().x) < .5")
                            capture(page, "mobile-navigation-after-tap")
                            page.get_by_role("button", name="关闭功能导航", exact=True).click()
                    elif kind == "article":
                        page.locator("summary").filter(has_text="模型设置").click()
                        page.get_by_text("新任务使用：", exact=True).scroll_into_view_if_needed()
                        capture(page, viewport + "-article-model-settings")
                    elif kind == "models":
                        page.get_by_text("检测模型 *", exact=True).evaluate("e => e.scrollIntoView({block: 'center'})")
                        capture(page, viewport + "-model-selector")
                    elif kind == "model-admin":
                        for filename in ["openai.svg", "claude.svg", "gemini.svg"]:
                            expect(page.locator("img[src='/model-logos/" + filename + "']").first).to_be_attached()
                    print("PASS", viewport, kind, flush=True)
                except Exception:
                    issues.append(viewport + "-" + kind + ": " + traceback.format_exc())
                    (evidence / (viewport + "-" + kind + "-failure.html")).write_text(page.content())
                    if not dom_only:
                        name = viewport + "-" + kind + "-failure.png"
                        page.screenshot(path=str(evidence / name), full_page=False, animations="disabled", style="nextjs-portal{visibility:hidden!important}")
                        shots.append(name)
                    save_results()
            passed.append(str(size["width"]) + "px " + str(len(routes)) + "个代表页面检查结束（问题单独列出）")
        if not dom_only:
            video_context = browser.new_context(viewport={"width": 1440, "height": 1000}, record_video_dir=str(evidence / "video"), record_video_size={"width": 1440, "height": 1000})
            video_context.route("**/*", network)
            select_actor(video_context, "owner")
            video_page = video_context.new_page()
            video_page.goto(origin + home_route, wait_until="domcontentloaded", timeout=90000)
            settle(video_page)
            video_page.add_style_tag(content="nextjs-portal{visibility:hidden!important}")
            reset_pointer(video_page)
            video_page.wait_for_timeout(500)
            for target in [video_page.get_by_role("navigation", name="工作台主导航").get_by_role("link", name="内容创作", exact=True), video_page.locator("section[aria-label='常用操作']").get_by_role("link", name="发布内容", exact=True)]:
                target.hover()
                video_page.wait_for_timeout(900)
                reset_pointer(video_page)
                video_page.wait_for_timeout(500)
            video = video_page.video
            video_context.close()
            assert video
            video_path = Path(video.path())
            destination = evidence / "hover-interaction.webm"
            video_path.rename(destination)
            videos.append(destination.name)
    finally:
        save_results()
        context.close()
        browser.close()
    print(json.dumps({"passed": passed, "issues": issues, "pageErrors": page_errors, "framesChecked": len(frames), "screenshots": len(shots), "videos": videos}, ensure_ascii=False), flush=True)
    assert not issues and not page_errors, {"issues": issues, "pageErrors": page_errors}
