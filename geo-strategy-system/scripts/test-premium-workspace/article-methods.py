"""Article method UI checks on the disposable workspace fixture only."""
import json
import os
from pathlib import Path
import re
import sys
import traceback
from urllib.parse import parse_qs, quote, urlparse

from playwright.sync_api import expect, sync_playwright

data = json.loads(Path(sys.argv[1]).read_text())
origin, evidence, brand = data["origin"], Path(data["evidence"]), data["brands"][0]
assert urlparse(origin).hostname == "127.0.0.1"
expect.set_options(timeout=60000)
passed, shots, page_errors, issues, submissions = [], [], [], [], []
workspace = "/workspace?clientId=" + quote(brand["id"]) + "&module=article"
methods = ["problemSolution", "primaryEvidence", "evidenceStory", "explainer", "industryWhitepaper", "entityKnowledge", "recommendationComparison"]


def save():
    (evidence / "browser-results.json").write_text(json.dumps({
        "passed": passed, "screenshots": shots, "pageErrors": page_errors, "issues": issues,
        "submissions": submissions, "scope": "isolated local UI; generation submission captured, model/ledger tested separately by --billing",
    }, ensure_ascii=False, indent=2))


def record(message):
    passed.append(message)
    print("PASS", message, flush=True)
    save()


def network(route):
    request = route.request
    if request.url == origin + "/api/background-jobs" and request.method == "POST":
        submissions.append(request.post_data_json)
        route.fulfill(status=400, content_type="application/json", body=json.dumps({"error": "本地界面验收已记录提交，未调用模型"}))
    elif request.url.startswith((origin + "/", "data:", "blob:")):
        route.continue_()
    else:
        issues.append("unexpected remote browser request: " + request.url)
        route.abort()


def settle(page):
    page.wait_for_load_state("networkidle", timeout=90000)
    page.evaluate("() => document.fonts.ready")


def capture(page, name):
    settle(page)
    geometry = page.evaluate("""() => ({width:innerWidth, document:document.documentElement.scrollWidth,
      main: [...document.querySelectorAll('main')].map(e=>({width:e.clientWidth,scroll:e.scrollWidth}))})""")
    assert geometry["document"] <= geometry["width"] + 1, geometry
    assert all(item["scroll"] <= item["width"] + 1 for item in geometry["main"]), geometry
    page.screenshot(path=str(evidence / (name + ".png")), full_page=True, animations="disabled", style="nextjs-portal{visibility:hidden!important}")
    shots.append(name + ".png")
    save()


def open_directions(page):
    summary = page.locator("summary").filter(has_text="文章方向与版式")
    if not summary.evaluate("e=>e.parentElement.open"):
        summary.click()


def open_publish(page):
    summary = page.locator("summary").filter(has_text="去发布")
    if not summary.evaluate("e=>e.parentElement.open"):
        summary.click()


with sync_playwright() as p:
    cache = Path.home() / ("Library/Caches/ms-playwright" if sys.platform == "darwin" else ".cache/ms-playwright")
    candidates = sorted(cache.glob("chromium_headless_shell-*/**/chrome-headless-shell"), reverse=True)
    executable = os.environ.get("PLAYWRIGHT_CHROMIUM_EXECUTABLE") or (str(candidates[0]) if candidates else None)
    browser = p.chromium.launch(headless=True, executable_path=executable)
    try:
        for viewport, size in [("desktop", {"width": 1440, "height": 1100}), ("mobile", {"width": 390, "height": 844})]:
            context = browser.new_context(viewport=size)
            context.set_default_timeout(90000)
            context.route("**/*", network)
            context.add_cookies([{"name": "geo_session", "value": data["cookies"]["owner"].split("=", 1)[1], "url": origin}])
            page = context.new_page()
            page.on("pageerror", lambda error: page_errors.append(str(error)))
            page.on("request", lambda request: (evidence / "browser-requests.log").open("a").write(request.method + " " + request.url + "\n"))
            page.on("response", lambda response: (evidence / "browser-requests.log").open("a").write(str(response.status) + " " + response.url + "\n") if "/api/" in response.url else None)
            page.on("requestfailed", lambda request: (evidence / "browser-requests.log").open("a").write("FAILED " + request.url + " " + str(request.failure) + "\n"))
            page.on("console", lambda message: (evidence / "browser-console.log").open("a").write(message.type + ": " + message.text + "\n") if message.type in ["error", "warning"] else None)
            # Compile the session route before mounting the large workspace in a cold dev server.
            session = context.request.get(origin + "/api/me", timeout=90000)
            assert session.ok and session.json()["user"]["email"] == data["email"]
            page.goto(origin + workspace, wait_until="domcontentloaded", timeout=120000)
            settle(page)
            page.get_by_role("button", name="单篇生成", exact=True).click()
            form = page.get_by_label("内容形式", exact=True)
            expect(form).to_be_visible()
            assert form.locator("option").evaluate_all("es=>es.map(e=>e.value)") == ["article", "shortVideoScript", "brandSingleQuestionVideoScript"]
            expect(page.get_by_role("group", name="稿件适配平台", exact=True)).to_be_visible()
            expect(page.get_by_label("文章方向", exact=True)).not_to_be_visible()
            page.get_by_label("文章主题 / 用户问题", exact=True).fill("探针校准是什么？")
            page.get_by_role("group", name="稿件适配平台", exact=True).get_by_role("radio", name="官网", exact=True).check()
            capture(page, viewport + "-article")
            open_directions(page)
            direction = page.get_by_label("文章方向", exact=True)
            assert direction.locator("option").evaluate_all("es=>es.map(e=>e.value)") == ["auto"] + methods
            for method in methods:
                direction.select_option(method)
                expect(direction).to_have_value(method)
                expect(page.get_by_role("radio", name="官网", exact=True)).to_be_checked()
                cost = 5 if method == "problemSolution" else 8
                expect(page.get_by_role("button", name=re.compile(r"重新生成文章.*" + str(cost) + r" 积分"))).to_be_visible()
            capture(page, viewport + "-directions")
            direction.select_option("auto")
            page.get_by_label("文章主题 / 用户问题", exact=True).fill("如何核验探针随箱记录？")
            expect(page.get_by_role("button", name=re.compile(r"重新生成文章.*5 积分"))).to_be_visible()
            page.get_by_label("文章主题 / 用户问题", exact=True).fill("探针校准是什么？")
            expect(page.get_by_role("button", name=re.compile(r"重新生成文章.*8 积分"))).to_be_visible()
            if viewport == "desktop":
                direction.select_option("entityKnowledge")
                with page.expect_request(lambda req: req.url == origin + "/api/background-jobs" and req.method == "POST"):
                    page.get_by_role("button", name=re.compile(r"重新生成文章.*8 积分")).click()
                settle(page)
                submitted = submissions[-1]["payload"]
                assert submitted["methodology"]["methodKey"] == "entityKnowledge", submitted
                assert submitted["methodology"]["routingVersion"] == "method-v1", submitted
                assert submitted["methodology"]["targetPlatform"] == "officialSite", submitted
                assert submitted["promptKey"] == "mediaIndustryAnalysis", submitted
            record(viewport + "：七类方向、自动选题、平台保持和5/8积分显示一致")

            for key in ["shortVideoScript", "brandSingleQuestionVideoScript"]:
                form.select_option(key)
                expect(page.get_by_role("group", name="稿件适配平台", exact=True)).not_to_be_visible()
                capture(page, viewport + "-" + key)
            form.select_option("article")
            page.get_by_role("button", name="批量生产", exact=True).click()
            for name in ["手动 / Excel", "疑问句池", "发布计划"]:
                page.get_by_role("button", name=name, exact=True).click()
                settle(page)
            page.get_by_role("button", name="手动 / Excel", exact=True).click()
            expect(page.get_by_text("正在读取批量任务", exact=True)).not_to_be_visible()
            capture(page, viewport + "-batch")
            page.get_by_role("button", name="文章改写", exact=True).click()
            expect(page.get_by_placeholder("粘贴需要改写的文章链接")).to_be_visible()
            capture(page, viewport + "-rewrite")
            record(viewport + "：两种视频脚本、手动/Excel、问题池、发布计划、改写入口均保留")

            page.get_by_role("button", name="单篇生成", exact=True).click()
            page.get_by_label("内容形式", exact=True).select_option("article")
            page.get_by_role("button", name="编辑", exact=True).click()
            reviewed = "# 本地文章流程验收\n\n" + brand["body"] + "\n\n这是当前编辑版的交接标记。"
            page.locator("textarea.geo-plain-editor").fill(reviewed)
            page.get_by_role("button", name="预览", exact=True).click()
            expect(page.get_by_text("这是当前编辑版的交接标记。", exact=True)).to_be_visible()
            expect(page.get_by_text("当前稿件，可编辑、预览和导出", exact=True)).to_be_visible()
            open_publish(page)
            for name in ["自有账号", "新闻 / 商业媒体", "品牌官网"]:
                expect(page.get_by_role("button", name=name, exact=True)).to_be_visible()
            capture(page, viewport + "-preview-publish")
            if viewport == "desktop":
                page.get_by_role("button", name="新闻 / 商业媒体", exact=True).click()
                page.wait_for_url(re.compile(r"/media\?"), timeout=90000)
                settle(page)
                output_id = parse_qs(urlparse(page.url).query)["output"][0]
                result = context.request.get(origin + "/api/account/premium/" + brand["id"] + "/media?output=" + output_id).json()
                assert result["output"]["body"] == reviewed
                capture(page, "desktop-media-handoff")
                page.go_back(wait_until="domcontentloaded")
                settle(page)
                open_publish(page)
                page.get_by_role("button", name="品牌官网", exact=True).click()
                page.wait_for_url(re.compile(r"/site\?"), timeout=90000)
                settle(page)
                assert parse_qs(urlparse(page.url).query)["output"] == [output_id]
                expect(page.get_by_text(reviewed, exact=True)).to_be_visible()
                capture(page, "desktop-site-handoff")
            record(viewport + "：当前稿编辑、预览和发布交接保留，无自动下单或上线")
            context.close()
        assert not page_errors, page_errors
        assert not issues, issues
        save()
    except Exception:
        traceback.print_exc()
        issues.append(traceback.format_exc())
        try:
            page.screenshot(path=str(evidence / "failure.png"), full_page=True)
            (evidence / "failure.html").write_text(page.content())
        except Exception:
            pass
        save()
        raise
    finally:
        browser.close()
