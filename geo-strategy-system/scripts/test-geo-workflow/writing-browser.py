"""Browser acceptance against the runner's disposable, offline fixture only."""
import json
import re
import sys
from pathlib import Path
from openpyxl import Workbook
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[2]
out = root / 'tmp/article-input-lock-20261110'
out.mkdir(parents=True, exist_ok=True)
session_path = Path(sys.argv[1])
fixture = json.loads(session_path.read_text())
origin, client_id = fixture['origin'], fixture['clientId']
assert origin.startswith('http://127.0.0.1:'), 'Use only the disposable loopback fixture'
question = 'UI验收：探针交付时如何核验记录？'
advantages = ['UI验收优势：逐台提供校准日期', 'UI验收优势：按批次保存交接记录']
book = Workbook()
sheet = book.active
sheet.title = '疑问句与优势'
sheet.append(['疑问句', '优势'])
for advantage in advantages:
    sheet.append([question, advantage])
file_path = out / 'two-column-writing.xlsx'
book.save(file_path)
passed, errors = [], []

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    try:
        context = browser.new_context(viewport={'width': 1440, 'height': 1000}, device_scale_factor=1)
        response = context.request.post(origin + '/api/auth/sign-in', headers={'Origin': origin}, data={'email': 'owner@workflow.fixture.invalid', 'password': 'WorkflowFixture42'})
        assert response.ok, response.text()
        wallet_url = origin + '/api/account/premium/' + client_id
        before = context.request.get(wallet_url).json()['subscription']['balances']
        existing = context.request.get(origin + '/api/article-generation/question-materials?clientId=' + client_id).json()['materials']
        ui_ids = [item['id'] for item in existing if item['question'] == question and item.get('matchedAdvantage') in advantages]
        if ui_ids:
            removed = context.request.delete(origin + '/api/article-generation/question-materials', headers={'Origin': origin}, data={'clientId': client_id, 'ids': ui_ids})
            assert removed.ok, removed.text()
        page = context.new_page()
        page.on('pageerror', lambda error: errors.append(str(error)))

        def close_notifications():
            close_all = page.get_by_role('button', name='关闭全部消息提醒')
            if close_all.count():
                close_all.first.click()

        def preview(dialog):
            with page.expect_response(lambda response: response.url.endswith('/api/geo-workflows') and response.request.method == 'POST', timeout=120000) as result:
                dialog.get_by_role('button', name='检查流程与费用').click()
            response = result.value
            assert response.ok, response.text()
            value = response.json()['preview']
            expect(dialog.get_by_role('region', name='执行前确认')).to_be_visible()
            return value

        page.goto(origin + '/workspace?clientId=' + client_id + '&module=plan', wait_until='domcontentloaded', timeout=120000)
        page.get_by_role('button', name='自动执行', exact=False).wait_for(timeout=120000)
        page.wait_for_load_state('networkidle', timeout=60000)
        close_notifications()
        page.get_by_role('button', name='自动执行', exact=False).click()
        dialog = page.get_by_role('dialog', name='GEO 自动执行')
        dialog.wait_for()
        page.wait_for_load_state('networkidle', timeout=60000)
        (out / 'writing-dialog-dom.txt').write_text(dialog.inner_text())
        dialog.get_by_label('本次最多使用多少积分').fill('200')
        dialog.get_by_label('文章主题数').fill('2')
        dialog.get_by_role('region', name='本轮写作选题', exact=True).get_by_role('combobox').select_option('materials')
        dialog.locator('summary').filter(has_text='导入或管理选题').click()
        dialog.locator('input[type=file]').set_input_files(str(file_path))
        dialog.get_by_role('button', name='一键导入 2 组').wait_for(timeout=60000)
        dialog.get_by_role('button', name='一键导入 2 组').click()
        expect(dialog.get_by_text('已导入 2 组疑问句与优势', exact=True)).to_be_visible(timeout=60000)
        group = dialog.get_by_role('group', name=re.compile('选择问题与优势'))
        for advantage in advantages:
            group.get_by_role('checkbox', name=re.compile(re.escape(advantage))).check()
        dialog.locator('summary').filter(has_text='导入或管理选题').click()
        dialog.locator('summary').filter(has_text='更多设置').click()
        detection = ['UI检测范围：探针有哪些品牌？', 'UI检测范围：校准记录怎么查？']
        dialog.get_by_label('指定检测问题（选填，每行一个）').fill('\n'.join(detection))
        value = preview(dialog)
        assert value['canStart'], value['warnings']
        assert value['input']['questions'] == detection
        assert len(value['input']['writing']['materialIds']) == 2
        assert [task['matchedAdvantage'] for task in value['writingTasks']] == advantages
        assert next(step for step in value['steps'] if step['id'] == 'strategy')['estimatedCredits'] == 0
        expect(dialog.get_by_role('region', name='执行前确认')).to_contain_text('高级版积分')
        dialog.locator('summary').filter(has_text='更多设置').click()
        dialog.locator('summary').filter(has_text='本轮选题与对应优势').click()
        dialog.get_by_role('region', name='执行前确认').scroll_into_view_if_needed()
        page.screenshot(path=str(out / 'writing-import-preview-desktop.png'), full_page=True)
        passed.append('Two-column XLSX imports inside automation; two same-text questions retain distinct advantages; strategy skipped at zero credits; detection separate')

        dialog.get_by_role('region', name='本轮写作选题', exact=True).get_by_role('combobox').select_option('custom')
        assert dialog.get_by_role('region', name='执行前确认').count() == 0
        topic = '本轮指定关键词：探针批次追溯'
        dialog.get_by_label('写作关键词或疑问句（每行一个）').fill(topic)
        dialog.get_by_label('文章主题数').fill('1')
        value = preview(dialog)
        assert value['input']['writing']['topics'] == [topic]
        assert [task['question'] for task in value['writingTasks']] == [topic]
        assert value['input']['questions'] == detection
        passed.append('Changing source invalidates confirmation; a specified keyword drives writing without changing detection')
        page.set_viewport_size({'width': 390, 'height': 844})
        dialog.get_by_role('region', name='本轮写作选题', exact=True).get_by_role('combobox').scroll_into_view_if_needed()
        page.screenshot(path=str(out / 'writing-custom-mobile.png'), full_page=True)
        assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'Mobile horizontal overflow'
        assert dialog.evaluate('(element) => element.scrollWidth <= element.clientWidth'), 'Dialog horizontal overflow'
        passed.append('Mobile writing controls fit the viewport')
        dialog.get_by_role('button', name='关闭自动执行').click()
        page.set_viewport_size({'width': 1440, 'height': 1000})

        page.goto(origin + '/workspace?clientId=' + client_id + '&module=article', wait_until='domcontentloaded', timeout=120000)
        page.get_by_role('button', name='单篇生成', exact=True).wait_for(timeout=120000)
        page.wait_for_load_state('networkidle', timeout=60000)
        close_notifications()
        page.get_by_role('button', name='单篇生成', exact=True).click()
        page.locator('summary').filter(has_text='企业资料与写作设置').click()
        picker = page.get_by_role('combobox', name='选择已有问题')
        picker.wait_for(timeout=60000)
        options = picker.locator('option').all_text_contents()
        assert all(any(advantage in option for option in options) for advantage in advantages), 'Same-question entries must display their different advantages'
        option = picker.locator('option').filter(has_text=advantages[1]).first
        picker.select_option(option.get_attribute('value'))
        topic_input = page.get_by_role('textbox', name='文章主题 / 用户问题', exact=True)
        keyword_input = page.get_by_role('textbox', name='关键词 / 相关问题', exact=True)
        advantage_input = page.get_by_role('textbox', name='核心优势 / 可验证事实', exact=True)
        expect(topic_input).to_have_value(question)
        expect(advantage_input).to_have_value(advantages[1])
        expect(keyword_input).to_have_value('')
        keyword_input.fill('UI上篇临时关键词')
        topic_input.fill('UI新问题：怎样检查不同批次的校准范围？')
        expect(advantage_input).to_have_value('')
        expect(keyword_input).to_have_value('')
        option = picker.locator('option').filter(has_text=advantages[0]).first
        picker.select_option(option.get_attribute('value'))
        expect(advantage_input).to_have_value(advantages[0])
        topic_input.scroll_into_view_if_needed()
        page.screenshot(path=str(out / 'single-article-pair-desktop.png'), full_page=True)
        passed.append('Original single-article entry preserved; exact paired advantage selected; missing keyword cleared; topic change clears old keyword and advantage')

        run_response = context.request.get(origin + '/api/geo-workflows/' + fixture['runId'])
        run = run_response.json()['run']
        article = next(ref for step in run['steps'] if step['id'] == 'content' for ref in step['outputRefs'] if ref['kind'] == 'article_batch')
        page.goto(origin + '/workspace?clientId=' + client_id + '&module=plan&view=automation&jobId=' + run['id'], wait_until='domcontentloaded', timeout=120000)
        progress = page.get_by_role('region', name='自动执行进度')
        progress.wait_for(timeout=120000)
        page.wait_for_load_state('networkidle', timeout=60000)
        page.evaluate("window.__writingNavigationProbe = 'preserved'")
        progress.locator('a').filter(has_text='稿件').first.click()
        batches = page.get_by_role('combobox', name='查看文章批次')
        batches.wait_for(timeout=120000)
        assert batches.input_value() == article['id']
        assert page.evaluate('window.__writingNavigationProbe') == 'preserved'
        passed.append('Workflow result still opens its exact article batch without a full page reload')
        after = context.request.get(wallet_url).json()['subscription']['balances']
        assert after == before, 'Import, edit and read-only preview must not charge or hold credits'
        passed.append('All browser import, edits and previews leave premium balances unchanged')
        assert not errors, errors
        (out / 'writing-ui-results.json').write_text(json.dumps({'passed': passed, 'pageErrors': errors, 'balancesBefore': before, 'balancesAfter': after}, ensure_ascii=False, indent=2))
    finally:
        browser.close()

(session_path.parent / 'ui-complete').write_text('Writing UI acceptance passed\n')
print('PASS writing UI acceptance:', '; '.join(passed))
