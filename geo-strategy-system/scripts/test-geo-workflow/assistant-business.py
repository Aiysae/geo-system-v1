import json
import os
import sys
import zipfile
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

with open(sys.argv[1]) as stream:
    fixture = json.load(stream)
origin = fixture["origin"]
assert urlparse(origin).hostname in ("localhost", "127.0.0.1")
with sync_playwright() as api:
    browser = api.chromium.launch(executable_path=os.environ["PLAYWRIGHT_CHROMIUM_EXECUTABLE"], headless=True)
    context = browser.new_context(accept_downloads=True, service_workers="block")
    key, value = fixture["cookie"].split("=", 1)
    context.add_cookies([{"name": key, "value": value, "url": origin}])
    page = context.new_page()
    page.goto(origin + "/workspace?clientId=" + fixture["clientId"], wait_until="domcontentloaded", timeout=150000)
    page.wait_for_load_state("networkidle", timeout=60000)
    page.get_by_role("button", name="打开途途", exact=True).click(timeout=90000)
    panel = page.get_by_role("dialog", name="途途", exact=True)
    textbox = panel.get_by_role("textbox", name="给途途发消息")
    log = panel.get_by_role("log")
    def ask(message):
        textbox.fill(message)
        with page.expect_response(lambda res: "/api/workspace-assistant" in res.url and res.request.method == "POST", timeout=90000) as result:
            panel.get_by_role("button", name="发送消息", exact=True).click()
        reply = result.value
        assert reply.ok, (reply.status, reply.text()[:300])
        return reply.json()["conversation"]

    ask("根据产品手册，告诉我保修多久，标出出处。")
    expect(log).to_contain_text("24 个月")
    expect(log).to_contain_text("第 7 页")
    assert ask("写两篇文章要多少积分？")["status"] == "idle"
    msg = "看看我们上周在豆包的提及情况，跟前一周比一下；挑一个薄弱问题，给采购负责人写两篇，第一篇做成图文发我下载，第二篇先留草稿。"
    chat = ask(msg)
    print("Compound reply:", [m["text"] for m in chat["messages"][-3:]], flush=True)
    assert chat["status"] == "waiting"
    expect(log).to_contain_text("下降 50 个百分点")
    expect(log).to_contain_text("预计共用")
    ask("开始")
    expect(panel.locator("details")).to_have_count(3, timeout=200000)
    ask("把第一篇的图文和发布文案打包给我")
    link = panel.get_by_role("link", name="下载图文和发布文案（ZIP）", exact=True)
    with page.expect_download(timeout=60000) as download_event:
        link.last.click()
    with zipfile.ZipFile(download_event.value.path()) as archive:
        assert "发布文案.txt" in archive.namelist()
        assert archive.read("发布文案.txt").decode("utf-8").strip()
        assert any(name.lower().endswith((".png",".jpg",".jpeg",".webp")) for name in archive.namelist())
    assert len(context.pages) == 1
    browser.close()
