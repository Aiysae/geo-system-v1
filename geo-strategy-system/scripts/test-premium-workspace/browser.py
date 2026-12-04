"""Browser checks for the disposable --workspace fixture; never use with a real account."""
import json
import os
from pathlib import Path
import re
import sys
import traceback
from urllib.parse import parse_qs, quote, urlparse

from playwright.sync_api import sync_playwright, expect


data = json.loads(Path(sys.argv[1]).read_text())
origin = data["origin"]
assert urlparse(origin).hostname == "127.0.0.1"
evidence = Path(data["evidence"])
brand_a, brand_b, unopened = data["brands"]
passed = []
screenshots = []
page_errors = []
blocked_remote = []
issues = []
expect.set_options(timeout=60000)


def record(name):
    passed.append(name)
    print("PASS", name, flush=True)
    (evidence / "browser-results.json").write_text(json.dumps({
        "passed": passed, "screenshots": screenshots, "pageErrors": page_errors,
        "blockedRemote": blocked_remote, "issues": issues,
    }, ensure_ascii=False, indent=2))


def cookie(name):
    return {"name": "geo_session", "value": data["cookies"][name].split("=", 1)[1], "url": origin}


def premium_path(kind, brand=brand_a):
    if kind.startswith("site-"):
        return premium_path("site", brand) + "?tab=" + kind.removeprefix("site-")
    if kind == "topics":
        return premium_path("insights", brand) + "?view=topics"
    if kind in ["meeting", "ppt"]:
        return "/account/premium/cards/" + quote(brand["id"]) + "?tool=" + kind
    if kind == "quota":
        return "/account/premium?brand=" + quote(brand["id"])
    if kind == "cards":
        return "/account/premium/cards/" + quote(brand["id"]) + "?tool=cards"
    return "/account/premium/" + quote(brand["id"]) + "/" + kind


def workspace_path(module="article", brand=brand_a):
    return "/workspace?clientId=" + quote(brand["id"]) + "&module=" + module


def home_path(brand=brand_a):
    return "/workspace?clientId=" + quote(brand["id"]) + "&view=overview"


def settle(page):
    page.wait_for_load_state("networkidle", timeout=90000)


def goto(page, route):
    response = page.goto(origin + route, wait_until="domcontentloaded", timeout=90000)
    settle(page)
    return response


def shell(page, brand=brand_a):
    expect(page.locator("aside")).to_be_attached()
    expect(page.get_by_role("button", name="切换当前客户", exact=True)).to_have_text(brand["name"])
    assert page.locator("aside").evaluate("e => getComputedStyle(e).backgroundColor") == "rgb(6, 19, 51)"
    assert page.locator("main").count() == 1
    main_nav = page.get_by_role("navigation", name="工作台主导航", exact=True)
    expect(main_nav.locator(":scope > a, :scope > div > div:first-child > a")).to_have_text(["工作台", "内容创作", "发布投放", "效果报告", "我的官网", "企业资料"])
    assert page.get_by_role("link", name="帮助", exact=True).count() == 1


def snapshot(page, filename, top=True):
    page.wait_for_function("() => { const logos = [...document.querySelectorAll('aside img, main header img')]; return logos.length > 0 && logos.every(img => img.complete && img.naturalWidth > 0) }")
    page.evaluate("() => document.fonts.ready")
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
    if top:
        page.locator("main").evaluate("e => e.scrollTo(0, 0)")
        page.get_by_role("navigation", name="工作台主导航", exact=True).evaluate("e => e.scrollTo(0, 0)")
    page.screenshot(path=str(evidence / filename), full_page=True, animations="disabled")
    screenshots.append(filename)


def nav(page, kind, brand=brand_a):
    path = premium_path(kind, brand)
    link = page.locator("aside a[href='" + path + "']").last
    if link.count() == 0 or not link.is_visible():
        group = "我的官网" if kind.startswith("site") else {"media": "发布投放", "insights": "效果报告", "topics": "内容创作"}.get(kind)
        if group:
            page.get_by_role("button", name="展开" + group, exact=True).click()
        else:
            label = "更多工具" if kind in ["cards", "meeting", "ppt"] else "设置"
            page.locator("aside summary").filter(has_text=label).click()
        link = page.locator("aside a[href='" + path + "']").last
    link.click()
    page.wait_for_url(origin + path, timeout=90000)
    settle(page)
    shell(page, brand)
    expect(page.locator("aside a[href='" + path + "'][aria-current='page']").last).to_be_visible()


def open_review(page):
    page.get_by_role("checkbox", name="本地贯通验收栏目", exact=True).check()
    page.get_by_role("button", name="核对稿件与下单", exact=True).click()
    expect(page.get_by_role("heading", name="核稿下单", exact=True)).to_be_visible()


def open_publish(page):
    summary = page.locator("summary").filter(has_text="去发布")
    if not summary.evaluate("e => e.parentElement.open"):
        summary.click()


def switch_brand(page, brand):
    trigger = page.get_by_role("button", name="切换当前客户", exact=True)
    trigger.focus()
    trigger.press("ArrowDown")
    page.get_by_role("group", name="个人创建", exact=True).get_by_role("option", name=brand["name"], exact=True).click()
    page.wait_for_url(lambda u: brand["id"] in u, timeout=90000)
    settle(page)
    shell(page, brand)


def api(context, route, body=None, actor=None):
    headers = {"origin": origin}
    if actor:
        headers["cookie"] = data["cookies"][actor]
    response = context.request.get(origin + route, headers=headers) if body is None else context.request.post(origin + route, headers=headers, data=body)
    assert response.ok, (route, response.status, response.text()[:400])
    return response.json()


def balances(context):
    return {brand["id"]: api(context, "/api/account/premium/" + brand["id"])["subscription"]["balances"] for brand in [brand_a, brand_b]}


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
    context = browser.new_context(viewport={"width": 1440, "height": 1100})
    context.set_default_timeout(25000)

    def network(route):
        request_url = route.request.url
        if request_url.startswith(origin) or request_url.startswith(("data:", "blob:")):
            route.continue_()
        else:
            blocked_remote.append(request_url)
            route.abort()

    context.route("**/*", network)
    page = context.new_page()
    page.on("request", lambda request: (evidence / "browser-requests.log").open("a").write(request.method + " " + request.url + "\n"))
    page.on("response", lambda response: (evidence / "browser-requests.log").open("a").write(str(response.status) + " " + response.url + "\n") if "/api/" in response.url else None)
    page.on("requestfailed", lambda request: (evidence / "browser-requests.log").open("a").write("FAILED " + request.url + " " + str(request.failure) + "\n"))
    page.on("pageerror", lambda error: page_errors.append(str(error)))
    page.on("console", lambda message: (evidence / "browser-console.log").open("a").write(message.type + ": " + message.text + "\n") if message.type in ["error", "warning"] else None)
    try:
        # Sign in through the actual UI, returning directly to the existing article workspace.
        goto(page, "/sign-in?redirect_url=" + quote(workspace_path(), safe=""))
        page.get_by_role("textbox", name=re.compile("邮箱")).fill(data["email"])
        page.locator("input[type=password]").fill(data["password"])
        page.locator("button[type=submit]").click()
        page.wait_for_url(lambda u: urlparse(u).path == "/workspace", timeout=90000)
        settle(page)
        shell(page)
        expect(page.locator("summary").filter(has_text="去发布")).to_be_visible(timeout=90000)
        snapshot(page, "01-original-workspace-desktop.png")
        record("真实登录返回甲品牌原文章；六主导航、深蓝品牌壳与唯一帮助可见")

        page.get_by_role("navigation", name="工作台主导航", exact=True).get_by_role("link", name="工作台", exact=True).click()
        settle(page)
        expect(page.get_by_role("button", name="审阅文章", exact=True)).to_be_visible()
        expect(page.get_by_text("下一阶段计划待项目负责人确认", exact=True)).to_have_count(0)
        page.get_by_role("button", name="消息与任务", exact=True).click()
        page.get_by_role("button", name="打开任务中心", exact=True).click()
        expect(page.get_by_role("heading", name="任务中心", exact=True)).to_be_visible()
        page.get_by_role("button", name="关闭任务中心", exact=True).last.click()
        page.get_by_role("button", name="关闭消息与任务", exact=True).last.click()
        snapshot(page, "01b-actionable-home-desktop.png")
        page.get_by_role("button", name="审阅文章", exact=True).click()
        settle(page)
        page.go_back(wait_until="domcontentloaded")
        settle(page)
        expect(page).to_have_url(origin + home_path())
        page.go_forward(wait_until="domcontentloaded")
        settle(page)
        expect(page).to_have_url(origin + workspace_path())
        record("自助首页按已有稿件呈现审阅动作；统一消息入口、前进后退保持任务与地址一致")

        # Warm both destinations, then hand off editor changes before their save debounce.
        nav(page, "site")
        page.go_back(wait_until="domcontentloaded")
        settle(page)
        nav(page, "media")
        page.go_back(wait_until="domcontentloaded")
        page.wait_for_url(lambda u: urlparse(u).path == "/workspace", timeout=90000)
        settle(page)
        shell(page)
        edited_question = "跨页面离开前立即保存的核心问题"
        reviewed_article = "# " + brand_a["name"] + "当前编辑定稿\n\n" + brand_a["body"] + "\n\n这是交接前刚编辑的正文，不是历史保存稿。"
        page.get_by_role("button", name="编辑", exact=True).click()
        page.locator("textarea.geo-plain-editor").fill(reviewed_article)
        page.get_by_role("textbox", name="文章主题 / 用户问题", exact=True).fill(edited_question)
        open_publish(page)
        page.get_by_role("button", name="新闻 / 商业媒体", exact=True).click()
        page.wait_for_url(lambda u: urlparse(u).path == premium_path("media"), timeout=90000)
        settle(page)
        assert urlparse(page.url).path == premium_path("media")
        assert parse_qs(urlparse(page.url).query).get("source") == ["workspace"]
        shell(page)
        expect(page.get_by_role("heading", name="选择媒体", exact=True)).to_be_visible()
        media_output = parse_qs(urlparse(page.url).query)["output"][0]
        expect(page.get_by_role("combobox", name="稿件来源", exact=True)).to_have_count(0)
        open_review(page)
        persisted = api(context, "/api/workspace/clients/" + brand_a["id"] + "?sections=articleGeneration")
        observed_question = persisted["snapshot"]["sections"]["articleGeneration"]["articleGeneration"]["coreQuestion"]
        navigation_save = {"media": {"edited": edited_question, "persistedAfterNavigation": observed_question}}
        (evidence / "immediate-navigation-save.json").write_text(json.dumps(navigation_save, ensure_ascii=False, indent=2))
        if observed_question != edited_question:
            issues.append("立即编辑后跨页：coreQuestion未保存到服务端")
            print("ISSUE", issues[-1], flush=True)
        source_select = page.get_by_role("combobox", name=re.compile("^稿件来源"))
        expect(source_select).to_have_count(1)
        options = source_select.locator("option").all_text_contents()
        assert any(brand_a["name"] in x for x in options), options
        assert not any(brand_b["name"] in x for x in options), options
        expect(source_select).to_have_value(media_output)
        expect(page.get_by_role("textbox", name="定稿正文", exact=True)).to_have_value(reviewed_article)
        assert api(context, "/api/account/premium/" + brand_a["id"] + "/media?output=" + media_output)["output"]["body"] == reviewed_article
        expect(page.get_by_role("button", name="提交媒体订单", exact=True)).to_be_disabled()
        snapshot(page, "02-original-article-to-media.png")
        page.go_back(wait_until="domcontentloaded")
        settle(page)
        shell(page)
        site_question = edited_question + "（官网交接）"
        page.get_by_role("textbox", name="文章主题 / 用户问题", exact=True).fill(site_question)
        open_publish(page)
        page.get_by_role("button", name="品牌官网", exact=True).click()
        page.wait_for_url(lambda u: urlparse(u).path == premium_path("site"), timeout=90000)
        settle(page)
        assert urlparse(page.url).path == premium_path("site")
        assert parse_qs(urlparse(page.url).query).get("source") == ["workspace"]
        assert parse_qs(urlparse(page.url).query).get("tab") == ["articles"]
        assert parse_qs(urlparse(page.url).query).get("output") == [media_output]
        shell(page)
        site_persisted = api(context, "/api/workspace/clients/" + brand_a["id"] + "?sections=articleGeneration")
        observed_site_question = site_persisted["snapshot"]["sections"]["articleGeneration"]["articleGeneration"]["coreQuestion"]
        navigation_save["site"] = {"edited": site_question, "persistedAfterNavigation": observed_site_question}
        (evidence / "immediate-navigation-save.json").write_text(json.dumps(navigation_save, ensure_ascii=False, indent=2))
        if observed_site_question != site_question:
            issues.append("立即编辑后进入官网：coreQuestion未保存到服务端")
            print("ISSUE", issues[-1], flush=True)
        expect(page.get_by_role("combobox", name=re.compile("^稿件来源"))).to_have_value("import")
        expect(page.get_by_role("combobox", name="工作台成稿", exact=True)).to_have_value(media_output)
        expect(page.get_by_text(reviewed_article, exact=True)).to_be_visible()
        site_outputs = page.get_by_role("combobox", name=re.compile("^工作台成稿")).locator("option").all_text_contents()
        assert any(brand_a["name"] in x for x in site_outputs)
        assert not any(brand_b["name"] in x for x in site_outputs)
        snapshot(page, "03-original-article-to-site.png")
        page.go_back(wait_until="domcontentloaded")
        settle(page)
        shell(page)
        record("当前编辑正文经真实handoff带入媒体与官网；两次交接同ID，两个目标即时跳页均核对服务端最新主题；返回原品牌文章，无自动下单或发布")

        # The third destination uses the actual isolated local publisher database.
        assert api(context, "/api/local-publishing?action=state")["tasks"] == []
        own_question = edited_question + "（自有账号交接）"
        page.get_by_role("textbox", name="文章主题 / 用户问题", exact=True).fill(own_question)
        open_publish(page)
        page.get_by_role("button", name="自有账号", exact=True).click()
        page.wait_for_url(lambda u: urlparse(u).path == "/publishing", timeout=90000)
        settle(page)
        article_id = parse_qs(urlparse(page.url).query)["article"][0]
        imported = api(context, "/api/local-publishing?action=article.get&id=" + quote(article_id))
        assert brand_a["body"] in imported["markdown"]
        assert "这是交接前刚编辑的正文，不是历史保存稿。" in imported["markdown"]
        own_persisted = api(context, "/api/workspace/clients/" + brand_a["id"] + "?sections=articleGeneration")
        own_saved_question = own_persisted["snapshot"]["sections"]["articleGeneration"]["articleGeneration"]["coreQuestion"]
        assert own_saved_question == own_question
        publisher_state = api(context, "/api/local-publishing?action=state")
        assert publisher_state["accounts"] == [] and publisher_state["tasks"] == []
        navigation_save["selfMedia"] = {"edited": own_question, "persistedAfterNavigation": own_saved_question,
            "articleId": article_id, "currentBodyPreserved": True, "automaticPublishingTasks": 0}
        (evidence / "immediate-navigation-save.json").write_text(json.dumps(navigation_save, ensure_ascii=False, indent=2))
        snapshot(page, "03b-current-article-to-self-media.png")
        page.go_back(wait_until="domcontentloaded")
        settle(page)
        shell(page)
        record("自有账号第三目标使用真实本地分发库保存当前编辑正文；即时跳页主题入库，未创建账号或发布任务")

        nav(page, "site-settings")
        expect(page.get_by_role("textbox", name="客户域名", exact=True)).to_have_value(brand_a["domain"])
        expect(page.get_by_role("heading", name="自有域名", exact=True)).to_be_visible()
        snapshot(page, "04-site-domain-desktop.png")
        page.get_by_role("region", name="自有域名", exact=True).scroll_into_view_if_needed()
        snapshot(page, "04b-site-domain-records-desktop.png", top=False)
        switch_brand(page, brand_b)
        nav(page, "site-settings", brand_b)
        expect(page.get_by_role("textbox", name="客户域名", exact=True)).to_have_value(brand_b["domain"])
        assert brand_a["domain"] not in page.locator("main").inner_text()
        page.reload(wait_until="domcontentloaded")
        settle(page)
        shell(page, brand_b)
        expect(page.get_by_role("textbox", name="客户域名", exact=True)).to_have_value(brand_b["domain"])
        switch_brand(page, brand_a)
        nav(page, "site-settings")
        record("官网和域名随品牌切换，刷新保持乙品牌域名，甲乙状态互不混用")

        nav(page, "insights")
        expect(page.get_by_text("75.0%", exact=True)).to_be_visible()
        expect(page.get_by_role("textbox", name="词库文本", exact=True)).to_have_count(0)
        snapshot(page, "05-insights-desktop.png")
        switch_brand(page, brand_b)
        expect(page.get_by_role("heading", name="还没有检测结果", exact=True)).to_be_visible()
        nav(page, "topics", brand_b)
        expect(page.get_by_role("cell", name=brand_b["word"], exact=True)).to_be_visible()
        expect(page.get_by_role("cell", name=brand_a["word"], exact=True)).to_have_count(0)
        expect(page.get_by_role("heading", name="最近检测结果", exact=True)).to_have_count(0)
        page.get_by_role("textbox", name="搜索词项", exact=True).fill("无匹配词项")
        expect(page.get_by_text("匹配 0 个词", exact=False)).to_be_visible()
        snapshot(page, "06-brand-b-keyword-empty.png")
        switch_brand(page, brand_a)
        page.go_back(wait_until="domcontentloaded")
        settle(page)
        shell(page, brand_b)
        page.go_forward(wait_until="domcontentloaded")
        settle(page)
        shell(page)
        nav(page, "topics")
        expect(page.get_by_role("cell", name=brand_a["word"], exact=True)).to_be_visible()
        snapshot(page, "05b-keywords-desktop.png")
        record("效果和词库分开呈现，词库按品牌隔离；无检测和零匹配状态清楚；后退前进恢复品牌")

        nav(page, "cards")
        expect(page.get_by_role("button", name=brand_a["employee"], exact=False)).to_be_visible()
        expect(page.get_by_role("heading", name="交付记录", exact=True)).to_have_count(0)
        expect(page.get_by_role("textbox", name="演示简报", exact=True)).to_have_count(0)
        page.locator("summary").filter(has_text="品牌文件 · 0 份").click()
        expect(page.get_by_text("尚无此类文件。", exact=True)).to_be_visible()
        snapshot(page, "07-employee-cards-desktop.png")
        nav(page, "meeting")
        expect(page.get_by_role("combobox", name="使用录音", exact=True)).to_be_visible()
        expect(page.get_by_role("button", name="生成会议纪要 · 100 积分", exact=True)).to_be_disabled()
        expect(page.get_by_role("heading", name="交付记录", exact=True)).to_have_count(0)
        snapshot(page, "07b-employee-meeting-desktop.png", top=False)
        nav(page, "ppt")
        expect(page.get_by_role("textbox", name="演示简报", exact=True)).to_be_visible()
        expect(page.get_by_role("button", name="生成可编辑 PPTX · 100 积分", exact=True)).to_be_disabled()
        expect(page.get_by_role("combobox", name="使用录音", exact=True)).to_have_count(0)
        snapshot(page, "07c-employee-ppt-desktop.png", top=False)
        switch_brand(page, brand_b)
        nav(page, "cards", brand_b)
        expect(page.get_by_role("button", name=brand_b["employee"], exact=False)).to_be_visible()
        expect(page.get_by_role("button", name=brand_a["employee"], exact=False)).to_have_count(0)
        switch_brand(page, brand_a)
        record("员工名片按品牌隔离；会议与PPT独立可达，空交付记录按需隐藏，未确认不发起制作")

        nav(page, "media")
        expect(page.get_by_role("link", name="甲品牌已有见刊回执", exact=True)).to_have_count(0)
        page.get_by_role("link", name="订单与回执", exact=True).click()
        settle(page)
        expect(page.get_by_role("link", name="甲品牌已有见刊回执", exact=True)).to_be_visible()
        snapshot(page, "08-media-list-desktop.png")
        page.get_by_role("link", name="甲品牌已有见刊回执", exact=True).click()
        page.wait_for_url(lambda u: "order=" in u, timeout=90000)
        settle(page)
        shell(page)
        expect(page.get_by_role("link", name="查看见刊原文", exact=True)).to_be_visible()
        assert data["existingOrderId"] in page.url
        page.locator("#media").scroll_into_view_if_needed()
        snapshot(page, "09-media-receipt-desktop.png", top=False)
        switch_brand(page, brand_b)
        assert "order=" not in page.url
        page.get_by_role("link", name="订单与回执", exact=True).click()
        settle(page)
        expect(page.get_by_text("暂无媒体订单。", exact=True)).to_be_visible()
        expect(page.get_by_role("link", name="甲品牌已有见刊回执", exact=True)).to_have_count(0)
        switch_brand(page, brand_a)
        nav(page, "quota")
        expect(page.get_by_role("heading", name="套餐与账单", exact=True)).to_have_count(1)
        expect(page.get_by_role("region", name="套餐权益")).to_contain_text("60,000")
        snapshot(page, "10-quota-desktop.png")
        switch_brand(page, brand_b)
        expect(page.get_by_role("region", name="套餐权益")).to_contain_text("59,999")
        switch_brand(page, brand_a)
        record("媒体列表与见刊回执可到达；订单详情切品牌会清理订单参数；品牌额度分别为60000和59999")

        nav(page, "brand")
        page.get_by_role("link", name="添加或管理资料", exact=True).click()
        page.wait_for_url(lambda u: urlparse(u).path == "/workspace" and "knowledge-base" in u, timeout=90000)
        settle(page)
        assert parse_qs(urlparse(page.url).query).get("clientId") == [brand_a["id"]]
        assert parse_qs(urlparse(page.url).query).get("view") == ["knowledge-base"]
        knowledge_dialog = page.get_by_role("dialog")
        expect(knowledge_dialog).to_be_visible()
        snapshot(page, "11-original-knowledge-entry.png", top=False)
        knowledge_route = "/api/workspace/clients/" + brand_a["id"]
        knowledge_get = knowledge_route + "?sections=knowledgeBase"
        knowledge_before = api(context, knowledge_get)["snapshot"]["sections"]["knowledgeBase"]["knowledgeBase"]
        knowledge_balances_before = balances(context)
        personal_before = api(context, "/api/credits")
        knowledge_writes = []

        def track_knowledge_write(request):
            if request.url == origin + knowledge_route and request.method == "PATCH":
                if "knowledgeBase" in (request.post_data_json or {}).get("patch", {}):
                    knowledge_writes.append(request.post_data_json)

        page.on("request", track_knowledge_write)
        asset_title = "单次云端保存验收资料"
        asset_body = "人工新增资料正文，型号为甲七号，交付地域为杭州。"
        subject_summary = "单次保存同时更新的企业基础概述。"
        knowledge_dialog.locator("summary").filter(has_text="企业基础资料").click()
        knowledge_dialog.get_by_role("textbox", name="主体概述", exact=True).fill(subject_summary)
        knowledge_dialog.get_by_role("textbox", name="资料标题", exact=True).fill(asset_title)
        knowledge_dialog.get_by_role("textbox", name="资料内容", exact=True).fill(asset_body)
        with page.expect_response(lambda response: response.url == origin + knowledge_route and response.request.method == "PATCH") as created_response:
            knowledge_dialog.get_by_role("button", name="保存到云端", exact=True).click()
        assert created_response.value.status == 200, created_response.value.text()
        expect(knowledge_dialog.get_by_role("status")).to_have_text("资料库已同步到云端")
        expect(knowledge_dialog.get_by_role("button", name="保存到云端", exact=True)).to_be_disabled()
        knowledge_created = api(context, knowledge_get)["snapshot"]["sections"]["knowledgeBase"]["knowledgeBase"]
        new_assets = [asset for asset in knowledge_created["assets"] if asset["title"] == asset_title]
        assert len(knowledge_writes) == 1 and len(new_assets) == 1
        assert len(knowledge_created["assets"]) == len(knowledge_before["assets"]) + 1
        assert new_assets[0]["content"] == asset_body
        assert knowledge_created["summary"] == subject_summary
        saved_asset_id = new_assets[0]["id"]

        knowledge_dialog.get_by_role("button", name="编辑" + asset_title, exact=True).click()
        asset_title += "（修订）"
        asset_body += "修订后质保期限为两年。"
        subject_summary += "修订后同样只保存一次。"
        knowledge_dialog.get_by_role("textbox", name="主体概述", exact=True).fill(subject_summary)
        knowledge_dialog.get_by_role("textbox", name="资料标题", exact=True).fill(asset_title)
        knowledge_dialog.get_by_role("textbox", name="资料内容", exact=True).fill(asset_body)
        with page.expect_response(lambda response: response.url == origin + knowledge_route and response.request.method == "PATCH") as edited_response:
            knowledge_dialog.get_by_role("button", name="保存到云端", exact=True).click()
        assert edited_response.value.status == 200, edited_response.value.text()
        expect(knowledge_dialog.get_by_role("status")).to_have_text("资料库已同步到云端")
        expect(knowledge_dialog.get_by_role("button", name="保存到云端", exact=True)).to_be_disabled()
        knowledge_edited = api(context, knowledge_get)["snapshot"]["sections"]["knowledgeBase"]["knowledgeBase"]
        edited_assets = [asset for asset in knowledge_edited["assets"] if asset["id"] == saved_asset_id]
        assert len(knowledge_writes) == 2 and len(edited_assets) == 1
        assert len(knowledge_edited["assets"]) == len(knowledge_created["assets"])
        assert len({asset["id"] for asset in knowledge_edited["assets"]}) == len(knowledge_edited["assets"])
        assert edited_assets[0]["title"] == asset_title and edited_assets[0]["content"] == asset_body
        assert knowledge_edited["summary"] == subject_summary
        assert [asset for asset in knowledge_edited["assets"] if asset["id"] != saved_asset_id] == knowledge_before["assets"]
        page.remove_listener("request", track_knowledge_write)
        page.reload(wait_until="domcontentloaded")
        settle(page)
        expect(knowledge_dialog.get_by_role("button", name="编辑" + asset_title, exact=True)).to_have_count(1)
        expect(knowledge_dialog.get_by_text(asset_body, exact=True)).to_be_visible()
        expect(knowledge_dialog.get_by_role("button", name="保存到云端", exact=True)).to_be_disabled()
        assert api(context, knowledge_get)["snapshot"]["sections"]["knowledgeBase"]["knowledgeBase"] == knowledge_edited
        knowledge_balances_after = balances(context)
        personal_after = api(context, "/api/credits")
        assert knowledge_balances_after == knowledge_balances_before
        assert personal_after == personal_before
        (evidence / "knowledge-single-save.json").write_text(json.dumps({
            "clientId": brand_a["id"], "assetId": saved_asset_id,
            "createPatchRequests": 1, "editPatchRequests": 1,
            "beforeAssetCount": len(knowledge_before["assets"]),
            "afterCreateAssetCount": len(knowledge_created["assets"]),
            "afterEditAssetCount": len(knowledge_edited["assets"]),
            "expected": {"title": asset_title, "content": asset_body, "summary": subject_summary},
            "getVerified": True, "reloadVerified": True, "duplicateAssetIds": False,
            "premiumBefore": knowledge_balances_before, "premiumAfter": knowledge_balances_after,
            "personalBefore": personal_before, "personalAfter": personal_after,
        }, ensure_ascii=False, indent=2))
        snapshot(page, "11b-knowledge-single-save-persisted.png", top=False)
        knowledge_dialog.get_by_role("button", name="关闭资料库", exact=True).click()
        record("企业基础资料与事实资料新增、修改均只点一次云端保存；真实GET与刷新保留正文、原ID和唯一资料；品牌与个人积分零变化")
        goto(page, premium_path("brand"))
        page.get_by_role("navigation", name="工作台主导航", exact=True).get_by_role("link", name="内容创作", exact=True).click()
        page.wait_for_url(lambda u: urlparse(u).path == "/workspace", timeout=90000)
        settle(page)
        assert parse_qs(urlparse(page.url).query).get("module") == ["article"]
        shell(page)
        record("企业资料维护与文章生成返回原模块并保留当前品牌，资料入口打开原知识库对话框")

        # A real rejected import exercises backend validation and proves no partial write.
        goto(page, premium_path("topics"))
        vocabulary_route = "/api/account/premium/" + brand_a["id"] + "/vocabulary"
        vocabulary_before = api(context, vocabulary_route)
        page.locator("summary").filter(has_text="导入词库").click()
        page.get_by_role("textbox", name="词库文本", exact=True).fill("失败时不应新增的词项,分类,多余列")
        with page.expect_response(lambda response: response.url == origin + vocabulary_route and response.request.method == "POST") as rejected_import:
            page.get_by_role("button", name="导入词库", exact=True).click()
        assert rejected_import.value.status == 400
        expect(page.get_by_text("每行需有 1–200 字的词项，可选分类最多 60 字", exact=True)).to_be_visible()
        snapshot(page, "12-import-failure-state.png")
        page.reload(wait_until="domcontentloaded")
        settle(page)
        expect(page.get_by_role("cell", name=brand_a["word"], exact=True)).to_be_visible()
        expect(page.get_by_role("cell", name="失败时不应新增的词项", exact=True)).to_have_count(0)
        assert api(context, vocabulary_route) == vocabulary_before
        record("真实无效CSV被后端拒绝，显示可读错误，刷新后原词库保留且没有误写")

        # Every deep link retains the unified shell and requested brand on refresh.
        for kind in ["site", "site-articles", "site-leads", "site-settings", "insights", "topics", "cards", "meeting", "ppt", "media", "quota", "brand"]:
            goto(page, premium_path(kind, brand_b))
            shell(page, brand_b)
            page.reload(wait_until="domcontentloaded")
            settle(page)
            shell(page, brand_b)
        record("官网四标签、效果、词库、三种工具、媒体、额度及资料深链与刷新均保持乙品牌")

        # 390px mobile keeps drawer navigation, avoids document/main horizontal overflow.
        page.set_viewport_size({"width": 390, "height": 844})
        for kind in ["site", "site-articles", "site-leads", "site-settings", "insights", "topics", "cards", "meeting", "ppt", "media", "quota", "brand"]:
            goto(page, premium_path(kind))
            shell(page)
            overflow = page.evaluate("({document:document.documentElement.scrollWidth > innerWidth + 1, main:document.querySelector('main').scrollWidth > document.querySelector('main').clientWidth + 1})")
            assert not any(overflow.values()), (kind, overflow)
            snapshot(page, "mobile-" + kind + "-390px.png")
        for kind, route in [("home", home_path()), ("article", workspace_path())]:
            goto(page, route)
            shell(page)
            overflow = page.evaluate("({document:document.documentElement.scrollWidth > innerWidth + 1, main:document.querySelector('main').scrollWidth > document.querySelector('main').clientWidth + 1})")
            assert not any(overflow.values()), (kind, overflow)
            snapshot(page, "mobile-" + kind + "-390px.png")
        page.get_by_role("button", name="打开功能导航", exact=True).click()
        expect(page.get_by_role("button", name="关闭功能导航", exact=True)).to_be_visible()
        page.wait_for_function("() => {const r=document.querySelector('aside').getBoundingClientRect();return Math.abs(r.x)<1 && r.width===248}")
        snapshot(page, "mobile-navigation-390px.png")
        switch_brand(page, brand_b)
        page.get_by_role("button", name="打开功能导航", exact=True).click()
        page.keyboard.press("Escape")
        expect(page.get_by_role("button", name="打开功能导航", exact=True)).to_be_visible()
        page.set_viewport_size({"width": 1440, "height": 1100})
        record("390px全部分区无横向溢出，移动导航抽屉可打开、切品牌及Escape关闭")

        # No subscription and no brand are product states, not blank pages.
        for kind in ["site", "insights", "cards", "media", "quota", "brand"]:
            goto(page, premium_path(kind, unopened))
            shell(page, unopened)
            expect(page.locator("main").get_by_role("heading", name=re.compile("尚未开通"))).to_be_visible()
            assert brand_a["body"] not in page.locator("main").inner_text()
        snapshot(page, "13-unopened-brand.png")
        empty_context = browser.new_context(viewport={"width": 1440, "height": 1000})
        empty_context.route("**/*", network)
        empty_context.add_cookies([cookie("empty")])
        empty_page = empty_context.new_page()
        empty_page.on("pageerror", lambda error: page_errors.append(str(error)))
        goto(empty_page, "/account/premium")
        expect(empty_page.get_by_role("heading", name="先创建一个品牌", exact=True)).to_be_visible()
        empty_page.screenshot(path=str(evidence / "14-no-brands.png"), full_page=True)
        screenshots.append("14-no-brands.png")
        empty_context.close()
        record("未开通品牌各模块均有同壳提示；无品牌账号有创建品牌引导")

        private_routes = [premium_path(kind) for kind in ["site", "insights", "cards", "media", "quota", "brand"]]
        anon = browser.new_context()
        anon.route("**/*", network)
        anon_page = anon.new_page()
        anon_page.on("pageerror", lambda error: page_errors.append(str(error)))
        for route in private_routes:
            goto(anon_page, route)
            assert urlparse(anon_page.url).path == "/sign-in", anon_page.url
            redirect = parse_qs(urlparse(anon_page.url).query).get("redirect_url", [""])[0]
            assert redirect == route, (route, redirect)
        anon.close()
        for actor in ["managed", "restricted"]:
            limited = browser.new_context()
            limited.route("**/*", network)
            limited.add_cookies([cookie(actor)])
            limited_page = limited.new_page()
            limited_page.on("pageerror", lambda error: page_errors.append(str(error)))
            for route in private_routes:
                response = goto(limited_page, route)
                assert response.status == 404, (actor, route, response.status)
                assert brand_a["body"] not in limited_page.locator("body").inner_text()
            if actor == "restricted":
                goto(limited_page, workspace_path("penetration"))
                expect(limited_page.locator("aside")).to_be_attached()
                assert limited_page.locator("aside a[href*='/account/premium']").count() == 0
                limited_page.screenshot(path=str(evidence / "15-restricted-workspace.png"), full_page=True)
                screenshots.append("15-restricted-workspace.png")
            else:
                goto(limited_page, home_path(brand_b))
                expect(limited_page.get_by_role("heading", name="项目进展与效果", exact=True)).to_be_visible()
                expect(limited_page.get_by_role("button", name="写文章", exact=True)).to_have_count(0)
                expect(limited_page.get_by_role("button", name="记录动作", exact=True)).to_have_count(0)
                expect(limited_page.get_by_role("heading", name="执行日历", exact=True)).to_have_count(0)
                limited_page.get_by_role("link", name="查看执行记录与周月报", exact=True).click()
                settle(limited_page)
                expect(limited_page.get_by_role("heading", name="执行日历", exact=True)).to_be_visible()
                limited_page.go_back(wait_until="domcontentloaded")
                settle(limited_page)
                expect(limited_page.get_by_role("link", name="查看执行记录与周月报", exact=True)).to_be_visible()
                limited_page.screenshot(path=str(evidence / "15b-managed-home.png"), full_page=True)
                screenshots.append("15b-managed-home.png")
            limited.close()
        record("无登录保留目标深链进入登录；代管与受限账号拒绝高级页面；只读工作台未出现越权入口")

        for actor, route in [("firstUse", "/workspace?clientId=workspace-first-use&view=overview"), ("teamViewer", home_path() + "&teamId=" + quote(data["teamId"]))]:
            role_context = browser.new_context(viewport={"width": 1440, "height": 1000})
            role_context.route("**/*", network)
            role_context.add_cookies([cookie(actor)])
            role_page = role_context.new_page()
            role_page.on("pageerror", lambda error: page_errors.append(str(error)))
            goto(role_page, route)
            if actor == "firstUse":
                expect(role_page.get_by_role("button", name="导入企业资料", exact=True)).to_be_visible()
                assert urlparse(role_page.url).path == "/workspace"
                role_page.get_by_role("button", name="导入企业资料", exact=True).click()
                expect(role_page.get_by_role("dialog")).to_be_visible()
            else:
                expect(role_page.get_by_role("heading", name="查看已获授权的工作成果", exact=True)).to_be_visible()
                expect(role_page.get_by_role("link", name="内容创作", exact=True)).to_have_count(0)
                expect(role_page.get_by_role("link", name="效果报告", exact=True)).to_be_visible()
                assert role_page.locator("aside a[href*='/account/premium']").count() == 0
            role_page.screenshot(path=str(evidence / ("15-" + actor + "-home.png")), full_page=True)
            screenshots.append("15-" + actor + "-home.png")
            role_context.close()
        record("真实首次账号首页可导入资料；真实托管首页只读看结果；实际团队成员仅见授权模块")

        assert balances(context) == data["baseline"], "Navigation, filtering, empty/error states or refresh mutated premium quotas"
        record("全部浏览、筛选、切品牌、失败及权限检查前后，两个品牌三类额度完全不变")

        # A real local order through the UI; the operator receipt is synthetic and never sent out.
        goto(page, premium_path("media"))
        open_review(page)
        page.get_by_role("combobox", name=re.compile("^稿件来源")).select_option("manual")
        page.get_by_role("textbox", name="稿件标题", exact=True).fill("统一工作台实际下单验收")
        page.get_by_role("textbox", name="定稿正文", exact=True).fill(brand_a["body"])
        page.get_by_role("checkbox", name="我已核对定稿和目标栏目，确认提交此版本。", exact=True).check()
        page.get_by_role("button", name="提交媒体订单", exact=True).click()
        page.wait_for_url(lambda u: "order=" in u, timeout=90000)
        settle(page)
        shell(page)
        order_id = parse_qs(urlparse(page.url).query)["order"][0]
        detail = api(context, "/api/account/premium/" + brand_a["id"] + "/media?order=" + order_id)["order"]
        assert detail["title"] == "统一工作台实际下单验收"
        expect(page.get_by_text("待提交 · 预占 1 次", exact=True)).to_be_visible()
        snapshot(page, "16-media-submitted-local.png")
        api(context, "/api/admin/premium/media", {"action": "receipts", "rows": [{"itemId": item["id"], "state": "submitted", "supplierRef": "WORKSPACE-UI-FIXTURE"} for item in detail["items"]]}, actor="operator")
        api(context, "/api/admin/premium/media", {"action": "receipts", "rows": [{"itemId": item["id"], "state": "published", "url": "https://workspace-news.fixture.invalid/local/" + item["id"], "verified": True} for item in detail["items"]]}, actor="operator")
        page.reload(wait_until="domcontentloaded")
        settle(page)
        shell(page)
        expect(page.get_by_text("已见刊 · 已用 1 次", exact=True)).to_be_visible()
        snapshot(page, "17-media-published-receipt.png")
        old = "/account/premium?brand=" + brand_a["id"] + "&order=" + order_id
        goto(page, old)
        shell(page)
        expect(page.get_by_text("已见刊 · 已用 1 次", exact=True)).to_be_visible()
        record("媒体表单实际本地下单→原预占回执→合成运营见刊回执→刷新及旧链接兼容贯通")
        assert not page_errors, page_errors
        assert not issues, issues
        record("浏览器无未处理JavaScript异常；未触发模型调用或外发发布")
    except Exception:
        try:
            page.screenshot(path=str(evidence / "failure.png"), full_page=True)
            (evidence / "failure.html").write_text(page.content())
            (evidence / "failure.txt").write_text(page.url + "\n" + traceback.format_exc())
        finally:
            record("FAILED: " + traceback.format_exc().splitlines()[-1])
        raise
    finally:
        context.close()
        browser.close()
