"""Operate actual Next pages. Only the HTTP model-provider edge is substituted."""
import json
import os
import re
import sys
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

fixture = json.load(sys.stdin)
origin = fixture['origin']
assert urlsplit(origin).hostname == '127.0.0.1'
evidence = Path(fixture['evidenceDir'])
scope = fixture['scope']
channel = fixture['channelName']
title = '探针收货装箱记录核对指南'
press_url = 'https://news.fixture.invalid/acceptance/probe-check'


def session(browser, cookie):
    context = browser.new_context(base_url=origin, viewport={'width': 1280, 'height': 900}, service_workers='block')
    context.set_default_timeout(45_000)
    context.set_default_navigation_timeout(100_000)
    context.add_cookies([dict(name=part.split('=', 1)[0], value=part.split('=', 1)[1], url=origin) for part in cookie.split('; ')])
    # Do not send browser requests to public destinations, including evidence links.
    context.route('**/*', lambda route: route.continue_() if route.request.url.startswith(origin + '/') else route.abort())
    return context


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=os.environ.get('PLAYWRIGHT_CHROMIUM_EXECUTABLE') or None)
    customer_session = session(browser, fixture['cookie'])
    ops_session = session(browser, fixture['adminCookie'])
    customer = customer_session.new_page()
    admin = ops_session.new_page()
    api_path = '/api/admin/premium/media'
    customer_media = '/api/account/premium/' + scope + '/media'

    def inbox():
        res = ops_session.request.get(api_path + '?inbox=1')
        assert res.ok, res.text()
        return res.json()

    def news():
        res = customer_session.request.get('/api/account/premium/' + scope)
        assert res.ok, res.text()
        return res.json()['subscription']['balances']['news']

    try:
        # The operator dashboard is open before the customer submits the order.
        admin.goto('/admin', wait_until='networkidle')
        expect(admin.get_by_role('button', name='打开信息中心')).to_be_visible()
        assert inbox()['pendingCount'] == 0
        customer.goto('/account/premium?brand=' + scope, wait_until='networkidle')
        customer_ledger = customer.locator('section').filter(has=customer.get_by_role('heading', name='最近算力记录'))
        expect(customer_ledger.get_by_role('listitem').filter(has_text='已扣 2 分')).to_contain_text('企业资料批量提炼')
        expect(customer_ledger.get_by_role('listitem').filter(has_text='已扣 5 分')).to_contain_text('专家问答')
        customer_ledger.screenshot(path=str(evidence / '01-customer-billing.png'))
        customer.goto('/account/premium/' + scope + '/media', wait_until='networkidle')
        order_form = customer.locator('#media-order')
        order_form.get_by_role('checkbox', name=re.compile(channel)).check()
        order_form.get_by_role('button', name='核对稿件与下单', exact=True).click()
        order_form.get_by_label('稿件来源', exact=True).select_option('manual')
        order_form.get_by_label('稿件标题').fill(title)
        order_form.get_by_label('定稿正文').fill(fixture['article'])
        submit = order_form.get_by_role('button', name='提交媒体订单')
        expect(submit).to_be_disabled()
        order_form.get_by_role('checkbox', name=re.compile('确认提交此版本')).check()
        order_form.screenshot(path=str(evidence / '02-customer-order.png'))
        with customer.expect_response(lambda res: res.url.endswith(customer_media) and res.request.method == 'POST') as placed:
            submit.click()
        assert placed.value.ok, placed.value.text()
        result = placed.value.json()
        assert result['created'] is True
        order = result['orderId']
        # Simulate retrying from a separate tab, preserving the exact payload sent by the actual form.
        same_order = customer_session.request.post(customer_media, data=placed.value.request.post_data_json, headers={'origin': origin})
        assert same_order.ok and same_order.json() == {'orderId': order, 'created': False}, same_order.text()
        expect(customer.locator('#media')).to_contain_text('等待运营接单')
        held = news()
        assert (held['available'], held['held'], held['spent']) == (199, 1, 0)
        # Wait for the existing dashboard's polling to update the visible bell,
        # then open its panel exactly as an operator would when the badge appears.
        bell = admin.get_by_role('button', name='信息中心有 1 条待处理提醒')
        expect(bell).to_be_visible(timeout=60_000)
        bell.click()
        dialog = admin.get_by_role('dialog', name='信息中心')
        notification = dialog.get_by_role('link', name=re.compile('媒体订单.*1 笔待接单'))
        expect(notification).to_contain_text(title)
        pending = inbox()
        assert pending['pendingCount'] == 1 and pending['latest']['id'] == order
        assert inbox() == pending
        dialog.screenshot(path=str(evidence / '03-operator-notification.png'))
        notification.click()
        accept = admin.get_by_role('button', name='确认接单')
        with admin.expect_response(lambda res: res.url.endswith(api_path) and res.request.method == 'POST') as accepted:
            accept.click()
        assert accepted.value.ok and accepted.value.json()['changed'] is True, accepted.value.text()
        assert inbox() == {'pendingCount': 0, 'latest': None}
        replay = ops_session.request.post(api_path, data={'action': 'accept', 'orderId': order}, headers={'origin': origin})
        assert replay.ok and replay.json()['changed'] is False
        customer.reload(wait_until='networkidle')
        expect(customer.locator('#media')).to_contain_text('运营已接单')
        item = admin.get_by_role('group', name=re.compile(channel))
        select = item.get_by_label('回执状态')
        select.select_option('submitted')
        item.get_by_label('原渠道单号').fill('FIXTURE-INTERNAL-SUPPLIER-421')
        save = admin.get_by_role('button', name='保存回执')
        def save_receipt():
            confirmation = admin.get_by_role('checkbox', name=re.compile('我已逐项核对'))
            if confirmation.is_visible():
                confirmation.check()
            with admin.expect_response(lambda res: res.url.endswith(api_path) and res.request.method == 'POST') as saved:
                save.click()
            assert saved.value.ok, saved.value.text()
            rows = saved.value.json()['results']
            assert len(rows) == 1 and rows[0]['ok'] and rows[0]['changed'], rows
            return saved.value.request.post_data_json
        save_receipt()
        # Wait for the server-rendered item to reflect the submission before entering a second receipt.
        admin.reload(wait_until='networkidle')
        expect(item).to_contain_text('已提交')
        select.select_option('published')
        item.get_by_label('文章链接').fill(press_url)
        receipt = save_receipt()
        repeated = ops_session.request.post(api_path, data=receipt, headers={'origin': origin})
        assert repeated.ok and repeated.json()['results'][0]['changed'] is False, repeated.text()
        admin.reload(wait_until='networkidle')
        admin.locator('main').screenshot(path=str(evidence / '04-operator-receipt.png'))
        customer.reload(wait_until='networkidle')
        detail = customer.locator('#media')
        expect(detail.get_by_role('link', name='查看见刊原文')).to_have_attribute('href', press_url)
        expect(detail).to_contain_text('已见刊 · 已用 1 次')
        assert 'FIXTURE-INTERNAL-SUPPLIER' not in customer.content()
        detail.screenshot(path=str(evidence / '05-customer-receipt.png'))
        detail.get_by_role('link', name=re.compile('返回订单列表')).click()
        expect(customer.locator('#media')).to_contain_text(re.compile(r'已见刊\s*1'))
        spent = news()
        assert (spent['available'], spent['held'], spent['spent']) == (199, 0, 1)
        (evidence / 'media.json').write_text(json.dumps({'orderId': order, 'title': title, 'inboxCountBeforeAcceptance': 1,
            'inboxCountAfterAcceptance': 0, 'channel': channel, 'url': press_url, 'reserved': held, 'settled': spent}, indent=2, ensure_ascii=False))
        print('PASS two browser sessions: confirmed exact first draft → live admin notification → accept → submit → register verified URL → customer receipt', flush=True)
    except Exception:
        # Preserve the actual visible controls on failure. All browser sessions are synthetic.
        for name, page in [('operator', admin), ('customer', customer)]:
            try:
                (evidence / ('failure-' + name + '.txt')).write_text(page.locator('body').inner_text(timeout=3000))
                page.screenshot(path=str(evidence / ('failure-' + name + '.png')), timeout=5000)
            except Exception:
                pass
        raise
    finally:
        browser.close()
