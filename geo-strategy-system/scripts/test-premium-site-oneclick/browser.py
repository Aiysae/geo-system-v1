"""Exercise the real one-click flow in the loopback-only local environment."""
import json,sys,time,re
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
root=Path(__file__).resolve().parents[2]/'tmp/site-oneclick-20261109/live'
data=json.loads((root/'private/browser.json').read_text())
origin=data['origin']; out=root/'evidence'; out.mkdir(exist_ok=True)
mode=sys.argv[1] if len(sys.argv)>1 else 'inspect'
client=data['brand']['id']; route='/api/account/premium/'+client+'/site/builder'
with sync_playwright() as p:
 browser=p.chromium.launch(headless=True)
 context=browser.new_context(viewport={'width':1440,'height':1000},storage_state=str(root/'private/storage-state.json'))
 page=context.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
 def api(path):
  r=context.request.get(origin+path);assert r.ok,(r.status,r.text()[:300]);return r.json()
 page.goto(origin+'/account/premium/'+client+'/site?tab=editor',wait_until='networkidle',timeout=90000)
 def inspect(name):
  (out/(name+'.html')).write_text(page.content())
  controls=page.locator('button,input,textarea,summary,h1,h2,h3').evaluate_all("ns=>ns.map(e=>({tag:e.tagName,text:e.innerText,label:e.getAttribute('aria-label'),placeholder:e.getAttribute('placeholder'),type:e.type,disabled:e.disabled,visible:!!e.getClientRects().length}))")
  (out/(name+'-controls.json')).write_text(json.dumps(controls,ensure_ascii=False,indent=2))
  page.screenshot(path=str(out/(name+'.png')),full_page=True,animations='disabled')
 inspect('01-setup')
 if mode=='generate':
  assert json.loads((root/'private/runtime.json').read_text()).get('realModelEnabled') is True, 'Real-model run is waiting for explicit service confirmation; offline inspection only'
  assert api('/api/credits')['credits']==0
  before=api(route)
  if not before['draft']:
   assert before['credits']['available']==60000
   # Select actual optional modules through the customer UI.
   for text in ['城市服务页','智能客服','资讯中心','行业专题']:
    check=page.get_by_role('checkbox',name=re.compile(text))
    assert check.count(),text
    check.first.check()
   page.get_by_role('checkbox',name='新闻管理后台',exact=True).check()
   button=page.get_by_role('button',name=re.compile('一键生成'))
   expect(button).to_be_enabled(timeout=30000)
   button.click()
   deadline=time.time()+150
   while time.time()<deadline:
    v=api(route)
    if v['jobs'] and v['jobs'][0]['status']=='failed':raise AssertionError(v['jobs'][0])
    if v['draft'] and not any(j['status']=='generating' for j in v['jobs']):break
    page.wait_for_timeout(750)
   else:raise AssertionError('Generation did not finish')
   assert v['credits']['available']==59980,v['credits']
  else:v=before
  page.wait_for_timeout(1200)
  inspect('02-generated')
  (out/'generated.json').write_text(json.dumps(v,ensure_ascii=False,indent=2))
  print(json.dumps({'status':'generated','credits':v['credits'],'pages':len(v['draft']['layout'].get('pages',[])),'features':v['draft']['layout'].get('features'),'errors':errors},ensure_ascii=False))
 else:print(json.dumps({'status':'inspected','errors':errors},ensure_ascii=False))
 browser.close()
