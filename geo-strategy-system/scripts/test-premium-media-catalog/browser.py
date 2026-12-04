"""Browser acceptance for the disposable --media-catalog fixture only."""
import csv
import json
import os
from pathlib import Path
import re
import sys
import traceback
from urllib.parse import parse_qs, quote, urlparse

from playwright.sync_api import expect, sync_playwright

data = json.loads(Path(sys.argv[1]).read_text())
origin = data["origin"]
assert urlparse(origin).hostname == "127.0.0.1"
evidence = Path(data["evidence"])
brand_a, brand_b = data["brands"]
rich = next(row for row in data["channels"] if row["id"] == data["richId"])
passed, screenshots, page_errors, blocked_remote = [], [], [], []
expect.set_options(timeout=60000)


def record(name):
    passed.append(name)
    print("PASS", name, flush=True)
    (evidence / "browser-results.json").write_text(json.dumps({"passed": passed, "screenshots": screenshots,
        "pageErrors": page_errors, "blockedRemote": blocked_remote}, ensure_ascii=False, indent=2))


def route(brand=brand_a):
    return "/account/premium/" + quote(brand["id"]) + "/media"


def settle(page):
    page.wait_for_load_state("networkidle", timeout=90000)


def goto(page, target):
    response = page.goto(origin + target, wait_until="domcontentloaded", timeout=90000)
    settle(page)
    return response


def snapshot(page, filename, top=False):
    page.evaluate("() => document.fonts.ready")
    if top:
        page.locator("main").evaluate("e => e.scrollTo(0, 0)")
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
    page.screenshot(path=str(evidence / filename), full_page=True, animations="disabled")
    screenshots.append(filename)


def select_actor(context, actor):
    context.clear_cookies()
    context.add_cookies([{"name": "geo_session", "value": data["cookies"][actor].split("=", 1)[1], "url": origin}])


def api(context, target, body=None, actor=None):
    headers = {"origin": origin}
    if actor:
        headers["cookie"] = data["cookies"][actor]
    response = context.request.get(origin + target, headers=headers) if body is None else context.request.post(origin + target, headers=headers, data=body)
    assert response.ok, (target, response.status, response.text()[:400])
    return response.json()


def selected(page, count):
    if count == 0:
        expect(page.get_by_label("已选媒体", exact=True)).to_have_count(0)
        expect(page.get_by_role("button", name="核对稿件与下单", exact=True)).to_have_count(0)
        return
    expect(page.get_by_label("目标栏目", exact=True).locator("p[aria-live=polite]")).to_contain_text("已选 " + str(count) + " /")
    expect(page.get_by_label("已选媒体", exact=True).get_by_role("button")).to_have_count(count)


def visible_names(page):
    return page.locator("table tbody input[type=checkbox]").evaluate_all("els => els.map(e => e.getAttribute('aria-label'))")


def reset_filters(page):
    buttons = page.get_by_role("button", name="重置筛选", exact=True)
    if buttons.count():
        buttons.first.click()


def download_csv(page, filename):
    if not page.get_by_role("button", name="导出当前结果", exact=True).is_visible():
        page.get_by_text("更多筛选与导出", exact=True).click()
    with page.expect_download() as pending:
        page.get_by_role("button", name="导出当前结果", exact=True).click()
    pending.value.save_as(evidence / filename)
    raw = (evidence / filename).read_bytes()
    assert raw.startswith(b"\xef\xbb\xbf")
    with (evidence / filename).open(encoding="utf-8-sig", newline="") as file:
        return list(csv.DictReader(file))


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
    context = browser.new_context(viewport={"width": 1440, "height": 1000}, accept_downloads=True)
    context.set_default_timeout(30000)

    def network(request_route):
        request_url = request_route.request.url
        if request_url.startswith(origin) or request_url.startswith(("data:", "blob:")):
            request_route.continue_()
        else:
            blocked_remote.append(request_url)
            request_route.abort()

    context.route("**/*", network)
    page = context.new_page()
    page.on("pageerror", lambda error: page_errors.append(str(error)))
    page.on("console", lambda message: (evidence / "browser-console.log").open("a").write(message.type + ": " + message.text + "\n") if message.type in ["error", "warning"] else None)
    try:
        select_actor(context, "owner")
        goto(page, "/workspace?clientId=" + quote(brand_a["id"]) + "&module=article")
        expect(page.get_by_placeholder("生成后的 Markdown 内容会显示在这里", exact=True)).to_be_visible()
        page.evaluate("""() => {
            window.__navigationFrames = [];
            const sample = () => {
                window.__navigationFrames.push({at:performance.now(),path:location.pathname,
                    chrome:!!document.querySelector('aside nav[aria-label="工作台主导航"]'),
                    loading:document.body.innerText.includes('正在确认登录状态'),
                    faded:[...document.querySelectorAll('main .animate-fade-in-up')].some(e => +getComputedStyle(e).opacity < .9)});
                window.__navigationRaf = requestAnimationFrame(sample);
            }; sample();
        }""")
        for label, path in [("发布投放", "/publishing"), ("新闻与商业媒体", route()), ("企业资料", "/account/premium/" + brand_a["id"] + "/brand"), ("我的官网", "/account/premium/" + brand_a["id"] + "/site"), ("效果报告", "/workspace"), ("内容创作", "/workspace")]:
            page.get_by_role("navigation", name="工作台主导航").get_by_role("link", name=label, exact=True).click()
            page.wait_for_url(lambda value: urlparse(value).path == path, timeout=90000)
            settle(page)
            expect(page.get_by_role("navigation", name="工作台主导航")).to_be_visible()
        frames = page.evaluate("() => { cancelAnimationFrame(window.__navigationRaf); return window.__navigationFrames; }")
        (evidence / "navigation-frames.json").write_text(json.dumps(frames, ensure_ascii=False))
        assert not any(not f["chrome"] or f["loading"] or f["faded"] for f in frames), "Workspace flashed while navigating"
        record("跨模块逐帧检查：导航持续可见，无整页登录等待和内容淡入闪烁")
        expect(page.get_by_placeholder("生成后的 Markdown 内容会显示在这里", exact=True)).to_be_visible()
        edited = "# 当前编辑媒体定稿\n\n" + brand_a["body"] + "\n\n本次编辑标记 MEDIA-CURRENT-20261105。"
        page.get_by_placeholder("生成后的 Markdown 内容会显示在这里", exact=True).fill(edited)
        page.get_by_text("去发布", exact=True).click()
        with page.expect_response(lambda response: urlparse(response.url).path == "/api/article-generation/handoff" and response.request.method == "POST") as handoff_response:
            page.get_by_role("button", name="新闻 / 商业媒体", exact=True).click()
        handoff = handoff_response.value
        assert handoff.status == 200, handoff.text()
        assert handoff.request.post_data_json["article"] == edited
        page.wait_for_url(lambda value: urlparse(value).path == route(), timeout=90000)
        settle(page)
        handoff_query = parse_qs(urlparse(page.url).query)
        assert handoff_query.get("source") == ["workspace"]
        assert len(handoff_query.get("output", [])) == 1
        handoff_output = handoff_query["output"][0]
        saved_handoff = api(context, "/api" + route() + "?output=" + quote(handoff_output))["output"]
        assert saved_handoff["id"] == handoff_output
        assert saved_handoff["body"] == edited
        expect(page.get_by_role("heading", name="选择媒体", exact=True)).to_be_visible()
        expect(page.get_by_role("textbox", name="定稿正文", exact=True)).to_have_count(0)
        expect(page.get_by_label("按地区筛选", exact=True)).not_to_be_visible()
        expect(page.get_by_role("button", name="切换当前客户", exact=True)).to_contain_text(brand_a["name"])
        (evidence / "initial-rendered.html").write_text(page.content())
        snapshot(page, "01-catalog-desktop.png", top=True)
        page.set_viewport_size({"width": 390, "height": 844})
        snapshot(page, "initial-catalog-mobile.png", top=True)
        early_geometry = page.locator("main").evaluate("e => ({clientWidth:e.clientWidth,scrollWidth:e.scrollWidth,viewport:innerWidth,documentWidth:document.documentElement.scrollWidth})")
        (evidence / "initial-mobile-geometry.json").write_text(json.dumps(early_geometry, indent=2))
        print("MOBILE GEOMETRY", json.dumps(early_geometry), flush=True)
        page.set_viewport_size({"width": 1440, "height": 1000})
        table = page.get_by_role("table", name="可选媒体目录", exact=True)
        expect(table.locator("tbody tr")).to_have_count(20)
        all_news = [row for row in data["channels"] if row["kind"] == "news"]
        expected_names = page.evaluate("names => names.sort((a,b) => a.localeCompare(b,'zh-CN'))", [row["name"] for row in all_news])
        assert visible_names(page) == expected_names[:20]
        page.get_by_label("媒体排序", exact=True).select_option("name-desc")
        assert visible_names(page) == list(reversed(expected_names))[:20]
        page.get_by_label("媒体排序", exact=True).select_option("name")
        record("原文章工作台进入媒体目录，品牌与保存稿入口保留；27条新闻每页20条，名称正反排序正确")

        search = page.get_by_role("searchbox", name="筛选栏目", exact=True)
        search.fill("catalog-rich")
        page.get_by_role("checkbox", name=rich["name"], exact=True).check()
        page.get_by_role("button", name="核对稿件与下单", exact=True).click()
        expect(page.get_by_role("heading", name="核稿下单", exact=True)).to_be_visible()
        expect(page.get_by_role("textbox", name="定稿正文", exact=True)).to_have_value(edited)
        expect(page.get_by_role("combobox", name="稿件来源", exact=True)).to_have_value(handoff_output)
        expect(page.get_by_role("checkbox", name="我已核对定稿和目标栏目，确认提交此版本。", exact=True)).not_to_be_checked()
        snapshot(page, "current-editor-handoff.png")
        page.get_by_role("button", name="← 调整已选媒体（1）", exact=True).click()
        page.get_by_role("button", name="清空已选", exact=True).click()
        reset_filters(page)
        record("真实数据库 handoff 保存当前编辑正文，仅携带 output 标识；选择后核稿自动带入该版本，尚未确认下单")
        search.fill("CATALOG-RICH")
        expect(table.locator("tbody tr")).to_have_count(1)
        assert visible_names(page) == [rich["name"]]
        search.fill("精准组合")
        expect(table.locator("tbody tr")).to_have_count(1)
        page.get_by_role("button", name="科技", exact=True).click()
        page.get_by_text("更多筛选与导出", exact=True).click()
        page.get_by_label("按合作分站筛选", exact=True).select_option("industry")
        page.get_by_label("按地区筛选", exact=True).select_option("浙江")
        page.get_by_label("按链接要求筛选", exact=True).select_option("allowed")
        page.get_by_label("按出稿时间筛选", exact=True).select_option("same_day")
        page.get_by_label("按周末可发筛选", exact=True).select_option("yes")
        expect(table.locator("tbody tr")).to_have_count(1)
        table.get_by_text("查看要求", exact=True).click()
        expect(table).to_contain_text(rich["notes"])
        filtered_csv = download_csv(page, "filtered-catalog.csv")
        assert len(filtered_csv) == 1
        assert filtered_csv[0]["媒体名称"] == rich["name"]
        assert filtered_csv[0]["投稿要求"] == rich["notes"]
        page.get_by_label("按周末可发筛选", exact=True).select_option("no")
        expect(page.get_by_text("没有匹配的栏目，请调整筛选条件。", exact=True)).to_be_visible()
        expect(page.get_by_role("button", name="导出当前结果", exact=True)).to_be_disabled()
        reset_filters(page)
        search.fill("legacy.fixture")
        expect(table).to_contain_text("类型未登记")
        expect(table).to_contain_text("地区未登记")
        expect(table).to_contain_text("链接要求待确认")
        expect(table).to_contain_text("时效待确认")
        expect(table).to_contain_text("周末待确认")
        reset_filters(page)
        rows = download_csv(page, "all-news-catalog.csv")
        assert len(rows) == 27 and {row["媒体名称"] for row in rows} == {row["name"] for row in all_news}
        assert next(row for row in rows if row["媒体名称"] == "新闻栏目25")["投稿要求"] == "'=SUM(1,2)"
        record("名称及域名搜索、六项组合筛选、零结果和旧资料待确认展示通过；CSV含全部分页结果，正确转义换行引号并中和公式")

        page.get_by_role("checkbox", name="选择当前页栏目", exact=True).check()
        selected(page, 20)
        page.get_by_role("button", name="下一页媒体", exact=True).click()
        expect(table.locator("tbody tr")).to_have_count(7)
        page_two = visible_names(page)
        for name in page_two:
            expect(page.get_by_role("checkbox", name=name, exact=True)).to_be_disabled()
        page.get_by_role("button", name="从已选移除" + expected_names[0], exact=True).click()
        selected(page, 19)
        page.get_by_role("checkbox", name=page_two[0], exact=True).check()
        selected(page, 20)
        search.fill("不存在的合成媒体")
        selected(page, 20)
        expect(page.get_by_text("没有匹配的栏目，请调整筛选条件。", exact=True)).to_be_visible()
        page.get_by_role("button", name="从已选移除" + page_two[0], exact=True).click()
        selected(page, 19)
        reset_filters(page)
        expect(page.get_by_role("checkbox", name=expected_names[1], exact=True)).to_be_checked()
        page.get_by_role("button", name="清空已选", exact=True).click()
        page.get_by_role("checkbox", name=expected_names[0], exact=True).check()
        page.get_by_role("button", name="下一页媒体", exact=True).click()
        page.get_by_role("checkbox", name=page_two[0], exact=True).check()
        selected(page, 2)
        page.get_by_role("button", name="上一页媒体", exact=True).click()
        expect(page.get_by_role("checkbox", name=expected_names[0], exact=True)).to_be_checked()
        page.get_by_role("radio", name=re.compile("^商业媒体")).locator("..").click()
        expect(page.get_by_role("radio", name=re.compile("^商业媒体"))).to_be_checked()
        expect(table.locator("tbody tr")).to_have_count(8)
        selected(page, 0)
        page.get_by_role("button", name="选取当前结果", exact=True).click()
        selected(page, 8)
        page.get_by_role("button", name="取消本页选择", exact=True).click()
        selected(page, 0)
        page.get_by_role("radio", name=re.compile("^新闻媒体")).locator("..").click()
        expect(page.get_by_role("radio", name=re.compile("^新闻媒体"))).to_be_checked()
        record("当前页全选止于20条，翻页保留已选，达到上限禁选；筛选后仍可删已选，商业切换清空且本页取消可用")

        search.fill("catalog-rich")
        page.get_by_role("button", name="收藏" + rich["name"], exact=True).click()
        storage_key = "shitu:media-favorites:" + data["users"]["owner"] + ":" + brand_a["id"]
        assert json.loads(page.evaluate("key => localStorage.getItem(key)", storage_key)) == [rich["id"]]
        page.reload(wait_until="domcontentloaded")
        settle(page)
        page.get_by_role("button", name="我的收藏", exact=True).click()
        expect(table.locator("tbody tr")).to_have_count(1)
        expect(page.get_by_role("button", name="取消收藏" + rich["name"], exact=True)).to_have_attribute("aria-pressed", "true")
        page.get_by_role("button", name="切换当前客户", exact=True).hover()
        page.get_by_role("option", name=brand_b["name"], exact=True).click()
        page.wait_for_url(lambda value: urlparse(value).path == route(brand_b), timeout=90000)
        settle(page)
        page.get_by_role("button", name="我的收藏", exact=True).click()
        expect(page.get_by_text("没有匹配的栏目，请调整筛选条件。", exact=True)).to_be_visible()
        page.get_by_role("button", name="切换当前客户", exact=True).hover()
        page.get_by_role("option", name=brand_a["name"], exact=True).click()
        page.wait_for_url(lambda value: urlparse(value).path == route(), timeout=90000)
        settle(page)
        select_actor(context, "funded")
        goto(page, route())
        page.get_by_role("button", name="我的收藏", exact=True).click()
        expect(page.get_by_text("没有匹配的栏目，请调整筛选条件。", exact=True)).to_be_visible()
        assert json.loads(page.evaluate("key => localStorage.getItem(key)", storage_key)) == [rich["id"]]
        select_actor(context, "owner")
        goto(page, route())
        page.get_by_role("button", name="我的收藏", exact=True).click()
        expect(table.locator("tbody tr")).to_have_count(1)
        snapshot(page, "02-favorites-desktop.png", top=True)
        record("收藏刷新后保留，同浏览器切换品牌与同编号的另一账号均隔离，返回原账号恢复原收藏")

        page.get_by_role("checkbox", name=rich["name"], exact=True).check()
        page.get_by_role("button", name="核对稿件与下单", exact=True).click()
        source = page.get_by_role("combobox", name="稿件来源", exact=True)
        choices = source.locator("option").all_text_contents()
        assert any(brand_a["name"] in value for value in choices)
        assert not any(brand_b["name"] in value for value in choices)
        source.select_option(data["outputs"][brand_a["id"]]["id"])
        expect(page.get_by_role("textbox", name="定稿正文", exact=True)).to_have_value(re.compile(re.escape(brand_a["body"])))
        confirmation = page.get_by_role("checkbox", name="我已核对定稿和目标栏目，确认提交此版本。", exact=True)
        submit = page.get_by_role("button", name="提交媒体订单", exact=True)
        expect(submit).to_be_disabled()
        confirmation.check()
        expect(submit).to_be_enabled()
        page.get_by_role("button", name="← 调整已选媒体（1）", exact=True).click()
        page.get_by_role("button", name="从已选移除" + rich["name"], exact=True).click()
        expect(page.get_by_role("textbox", name="定稿正文", exact=True)).to_have_count(0)
        page.get_by_role("checkbox", name=rich["name"], exact=True).check()
        page.get_by_role("button", name="核对稿件与下单", exact=True).click()
        expect(confirmation).not_to_be_checked()
        expect(submit).to_be_disabled()
        confirmation.check()
        expect(page.locator("#media-draft")).to_be_visible()
        snapshot(page, "03-selected-and-draft-desktop.png")
        with page.expect_response(lambda response: urlparse(response.url).path == "/api" + route() and response.request.method == "POST") as submitted:
            submit.click()
        response = submitted.value
        assert response.status == 200, response.text()
        payload = response.request.post_data_json
        assert set(payload) == {"subscriptionId", "kind", "title", "body", "channelIds", "confirmed"}
        assert payload["kind"] == "news" and payload["confirmed"] is True and payload["channelIds"] == [rich["id"]]
        assert brand_a["body"] in payload["body"]
        order_id = response.json()["orderId"]
        page.wait_for_url(lambda value: parse_qs(urlparse(value).query).get("order") == [order_id], timeout=90000)
        settle(page)
        held = api(context, "/api/account/premium/" + brand_a["id"])["subscription"]["balances"]
        assert held["news"]["held"] == 1 and held["news"]["available"] == 199
        assert held["credits"] == data["baseline"]["owner"]["credits"]
        order = api(context, "/api" + route() + "?order=" + order_id)["order"]
        result = api(context, "/api/admin/premium/media", {"action": "receipts", "rows": [{"itemId": order["items"][0]["id"], "state": "rejected", "verified": True, "note": "浏览器合成验收退稿，未向外部投放"}]}, "operator")
        assert result["results"][0]["ok"] is True
        page.reload(wait_until="domcontentloaded")
        settle(page)
        expect(page.get_by_text("已退稿 · 已返还 1 次", exact=True)).to_be_visible()
        snapshot(page, "04-receipt-desktop.png", top=True)
        (evidence / "ui-order.json").write_text(json.dumps({"payload": payload, "orderId": order_id, "held": held, "afterRollback": api(context, "/api/account/premium/" + brand_a["id"])["subscription"]["balances"]}, ensure_ascii=False, indent=2))
        record("本品牌保存成稿载入和确认重置通过；原POST结构提交成功，只有新闻预占1条，合成退稿后原额返还")

        page.set_viewport_size({"width": 390, "height": 844})
        goto(page, route())
        expect(table).not_to_be_visible()
        snapshot(page, "05-catalog-mobile.png", top=True)
        geometry = page.locator("main").evaluate("e => ({clientWidth:e.clientWidth,scrollWidth:e.scrollWidth,viewport:innerWidth,documentWidth:document.documentElement.scrollWidth})")
        (evidence / "mobile-geometry.json").write_text(json.dumps(geometry, indent=2))
        assert geometry["scrollWidth"] <= geometry["clientWidth"] + 1, geometry
        assert geometry["documentWidth"] <= geometry["viewport"] + 1, geometry
        search.fill("catalog-rich")
        page.get_by_role("button", name="选择" + rich["name"], exact=True).click()
        selected(page, 1)
        page.get_by_role("button", name="投稿要求", exact=True).click()
        expect(page.get_by_label("目标栏目", exact=True)).to_contain_text(rich["notes"])
        snapshot(page, "06-selected-mobile.png", top=True)
        page.get_by_role("button", name="从已选移除" + rich["name"], exact=True).click()
        selected(page, 0)
        reset_filters(page)
        search.fill("news-25.fixture")
        long_geometry = page.locator("main").evaluate("e => ({clientWidth:e.clientWidth,scrollWidth:e.scrollWidth})")
        assert long_geometry["scrollWidth"] <= long_geometry["clientWidth"] + 1, long_geometry
        record("390px移动卡片支持筛选、选择、展开要求与移除，合法40字符目录字段不溢出")

        page.set_viewport_size({"width": 1440, "height": 1000})
        select_actor(context, "operator")
        stored_channel = next(row for row in api(context, "/api/admin/premium/media")["channels"] if row["id"] == rich["id"])
        for key in ["category", "region", "linkPolicy", "turnaround", "weekend", "notes"]:
            assert stored_channel[key] == rich[key]
        (evidence / "admin-channel-before.json").write_text(json.dumps(stored_channel, ensure_ascii=False, indent=2))
        goto(page, "/admin/premium/media")
        # Native details/select can react before React hydrates during a cold dev compile.
        # Wait for this form's actual change handler before changing the server-rendered DOM.
        page.wait_for_function("""id => {
            const select = [...document.querySelectorAll('select')].find(el => [...el.options].some(option => option.value === id));
            return select && Object.keys(select).some(key => key.startsWith('__reactProps$') && typeof select[key]?.onChange === 'function');
        }""", arg=rich["id"], timeout=90000)
        page.get_by_text(re.compile("^可投放栏目 · 35$")).click()
        page.get_by_role("combobox", name="维护栏目", exact=True).select_option(rich["id"])
        expect(page.get_by_role("textbox", name="频道行业", exact=True)).to_have_value("科技")
        expect(page.get_by_role("textbox", name="地区", exact=True)).to_have_value("浙江")
        expect(page.get_by_role("combobox", name="链接政策", exact=True)).to_have_value("allowed")
        expect(page.get_by_role("combobox", name="出稿时效", exact=True)).to_have_value("same_day")
        expect(page.get_by_role("combobox", name="周末可发", exact=True)).to_have_value("true")
        notes = page.get_by_role("textbox", name="投稿说明（客户可见）", exact=True)
        expect(notes).to_have_value(rich["notes"])
        revised = "运营在隔离验收中补充的客户投稿说明。"
        notes.fill(revised)
        page.get_by_role("button", name="保存栏目资料", exact=True).click()
        expect(page.get_by_role("status")).to_contain_text("栏目资料已更新")
        page.get_by_role("combobox", name="维护栏目", exact=True).scroll_into_view_if_needed()
        snapshot(page, "07-admin-catalog-desktop.png")
        updated = next(row for row in api(context, "/api/admin/premium/media")["channels"] if row["id"] == rich["id"])
        assert updated["notes"] == revised and updated["category"] == "科技"
        select_actor(context, "owner")
        goto(page, route())
        search.fill("catalog-rich")
        table.get_by_text("查看要求", exact=True).click()
        expect(table).to_contain_text(revised)
        record("运营页面回填全部栏目资料，保存更新后客户目录同步显示，目录维护未触发下单")
        # Extreme-width values remain in earlier evidence; final previews use ordinary synthetic copy.
        api(context, "/api/admin/premium/media", {"action": "channel", "kind": "news", "name": "新闻栏目25", "hostname": "news-25.fixture.invalid",
            "category": "工业贸易", "region": "全国", "notes": "发布前请核对产品型号及公开规格。"}, "operator")
        goto(page, route())
        page.get_by_role("checkbox", name=rich["name"], exact=True).check()
        page.get_by_role("checkbox", name="新闻栏目01", exact=True).check()
        selected(page, 2)
        snapshot(page, "final-catalog-desktop.png", top=True)
        page.set_viewport_size({"width": 390, "height": 844})
        search.fill("catalog-rich")
        page.get_by_label("目标栏目", exact=True).evaluate("e => e.scrollIntoView({block: 'start'})")
        snapshot(page, "final-catalog-mobile.png")
        record("已生成正常中文资料的桌面和移动端代表截图，媒体均为合成夹具，已选未提交")
        assert page_errors == [], page_errors
        assert blocked_remote == [], blocked_remote
        record("全程仅本地请求，浏览器未出现JavaScript异常")
    except Exception:
        (evidence / "browser-failure.txt").write_text(traceback.format_exc())
        (evidence / "failure-page.html").write_text(page.content())
        page.screenshot(path=str(evidence / "failure.png"), full_page=True)
        raise
    finally:
        context.close()
        browser.close()
