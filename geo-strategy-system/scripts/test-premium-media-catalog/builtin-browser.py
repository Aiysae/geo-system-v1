"""Real catalog UI in a disposable local fixture; never sends orders externally."""
import json, os, sys
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

d = json.loads(Path(sys.argv[1]).read_text())
origin, evidence = d['origin'], Path(d['evidence'])
assert urlparse(origin).hostname == '127.0.0.1'
expect.set_options(timeout=60000)
with sync_playwright() as p:
    launch = {'headless': True}
    executable = os.environ.get('PLAYWRIGHT_CHROMIUM_EXECUTABLE')
    if not executable:
        candidates = sorted((Path.home() / 'Library/Caches/ms-playwright').glob('chromium_headless_shell-*/**/chrome-headless-shell'), reverse=True)
        if candidates: executable = str(candidates[0])
    if executable: launch['executable_path'] = executable
    browser = p.chromium.launch(**launch)
    context = browser.new_context(viewport={'width': 1440, 'height': 1000})
    context.add_cookies([{'name':'geo_session','value':d['cookies']['owner'].split('=',1)[1],'url':origin}])
    context.route('**/*', lambda r: r.continue_() if r.request.url.startswith((origin, 'data:', 'blob:')) else r.abort())
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(origin + '/account/premium/' + d['brands'][0]['id'] + '/media', wait_until='networkidle', timeout=120000)
    table = page.get_by_role('table', name='可选媒体目录', exact=True)
    expect(table.locator('tbody tr')).to_have_count(20)
    expect(page.get_by_label('目标栏目', exact=True)).to_contain_text('342')
    icons = table.locator('img').evaluate_all('els => els.map(e => ({src:e.getAttribute("src"),loaded:e.complete && e.naturalWidth>0}))')
    assert len(icons) == 20 and all(i['loaded'] and urlparse(i['src']).path.startswith('/media/channels/') for i in icons), icons
    page.screenshot(path=str(evidence/'real-catalog-desktop.png'), full_page=True, animations='disabled')
    # Every downloaded icon must be available from this application without the source host.
    for url in set(c['iconPath'] for c in d['channels']):
        response = context.request.get(origin + url)
        assert response.ok and response.headers['content-type'].startswith('image/'), url
    search = page.get_by_role('searchbox', name='筛选栏目', exact=True)
    search.fill('北京列举网')
    expect(table.locator('tbody tr')).to_have_count(1)
    row = table.locator('tbody tr').first
    row.get_by_role('button', name='选择', exact=False).click()
    expect(page.get_by_label('已选媒体', exact=True).get_by_role('button')).to_have_count(1)
    row.get_by_text('查看要求', exact=True).click()
    expect(row.get_by_role('link', name='查看案例', exact=True)).to_be_visible()
    search.fill('')
    page.get_by_role('button', name='下一页媒体', exact=True).click()
    expect(table.locator('tbody tr')).to_have_count(20)
    expect(page.get_by_label('已选媒体', exact=True).get_by_role('button')).to_have_count(1)
    page.set_viewport_size({'width':390,'height':844})
    page.screenshot(path=str(evidence/'real-catalog-mobile.png'), full_page=True, animations='disabled')
    geometry = page.evaluate('({viewport:innerWidth,width:document.documentElement.scrollWidth})')
    assert geometry['width'] <= geometry['viewport'] + 1, geometry
    assert not errors, errors
    (evidence/'builtin-browser-results.json').write_text(json.dumps({'supported':342,'localIcons':len(set(c['iconPath'] for c in d['channels'])),'firstPageIcons':icons,'mobile':geometry,'pageErrors':errors,'selectedAcrossPages':True},ensure_ascii=False,indent=2))
    browser.close()
print('PASS 342真实媒体桌面/手机目录、图标离线加载、选用、案例、分页保留选择')
