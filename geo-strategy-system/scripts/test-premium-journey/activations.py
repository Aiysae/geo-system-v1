"""Exercises the real activation form with disposable local accounts only."""
import json
import os
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

data = json.loads(Path(sys.argv[1]).read_text())
assert data['origin'].startswith('http://127.0.0.1:')
evidence = Path(data['evidence'])
expect.set_options(timeout=60000)
with sync_playwright() as p:
    options = {'headless': True}
    if os.environ.get('PLAYWRIGHT_CHROMIUM_EXECUTABLE'):
        options['executable_path'] = os.environ['PLAYWRIGHT_CHROMIUM_EXECUTABLE']
    browser = p.chromium.launch(**options)
    context = browser.new_context(viewport={'width': 1280, 'height': 900})
    name, value = data['cookie'].split('=', 1)
    context.add_cookies([{'name': name, 'value': value, 'url': data['origin']}])
    page = context.new_page()
    page.goto(data['origin']+'/admin/users/'+data['adminId']+'/premium')
    page.wait_for_load_state('networkidle')
    expect(page.get_by_role('heading', name='开通品牌高级版')).to_be_visible()
    def choose(text):
        value = page.locator('option').filter(has_text=text).get_attribute('value')
        page.get_by_label('选择客户', exact=True).select_option(value)
    choose('页面验收客户')
    expect(page.get_by_label('合同编号', exact=True)).to_be_visible()
    page.get_by_label('开通方式', exact=True).select_option('internal')
    expect(page.get_by_label('合同编号', exact=True)).to_have_count(0)
    expect(page.get_by_label('到账流水号', exact=True)).to_have_count(0)
    page.get_by_label('内部开通用途', exact=True).fill('本地页面操作验收，不涉及真实客户')
    page.screenshot(path=str(evidence/'internal-form.png'),full_page=True)
    page.get_by_role('checkbox', name='确认内部开通', exact=False).check()
    page.get_by_role('button',name='确认开通并发放额度',exact=True).click()
    expect(page.get_by_role('status')).to_contain_text('已内部开通高级版')
    expect(page.get_by_label('品牌开通记录')).to_contain_text('内部开通 · 收款 ¥0')
    expect(page.get_by_label('品牌开通记录')).to_contain_text('60,000 积分')
    page.screenshot(path=str(evidence/'internal-opened.png'),full_page=True)
    page.reload()
    page.wait_for_load_state('networkidle')
    choose('页面验收客户')
    expect(page.get_by_label('品牌开通记录')).to_contain_text('内部开通 · 收款 ¥0')
    expect(page.get_by_role('button',name='确认开通并发放额度',exact=True)).to_have_count(0)
    choose('成员付费共享客户')
    expect(page.get_by_label('品牌开通记录')).to_contain_text('付费合同开通 · 收款 ¥9,300')
    page.screenshot(path=str(evidence/'shared-paid-opened.png'),full_page=True)
    page.get_by_role('link',name='进入媒体投放',exact=True).click()
    expect(page.get_by_role('heading',name='媒体投放与回执',exact=True)).to_be_visible()
    expect(page.get_by_text('该品牌尚未开通高级版',exact=True)).to_have_count(0)
    assert 'teamId='+data['teamId'] in page.url
    page.screenshot(path=str(evidence/'shared-media.png'),full_page=True)
    page.goto(data['origin']+'/admin/users/'+data['adminId']+'/premium')
    page.wait_for_load_state('networkidle')
    page.set_viewport_size({'width':390,'height':844})
    page.screenshot(path=str(evidence/'activation-mobile.png'),full_page=True)
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    browser.close()
print('PASS 实际页面：内部/付费表单、真实提交、刷新后记录、共享媒体、手机宽度')
