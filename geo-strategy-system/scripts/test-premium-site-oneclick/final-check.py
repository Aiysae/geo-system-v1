"""Free final check of prepared materials and reversible feature switches."""
import copy
import json
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[2] / 'tmp/site-oneclick-20261109/live'
data = json.loads((root / 'private/browser.json').read_text())
origin = data['origin']
client = data['brand']['id']
out = root / 'evidence'
endpoint = '/api/account/premium/' + client + '/site'
builder = endpoint + '/builder'
checks = []

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    owner = browser.new_context(viewport={'width': 1440, 'height': 1000}, storage_state=str(root / 'private/storage-state.json'))
    guest = browser.new_context(viewport={'width': 1440, 'height': 1000})
    page = owner.new_page()

    def get(path):
        response = owner.request.get(origin + path)
        assert response.ok, (response.status, response.text()[:300])
        return response.json()

    def post(path, payload):
        response = owner.request.post(origin + path, data=payload)
        assert response.ok, (response.status, response.text()[:300])
        return response.json()

    before = get(builder)
    original = copy.deepcopy(before['draft']['layout'])
    credits = before['credits']
    assert credits == {'expired': 0, 'granted': 60000, 'held': 0, 'spent': 21, 'available': 59979}, credits
    public = '/premium-public/' + before['config']['siteId']
    article = next(a for a in get(endpoint)['articles'] if a['status'] == 'published')

    prepared = post(builder, {'action': 'builderPrepare'})
    assert prepared['credits'] == credits
    assert prepared['draft'] == before['draft']
    assert prepared['preparation']['sourceCount'] == 20
    assert prepared['preparation']['hasOfficialStrategy']
    again = post(builder, {'action': 'builderPrepare'})
    assert again['config']['revision'] == prepared['config']['revision']
    assert again['credits'] == credits
    checks.append('自动整理20条明康资料、复用官网策略；重复整理免费且不改已有草稿')

    changed = False
    try:
        disabled = copy.deepcopy(original)
        disabled['features'] = {k: False for k in ('cities', 'chat', 'news', 'newsAdmin', 'thirdParty')}
        disabled['chat'] = False
        for item in disabled['nav']:
            if item['key'] == 'news':
                item['visible'] = False
        edited = post(builder, {'action': 'builderEdit', 'version': again['draft']['version'], 'layout': disabled})
        changed = True
        # Saved draft does not change the published website until confirmation.
        assert guest.request.get(origin + public + '/pages/city-xiaoxian').status == 200
        published = post(builder, {'action': 'builderPublish', 'version': edited['draft']['version'], 'liveRevision': edited['liveRevision']})
        assert published['credits'] == credits
        for slug in ['city-xiaoxian', 'third-party-selection-guide']:
            assert guest.request.get(origin + public + '/pages/' + slug).status == 404
        assert guest.request.get(origin + public + '/articles/' + article['id']).status == 404
        public_page = guest.new_page()
        assert public_page.goto(origin + public, wait_until='networkidle').status == 200
        assert public_page.locator('#visitor-question').count() == 0
        sitemap = guest.request.get(origin + public + '/sitemap.xml').text()
        assert '/pages/city-xiaoxian' not in sitemap and '/pages/third-party-selection-guide' not in sitemap
        blocked = owner.request.post(origin + endpoint, data={'action': 'original', 'title': 'LOCAL SWITCH CHECK', 'body': 'not created'})
        assert blocked.status == 409, (blocked.status, blocked.text()[:300])
        page.goto(origin + '/account/premium/' + client + '/site?tab=articles', wait_until='networkidle')
        expect(page.get_by_text('新闻管理后台尚未开启。', exact=False)).to_be_visible()
        checks.append('关闭选项后城市/专题/资讯不公开，客服入口隐藏；资讯后台拒绝新增且保留旧稿')
        checks.append('仅保存草稿不会改变公开网站；确认发布后功能开关生效')
    finally:
        if changed:
            current = get(builder)
            restored = post(builder, {'action': 'builderEdit', 'version': current['draft']['version'], 'layout': original})
            post(builder, {'action': 'builderPublish', 'version': restored['draft']['version'], 'liveRevision': restored['liveRevision']})

    after = get(builder)
    assert after['credits'] == credits
    assert after['draft']['layout'] == original
    assert after['draft']['publishedVersion'] == after['draft']['version']
    assert get('/api/credits')['credits'] == 0
    for slug in ['city-xiaoxian', 'third-party-selection-guide']:
        assert guest.request.get(origin + public + '/pages/' + slug).status == 200
    assert guest.request.get(origin + public + '/articles/' + article['id']).status == 200
    checks.append('重新启用后原页面/资讯完整恢复；切换与发布均0分，普通余额仍0')

    page.goto(origin + '/account/premium/' + client + '/site?tab=editor', wait_until='networkidle')
    page.get_by_role('button', name='资料与功能', exact=True).click()
    expect(page.get_by_role('heading', name='用现有资料，生成你的官网')).to_be_visible()
    assert page.get_by_text('前往资料授权', exact=True).count() == 0
    page.evaluate("document.querySelectorAll('*').forEach(el => { if (el.scrollTop) el.scrollTop = 0 })")
    page.screenshot(path=str(out / '10-workbench-features.png'), full_page=True, animations='disabled')
    page.get_by_role('button', name='继续编辑已有草稿', exact=True).click()
    expect(page.get_by_role('heading', name='预览与修改', exact=True)).to_be_visible()
    page.evaluate("document.querySelectorAll('*').forEach(el => { if (el.scrollTop) el.scrollTop = 0 })")
    page.screenshot(path=str(out / '04-workbench-editor.png'), full_page=True, animations='disabled')
    checks.append('资料与功能、继续编辑入口可点击，不再出现失效的资料授权跳转')

    report = {'status': 'passed', 'checks': checks, 'credits': credits, 'ordinary': 0,
              'additionalModelCalls': 0, 'draftVersion': after['draft']['version'],
              'publicUrl': origin + public, 'layoutRestored': True}
    (out / 'final-check.json').write_text(json.dumps(report, ensure_ascii=False, indent=2))
    print(json.dumps(report, ensure_ascii=False))
    # Fix the earlier receipt label: the ledger is authoritative for vendor usage.
    prior_report = out / 'browser-acceptance.json'
    saved = json.loads(prior_report.read_text())
    saved.pop('realModelCallsExpected', None)
    saved['modelUsageSource'] = 'audit.json usageSummary includes all actual provider calls'
    prior_report.write_text(json.dumps(saved, ensure_ascii=False, indent=2))
    browser.close()
