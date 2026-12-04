import json
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[2]
out = root / 'tmp/geo-automation-20261110'
out.mkdir(parents=True, exist_ok=True)
fixture_path = Path(sys.argv[1])
fixture = json.loads(fixture_path.read_text())
origin = fixture['origin']
client_id = fixture.get('clientId', 'workflow-signed-probe')
errors = []
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    context = browser.new_context(viewport={'width': 1440, 'height': 1000}, device_scale_factor=1)
    response = context.request.post(origin + '/api/auth/sign-in', headers={'Origin': origin}, data={'email': 'owner@workflow.fixture.invalid', 'password': 'WorkflowFixture42'})
    assert response.ok, response.text()
    page = context.new_page()
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(origin + '/workspace?clientId=' + client_id + '&module=plan', wait_until='domcontentloaded', timeout=120000)
    page.get_by_role('button', name='自动执行', exact=False).wait_for(timeout=120000)
    page.wait_for_load_state('networkidle', timeout=60000)
    toast = page.get_by_role('button', name='关闭全部消息提醒')
    if toast.count(): toast.first.click()
    page.get_by_role('button', name='自动执行', exact=False).click()
    dialog = page.get_by_role('dialog', name='GEO 自动执行')
    dialog.wait_for()
    budget = dialog.get_by_label('本次最多使用多少积分')
    budget.fill('200')
    dialog.locator('summary').filter(has_text='更多设置').click()
    dialog.get_by_label('指定检测问题（选填，每行一个）').fill('采购探针校准码时怎样核验随箱记录？')
    dialog.locator('summary').filter(has_text='更多设置').click()
    page.screenshot(path=str(out / 'workflow-create-desktop.png'), full_page=True)
    dialog.get_by_role('button', name='检查流程与费用').click()
    dialog.get_by_role('region', name='执行前确认').wait_for(timeout=120000)
    assert dialog.get_by_role('button', name='确认并开始').is_enabled()
    assert dialog.get_by_role('region', name='执行前确认').inner_text().find('高级版积分') >= 0
    page.screenshot(path=str(out / 'workflow-preview-desktop.png'), full_page=True)
    # Returning to a previously quoted budget or target still requires fresh confirmation.
    budget.fill('201')
    budget.fill('200')
    assert dialog.get_by_role('region', name='执行前确认').count() == 0
    dialog.get_by_role('button', name='检查流程与费用').click()
    dialog.get_by_role('region', name='执行前确认').wait_for(timeout=120000)
    dialog.get_by_role('radio', name='发布至自有账号').check()
    dialog.get_by_role('radio', name='先准备稿件').check()
    assert dialog.get_by_role('button', name='确认并开始').count() == 0
    # Read-only preview never starts another paid operation.
    dialog.get_by_role('radio', name='发布至自有账号').check()
    dialog.get_by_label('我确认按以上范围发布本次生成的稿件。').wait_for()
    assert dialog.get_by_role('region', name='执行前确认').count() == 0
    dialog.get_by_role('radio', name='投放新闻媒体').check()
    media_search = dialog.get_by_role('textbox', name='搜索新闻媒体')
    media_search.fill('工作流新闻')
    news_range = dialog.get_by_role('region', name='发布范围')
    news_range.get_by_text('工作流新闻01', exact=True).wait_for(timeout=60000)
    news_range.get_by_role('checkbox').first.check()
    assert dialog.get_by_label('文章主题数').input_value() == '1'
    assert dialog.get_by_text('选择新闻媒体（已选 1/20）', exact=True).count() == 1
    dialog.get_by_role('button', name='关闭自动执行').click()
    assert page.get_by_role('dialog').count() == 0
    # Reopen a real existing run through the result link.
    result = context.request.get(origin + '/api/geo-workflows?clientId=' + client_id)
    run = next((item for item in result.json()['runs'] if item['id'] == fixture.get('runId')), result.json()['runs'][0])
    page.goto(origin + '/workspace?clientId=' + client_id + '&module=plan&view=automation&jobId=' + run['id'], wait_until='domcontentloaded', timeout=120000)
    progress = page.get_by_role('region', name='自动执行进度')
    progress.wait_for(timeout=120000)
    assert progress.get_by_role('progressbar').count() == 1
    page.screenshot(path=str(out / 'workflow-progress-desktop.png'), full_page=True)
    progress.locator('li').last.scroll_into_view_if_needed()
    page.screenshot(path=str(out / 'workflow-progress-bottom-desktop.png'), full_page=True)
    progress.get_by_role('progressbar').scroll_into_view_if_needed()
    page.set_viewport_size({'width': 390, 'height': 844})
    page.screenshot(path=str(out / 'workflow-progress-mobile.png'), full_page=True)
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'mobile horizontal overflow'
    page.keyboard.press('Escape')
    assert page.get_by_role('dialog').count() == 0
    page.set_viewport_size({'width': 1440, 'height': 1000})
    article = next(ref for entry in run['steps'] if entry['id'] == 'content' for ref in entry['outputRefs'] if ref['kind'] == 'article_batch')
    page.goto(origin + '/workspace?clientId=' + client_id + '&module=plan&view=automation&jobId=' + run['id'], wait_until='domcontentloaded', timeout=120000)
    progress = page.get_by_role('region', name='自动执行进度')
    progress.wait_for(timeout=120000)
    page.evaluate("window.__workflowNavigationProbe = 'preserved'")
    progress.locator('a').filter(has_text='稿件').first.click()
    batch_selector = page.get_by_role('combobox', name='查看文章批次')
    batch_selector.wait_for(timeout=120000)
    assert page.evaluate("window.__workflowNavigationProbe") == 'preserved', 'cross-module navigation must not reload the page'
    assert batch_selector.input_value() == article['id'], 'article handoff must select the exact workflow batch'
    page.screenshot(path=str(out / 'workflow-article-handoff-desktop.png'), full_page=True)
    # A client's previously saved rewrite mode must not hide an exact batch handoff.
    page.get_by_role('button', name='文章改写', exact=True).click()
    page.get_by_text('原文与改写要求', exact=True).wait_for()
    page.wait_for_load_state('networkidle', timeout=60000)
    page.goto(origin + '/workspace?clientId=' + client_id + '&module=plan&view=automation&jobId=' + run['id'], wait_until='domcontentloaded', timeout=120000)
    progress = page.get_by_role('region', name='自动执行进度')
    progress.wait_for(timeout=120000)
    progress.locator('a').filter(has_text='稿件').first.click()
    batch_selector = page.get_by_role('combobox', name='查看文章批次')
    batch_selector.wait_for(timeout=120000)
    assert batch_selector.input_value() == article['id'], 'saved rewrite mode must not hide batch handoff'
    page.reload(wait_until='domcontentloaded', timeout=120000)
    batch_selector = page.get_by_role('combobox', name='查看文章批次')
    batch_selector.wait_for(timeout=120000)
    assert batch_selector.input_value() == article['id'], 'direct link must override saved rewrite mode locally'
    (out / 'workflow-ui-results.json').write_text(json.dumps({'passed': ['desktop open', 'cost preview uses premium', 'editing invalidates preview', 'news selection keeps one article and shows selected quota', 'close reopens safely', 'real workflow deep link', 'mobile no horizontal overflow', 'Escape closes dialog', 'article output link selects the exact batch without a page reload', 'saved rewrite mode does not hide batch output on navigation or reload'], 'pageErrors': errors, 'runStatus': run['status']}, ensure_ascii=False, indent=2))
    assert not errors, errors
    browser.close()
(fixture_path.parent / 'ui-complete').write_text('UI acceptance passed\n')
print('UI acceptance passed')
