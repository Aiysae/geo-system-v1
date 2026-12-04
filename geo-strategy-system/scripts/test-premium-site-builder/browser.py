"""Native Python Playwright, invoked only by the isolated site builder runner."""
import json
import os
import re
import sys
import time
import traceback
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse

from playwright.sync_api import expect, sync_playwright

data = json.loads(Path(sys.argv[1]).read_text())
evidence = Path(data["evidence"])
origin = data["origin"]
brand = data["brand"]
team_id = data.get("teamId")
team_query = "?teamId=" + quote(team_id) if team_id else ""
screenshots = []
page_errors = []
blocked_remote = []
server_errors = []
checks = []
balances = []


def settle(page):
    page.wait_for_load_state("networkidle", timeout=90000)


def inspect(page, name):
    settle(page)
    (evidence / (name + ".html")).write_text(page.content())
    controls = page.locator("button, a, input, textarea, select, summary, h1, h2, h3").evaluate_all("""nodes => nodes.map(e => ({
      tag:e.tagName,role:e.getAttribute('role'),text:(e.innerText||'').trim(),type:e.getAttribute('type'),
      label:e.getAttribute('aria-label'),placeholder:e.getAttribute('placeholder'),href:e.getAttribute('href'),
      visible:!!e.getClientRects().length,disabled:e.disabled,value:e.value}))""")
    (evidence / (name + "-controls.json")).write_text(json.dumps(controls, ensure_ascii=False, indent=2))


def snapshot(page, filename):
    page.evaluate("() => document.fonts.ready")
    page.screenshot(path=str(evidence / filename), full_page=True, animations="disabled")
    screenshots.append(filename)


def record(message):
    checks.append(message)
    print("BROWSER PASS", message, flush=True)


def api(context, route):
    response = context.request.get(origin + route, headers={"origin": origin})
    assert response.ok, (route, response.status, response.text()[:400])
    return response.json()


def builder(context):
    return api(context, "/api/account/premium/" + brand["id"] + "/site/builder" + team_query)


def wait_builder(context, page, predicate, label):
    deadline = time.monotonic() + 90
    current = None
    while time.monotonic() < deadline:
        current = builder(context)
        if predicate(current):
            return current
        page.wait_for_timeout(250)
    raise AssertionError((label, current))


def balance(context, label, available, spent):
    # A finished draft also refreshes the workspace header's balance request.
    # Wait for that actual UI work before independently reading the same ledger.
    for opened in context.pages:
        settle(opened)
    ordinary = api(context, "/api/credits")["credits"]
    premium = api(context, "/api/account/premium/" + brand["id"] + team_query)["subscription"]["balances"]["credits"]
    assert ordinary == 0, (label, ordinary)
    assert premium == {"granted": 60000, "available": available, "held": 0, "spent": spent, "expired": 0}, (label, premium)
    balances.append({"step": label, "ordinary": ordinary, **premium})
    (evidence / "browser-balances.json").write_text(json.dumps(balances, ensure_ascii=False, indent=2))


def geometry(page, label):
    result = page.evaluate("""() => ({viewport:innerWidth,documentWidth:document.documentElement.scrollWidth,
      mainWidth:document.querySelector('main')?.clientWidth,mainScrollWidth:document.querySelector('main')?.scrollWidth})""")
    assert result["documentWidth"] <= result["viewport"] + 1, (label, result)
    assert result["mainScrollWidth"] <= result["mainWidth"] + 1, (label, result)
    return {"label": label, **result}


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
    context = browser.new_context(viewport={"width": 1440, "height": 1050})
    context.set_default_timeout(30000)

    def network(route):
        url = route.request.url
        if url.startswith(origin) or url.startswith(("data:", "blob:")):
            route.continue_()
        else:
            blocked_remote.append(url)
            route.abort()

    context.route("**/*", network)
    context.on("page", lambda created: created.on("pageerror", lambda error: page_errors.append(str(error))))
    context.on("response", lambda response: server_errors.append({"status": response.status, "url": response.url}) if response.status >= 500 else None)
    context.add_cookies([{"name": "geo_session", "value": data["cookies"][data.get("actor", "owner")].split("=", 1)[1], "url": origin}])
    page = context.new_page()
    page.on("console", lambda message: (evidence / "browser-console.log").open("a").write(message.type + ": " + message.text + "\n") if message.type in ["warning", "error"] else None)
    page.on("response", lambda response: (evidence / "browser-requests.log").open("a").write(str(response.status) + " " + response.url + "\n") if "/api/" in response.url else None)
    try:
        page.goto(origin + "/workspace?clientId=" + quote(brand["id"]) + "&module=article" + ("&teamId=" + quote(team_id) if team_id else ""), wait_until="domcontentloaded", timeout=90000)
        expect(page.get_by_role("button", name="切换当前客户", exact=True)).to_contain_text(brand["name"], timeout=90000)
        inspect(page, "01-original-workspace")
        snapshot(page, "01-original-workspace-desktop.png")
        site_base = "/account/premium/" + quote(brand["id"]) + "/site"
        site_link = page.locator("aside a[href^='" + site_base + "']").first
        site_path = site_link.get_attribute("href")
        assert parse_qs(urlparse(site_path).query).get("teamId") == ([team_id] if team_id else None)
        site_link.click()
        page.wait_for_url(origin + site_path, timeout=90000)
        inspect(page, "02-builder-materials")
        snapshot(page, "02-builder-materials-desktop.png")
        if "--discover" not in sys.argv:
            scope = page.get_by_role("region", name="AI 企业官网工作台", exact=True)
            expect(scope.get_by_role("heading", name="从已有资料开始", exact=True)).to_be_visible()
            balance(context, "原工作台进入官网", 60000, 0)
            record("从原文章工作台侧栏进入官网建设，当前品牌保持，初始普通0/高级60000")
            scope.locator("summary").filter(has_text="导入新的企业资料").click()
            inspect(page, "03-import-expanded")
            scope.locator("input[type=file]").set_input_files({"name": "晴堤探针官网资料.txt", "mimeType": "text/plain", "buffer": data["material"].encode("utf-8")})
            scope.get_by_role("button", name="上传并提炼", exact=True).click()
            expect(scope.get_by_role("button", name="审核通过并入库", exact=True)).to_be_visible(timeout=90000)
            inspect(page, "04-import-review")
            scope.get_by_role("checkbox", name="选择企业产品简介", exact=True).check()
            scope.get_by_role("checkbox", name="选择内部备注", exact=True).uncheck()
            snapshot(page, "03-import-review-desktop.png")
            scope.get_by_role("button", name="审核通过并入库", exact=True).click()
            expect(scope.get_by_text("本批次已审核入库 1 条", exact=True)).to_be_visible(timeout=90000)
            balance(context, "真实文件提炼与审核", 59998, 2)
            inspect(page, "05-sources-available")
            scope.locator("summary").filter(has_text="导入新的企业资料").click()
            scope.get_by_role("textbox", name="对外名称", exact=True).fill(brand["name"])
            scope.get_by_role("textbox", name="公开联系方式", exact=True).fill("业务咨询：0571-00000000")
            scope.get_by_role("checkbox", name="企业产品简介", exact=True).check()
            snapshot(page, "04-source-approval-desktop.png")
            scope.get_by_role("button", name="保存公开授权", exact=True).click()
            expect(scope.get_by_role("button", name="生成官网 · 20 积分", exact=True)).to_be_enabled(timeout=90000)
            inspect(page, "06-generation-form")
            current = builder(context)
            assert len(current["sources"]) == 1 and data["fact"] in current["sources"][0]["text"]
            assert data["privateSentinel"] not in json.dumps(current, ensure_ascii=False)
            public_path = "/premium-public/" + current["config"]["siteId"]
            assert context.request.get(origin + public_path).status == 404
            scope.get_by_role("textbox", name=re.compile("建站要求")).fill("面向工业采购人员，介绍企业和产品，缺少案例资料时留空。")
            snapshot(page, "05-generate-desktop.png")
            scope.get_by_role("button", name="生成官网 · 20 积分", exact=True).click()
            expect(scope.get_by_role("textbox", name="首页简介", exact=True)).to_be_visible(timeout=90000)
            expect(scope.get_by_role("textbox", name="首页简介", exact=True)).to_have_value(data["fact"])
            inspect(page, "07-draft-generated")
            balance(context, "整站生成成功", 59978, 22)
            generated = builder(context)["draft"]
            assert isinstance(generated["version"], int) and generated["version"] > 0
            assert context.request.get(origin + public_path).status == 404
            preview = scope.locator("[data-site-preview]")
            expect(preview).to_contain_text(data["fact"])
            assert preview.get_by_role("navigation", name="官网预览导航").get_by_role("link", name="客户案例", exact=True).count() == 0
            record("真实上传文件产生2条候选，仅审核1条并授权；整站20分，私料和缺失案例未公开")

            scope.get_by_role("button", name="产品与服务", exact=True).click()
            scope.get_by_role("button", name="重新生成产品与服务 · 5 积分", exact=True).click()
            section = wait_builder(context, page,
                lambda value: value["draft"]["version"] > generated["version"] and value["jobs"][0]["status"] == "succeeded",
                "single-field generation")["draft"]
            for field, value in generated["layout"].items():
                if field != "products":
                    assert section["layout"][field] == value, field
            expect(scope.get_by_text(re.compile("草稿 v" + str(section["version"]) + " ·"))).to_be_visible(timeout=90000)
            balance(context, "产品单栏重生成成功", 59973, 27)
            scope.get_by_role("button", name="首页简介", exact=True).click()
            edited_intro = "面向工业采购的产品与规格核对服务。" + data["fact"]
            scope.get_by_role("textbox", name="首页简介", exact=True).fill(edited_intro)
            autosaved = wait_builder(context, page,
                lambda value: value["draft"]["layout"]["intro"] == edited_intro and value["draft"]["version"] > section["version"],
                "automatic draft save")["draft"]
            expect(scope.get_by_role("button", name="保存草稿", exact=True)).to_be_disabled()
            assert context.request.get(origin + public_path).status == 404
            balance(context, "手工修改自动保存", 59973, 27)
            record("手工修改简介后自动保存到真实数据库，内容与版本递增已确认，余额不变且未发布")
            scope.locator("summary").filter(has_text="栏目名称、显示与顺序").click()
            scope.get_by_role("combobox", name="官网版式", exact=True).select_option("catalog")
            scope.get_by_role("textbox", name="产品与服务导航名称", exact=True).fill("产品目录")
            scope.get_by_role("button", name="保存草稿", exact=True).click()
            current = wait_builder(context, page,
                lambda value: value["draft"]["version"] > autosaved["version"] and value["draft"]["layout"]["theme"] == "catalog"
                and any(item["key"] == "products" and item["label"] == "产品目录" for item in value["draft"]["layout"]["nav"]),
                "manual draft save")
            assert current["draft"]["layout"]["intro"] == edited_intro
            saved_version = current["draft"]["version"]
            expect(scope.get_by_text(re.compile("草稿 v" + str(saved_version) + " ·"))).to_be_visible()
            expect(scope.get_by_role("button", name="保存草稿", exact=True)).to_be_disabled()
            balance(context, "版式与导航手动保存", 59973, 27)
            assert context.request.get(origin + public_path).status == 404
            scope.locator("summary").filter(has_text="栏目名称、显示与顺序").click()
            scope.get_by_role("button", name="桌面预览", exact=True).click()
            inspect(page, "08-draft-edited-desktop")
            page.locator("main").evaluate("e => e.scrollTo(0,0)")
            snapshot(page, "06-preview-desktop.png")
            preview.screenshot(path=str(evidence / "07-preview-desktop-detail.png"), animations="disabled")
            screenshots.append("07-preview-desktop-detail.png")
            scope.get_by_role("button", name="手机预览", exact=True).click()
            expect(scope.locator("[data-site-preview=mobile]")).to_be_visible()
            preview.screenshot(path=str(evidence / "08-preview-phone-detail.png"), animations="disabled")
            screenshots.append("08-preview-phone-detail.png")
            page.set_viewport_size({"width": 390, "height": 844})
            page.reload(wait_until="domcontentloaded")
            settle(page)
            expect(scope.get_by_role("textbox", name="首页简介", exact=True)).to_have_value(edited_intro)
            assert builder(context)["draft"]["version"] == saved_version
            scope.get_by_role("button", name="手机预览", exact=True).click()
            inspect(page, "08b-mobile-preview")
            preview.evaluate("e => { e.scrollIntoView({block:'start'}); e.closest('main').scrollTop -= 70 }")
            page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
            expect(preview.get_by_role("heading", name=brand["name"], exact=True)).to_be_in_viewport()
            mobile_geometry = geometry(page, "mobile editor after fresh load")
            snapshot(page, "09-preview-mobile.png")
            balance(context, "单栏、编辑、桌面手机预览", 59973, 27)
            record("单栏重生成5分，其它栏目保留；自动和手动保存均递增版本，重载续用草稿，电脑与手机预览免费且草稿仍404")

            page.set_viewport_size({"width": 1440, "height": 1050})
            scope.get_by_role("button", name="前往确认发布", exact=True).click()
            inspect(page, "09-publish-review")
            publish_button = scope.get_by_role("button", name="确认发布官网", exact=True)
            expect(publish_button).to_be_disabled()
            scope.get_by_role("checkbox", name="我已检查网站内容，确认对外发布", exact=True).check()
            snapshot(page, "10-publish-review-desktop.png")
            publish_button.click()
            expect(scope.get_by_role("link", name="打开已发布官网", exact=True)).to_be_visible(timeout=90000)
            balance(context, "确认发布", 59973, 27)
            current = builder(context)
            assert current["draft"]["publishedVersion"] == saved_version and current["config"]["enabled"] is True
            with context.expect_page() as popup:
                scope.get_by_role("link", name="打开已发布官网", exact=True).click()
            published = popup.value
            inspect(published, "10-public-site")
            expect(published.get_by_role("heading", name=brand["name"], exact=True)).to_be_visible()
            expect(published.locator("body")).to_contain_text(edited_intro)
            assert data["privateSentinel"] not in published.content()
            expect(published.get_by_role("navigation", name="官网导航", exact=True).get_by_role("link", name="产品目录", exact=True)).to_be_visible()
            snapshot(published, "11-published-site-desktop.png")
            published.set_viewport_size({"width": 390, "height": 844})
            public_geometry = geometry(published, "published mobile")
            snapshot(published, "12-published-site-mobile.png")
            record("用户勾选确认后发布；公开站与预览使用同一内容，产品目录与已保存简介一致，无私有信息")

            if team_id:
                assert sorted(job["credits"] for job in builder(context)["jobs"]) == [5, 20]
                inspect(page, "11-team-credits-ledger")
            else:
                page.goto(origin + "/account/premium?brand=" + quote(brand["id"]) + "#usage", wait_until="domcontentloaded", timeout=90000)
                inspect(page, "11-credits-ledger")
                expect(page.get_by_role("heading", name="最近算力记录", exact=True)).to_be_visible()
                expect(page.locator("#usage")).to_contain_text("AI 官网生成")
                expect(page.locator("#usage")).to_contain_text("官网栏目重生成")
            page.locator("main").evaluate("e => e.scrollTo(0,0)")
            snapshot(page, "13-credits-desktop.png")
            balance(context, "扣分记录回读", 59973, 27)
            (evidence / "mobile-geometry.json").write_text(json.dumps([mobile_geometry, public_geometry], ensure_ascii=False, indent=2))
            record("套餐与额度页面显示生成账本；全流程最终高级59973、普通0，预览、编辑、发布和查看账本免费")

            # Exercise the last-source withdrawal and stale-settings recovery in real tabs.
            page.locator("aside a[href='" + site_path + "']").first.click()
            page.wait_for_url(origin + site_path, timeout=90000)
            settle(page)
            scope.get_by_role("navigation", name="官网创建步骤").get_by_role("button", name=re.compile("资料与生成")).click()
            scope.get_by_role("button", name="修改公开资料", exact=True).click()
            inspect(page, "12-withdraw-form")
            scope.get_by_role("checkbox", name="企业产品简介", exact=True).uncheck()
            scope.get_by_role("button", name="保存公开授权", exact=True).click()
            expect(scope.get_by_text("公开资料授权已撤回。重新选择并保存资料后，可继续生成网站。", exact=True)).to_be_visible()
            assert builder(context)["sources"] == []
            assert data["fact"] not in context.request.get(origin + public_path).text()
            snapshot(page, "14-source-withdrawn-desktop.png")
            balance(context, "撤回最后一条公开资料", 59973, 27)

            scope.get_by_role("checkbox", name="企业产品简介", exact=True).check()
            other_tab = context.new_page()
            other_tab.goto(origin + site_path, wait_until="domcontentloaded", timeout=90000)
            settle(other_tab)
            other_scope = other_tab.get_by_role("region", name="AI 企业官网工作台", exact=True)
            other_scope.get_by_role("navigation", name="官网创建步骤").get_by_role("button", name=re.compile("资料与生成")).click()
            inspect(other_tab, "13-concurrent-settings-tab")
            other_scope.get_by_role("textbox", name="公开联系方式", exact=True).fill("业务咨询：0571-11111111")
            other_scope.get_by_role("button", name="保存公开授权", exact=True).click()
            expect(other_scope.get_by_text("公开资料授权已撤回。重新选择并保存资料后，可继续生成网站。", exact=True)).to_be_visible()
            scope.get_by_role("button", name="保存公开授权", exact=True).click()
            expect(scope.get_by_role("button", name="重新载入公开设置", exact=True)).to_be_visible()
            snapshot(page, "15-settings-conflict-desktop.png")
            scope.get_by_role("button", name="重新载入公开设置", exact=True).click()
            expect(scope.get_by_role("textbox", name="公开联系方式", exact=True)).to_have_value("业务咨询：0571-11111111")
            expect(scope.get_by_role("checkbox", name="企业产品简介", exact=True)).not_to_be_checked()
            scope.get_by_role("checkbox", name="企业产品简介", exact=True).check()
            scope.get_by_role("textbox", name="公开联系方式", exact=True).fill("业务咨询：0571-00000000")
            scope.get_by_role("button", name="保存公开授权", exact=True).click()
            expect(scope.get_by_text("资料授权已保存，可以生成网站草稿。", exact=True)).to_be_visible()
            assert len(builder(context)["sources"]) == 1
            assert edited_intro in context.request.get(origin + public_path).text()
            other_tab.close()
            balance(context, "跨标签页设置冲突恢复与重新授权", 59973, 27)
            record("最后一条公开资料可撤回且旧事实立即隐藏；两标签页设置冲突后显式重载恢复，重新授权与全过程仍免费")
        assert page_errors == [], page_errors
        assert blocked_remote == [], blocked_remote
        assert server_errors == [], server_errors
        (evidence / "browser-results.json").write_text(json.dumps({"discovery": "--discover" in sys.argv, "checks": checks, "balances": balances,
            "screenshots": screenshots, "pageErrors": page_errors, "blockedRemote": blocked_remote, "serverErrors": server_errors}, ensure_ascii=False, indent=2))
    except Exception:
        (evidence / "browser-failure.txt").write_text(traceback.format_exc())
        (evidence / "failure-page.html").write_text(page.content())
        snapshot(page, "failure.png")
        raise
    finally:
        context.close()
        browser.close()
