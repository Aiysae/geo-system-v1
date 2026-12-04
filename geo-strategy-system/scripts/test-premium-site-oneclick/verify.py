"""Verify edit, preview and local publication of an existing real generated site."""
import json,re,time
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
root=Path(__file__).resolve().parents[2]/'tmp/site-oneclick-20261109/live'
data=json.loads((root/'private/browser.json').read_text())
origin=data['origin'];client=data['brand']['id'];out=root/'evidence'
endpoint='/api/account/premium/'+client+'/site';builder=endpoint+'/builder'
results=[]
with sync_playwright() as p:
 browser=p.chromium.launch(headless=True)
 context=browser.new_context(viewport={'width':1440,'height':1000},storage_state=str(root/'private/storage-state.json'))
 page=context.new_page();errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
 def api(path):
  r=context.request.get(origin+path);assert r.ok,(r.status,r.text()[:300]);return r.json()
 def wait_draft(predicate):
  for _ in range(100):
   v=api(builder)
   if predicate(v):return v
   page.wait_for_timeout(150)
  raise AssertionError('Saved draft did not reach expected state')
 view=api(builder);assert view['draft'] and view['credits']['spent']==20,view['credits']
 site=view['config']['siteId'];public='/premium-public/'+site
 if not view['config']['enabled']:
  assert context.request.get(origin+public).status==404
  results.append('生成草稿保持私有；未确认发布访问404')
 page.goto(origin+'/account/premium/'+client+'/site?tab=editor',wait_until='networkidle')
 expect(page.get_by_role('heading',name='预览与修改',exact=True)).to_be_visible()
 suffix='服务信息可通过企业官网进一步了解。'
 original=view['draft']['layout']['intro']
 if suffix not in original:
  page.locator('#site-content-editor').fill(original+'\n\n'+suffix)
  view=wait_draft(lambda v:suffix in v['draft']['layout']['intro'])
 assert view['credits']['spent']==20 and view['credits']['held']==0
 expect(page.locator('[data-site-preview]')).to_contain_text(suffix)
 results.append('首页编辑即时预览并自动保存，不扣分')
 pages=view['draft']['layout'].get('pages',[]);assert len(pages)>=6
 first=pages[0]
 page.get_by_label('预览页面',exact=True).select_option(first['slug'])
 expect(page.locator('[data-site-preview] h1')).to_have_text(first['title'])
 extra='如需进一步了解项目服务，可通过企业官网联系入口咨询。'
 if extra not in first['body']:
  page.get_by_label('页面正文',exact=True).fill(first['body']+'\n\n'+extra)
  view=wait_draft(lambda v:extra in v['draft']['layout']['pages'][0]['body'])
 assert view['credits']['spent']==20
 page.get_by_role('button',name='手机预览',exact=True).click()
 page.locator('[data-site-preview]').screenshot(path=str(out/'03-mobile-preview.png'),animations='disabled')
 page.get_by_role('button',name='桌面预览',exact=True).click()
 page.screenshot(path=str(out/'04-workbench-editor.png'),animations='disabled',full_page=True)
 results.append('详情页面可选择、修改、自动保存，桌面和手机预览共用网站内容')
 page.get_by_role('button',name='前往确认发布',exact=True).click()
 if not view['config']['enabled'] or view['draft']['publishedVersion']!=view['draft']['version']:
  page.get_by_role('checkbox',name='我已检查网站内容，确认对外发布',exact=True).check()
  page.get_by_role('button',name='确认发布官网',exact=True).click()
  expect(page.get_by_role('link',name='打开已发布官网')).to_be_visible(timeout=30000)
 view=api(builder);assert view['config']['enabled'] and view['draft']['publishedVersion']==view['draft']['version']
 assert view['credits']['spent']==20
 page.screenshot(path=str(out/'05-published-workbench.png'),full_page=True,animations='disabled')
 results.append('确认发布在本机开放整站，免费且发布版本与编辑后草稿一致')
 # News uses existing generated text; no second writing-model call.
 page.goto(origin+'/account/premium/'+client+'/site?tab=articles',wait_until='networkidle')
 title='工程监理服务与项目支持说明'
 wb=api(endpoint)
 article=next((a for a in wb['articles'] if a['title']==title),None)
 if not article:
  page.get_by_label('稿件来源',exact=True).select_option('original')
  page.get_by_label('文章标题',exact=True).fill(title)
  page.get_by_label('完整正文',exact=True).fill(view['draft']['layout']['products'])
  page.get_by_role('button',name='加入官网稿库待审核',exact=True).click()
  for _ in range(60):
   wb=api(endpoint);article=next((a for a in wb['articles'] if a['title']==title),None)
   if article:break
   page.wait_for_timeout(200)
 assert article
 if article['status']=='draft':
  page.get_by_text(title,exact=True).click()
  page.get_by_role('button',name=re.compile('批准当前版本')).click()
  page.wait_for_timeout(750)
  if not page.get_by_role('button',name='发布到官网 · 0 分',exact=True).is_visible():page.get_by_text(title,exact=True).click()
  expect(page.get_by_role('button',name='发布到官网 · 0 分',exact=True)).to_be_visible()
  page.get_by_role('button',name='发布到官网 · 0 分',exact=True).click()
  page.wait_for_timeout(750)
  if not page.get_by_role('link',name='查看公开文章',exact=True).is_visible():page.get_by_text(title,exact=True).click()
  expect(page.get_by_role('link',name='查看公开文章',exact=True)).to_be_visible()
 article=next(a for a in api(endpoint)['articles'] if a['title']==title)
 assert article['status']=='published' and api(builder)['credits']['spent']==20
 results.append('资讯后台原稿加入、审核、发布、详情页面打通，全部免费')
 # Public website and every actual generated page.
 publicpage=context.new_page();publicpage.on('pageerror',lambda e:errors.append(str(e)))
 response=publicpage.goto(origin+public,wait_until='networkidle');assert response.status==200
 expect(publicpage.locator('h1')).to_have_text('浙江明康工程咨询有限公司')
 expect(publicpage.locator('body')).to_contain_text(suffix)
 assert publicpage.locator('a[href="https://zjmkgczx.com/"]').count() or publicpage.locator('a[href="https://zjmkgczx.com"]').count()
 assert not publicpage.locator('img').evaluate_all('ns=>ns.some(n=>!n.complete||n.naturalWidth===0)')
 publicpage.screenshot(path=str(out/'06-complete-website.png'),full_page=True,animations='disabled')
 for item in view['draft']['layout']['pages']:
  r=publicpage.goto(origin+public+'/pages/'+item['slug'],wait_until='networkidle');assert r.status==200,item['slug']
  expect(publicpage.locator('h1')).to_have_text(item['title'])
  if item['slug']==first['slug']:publicpage.screenshot(path=str(out/'07-service-page.png'),full_page=True,animations='disabled')
 assert context.request.get(origin+public+'/pages/nonexistent-acceptance-page').status==404
 assert context.request.get(origin+public+'/articles/'+article['id']).status==200
 sitemap=context.request.get(origin+public+'/sitemap.xml');assert sitemap.ok
 assert all('/pages/'+item['slug'] in sitemap.text() for item in view['draft']['layout']['pages'])
 assert context.request.get(origin+public+'/robots.txt').ok
 results.append('首页、全部详情、资讯、sitemap、robots正常；未知页面404；官网网址正确')
 publicpage.set_viewport_size({'width':390,'height':844})
 publicpage.goto(origin+public,wait_until='networkidle')
 assert publicpage.evaluate('document.documentElement.scrollWidth<=window.innerWidth'), 'Mobile horizontal overflow'
 publicpage.screenshot(path=str(out/'08-mobile-website.png'),full_page=True,animations='disabled')
 results.append('390px手机整站无横向溢出')
 # One cheap real Qwen question, retained receipt prevents paying again on rerun.
 if not (out/'chat.json').exists():
  publicpage.locator('#visitor-question').fill('请介绍你们的工程监理服务。')
  with publicpage.expect_response(lambda r:r.request.method=='POST' and r.url==origin+'/api/premium-public/sites/'+site,timeout=60000) as reply:
   publicpage.get_by_role('button',name='提交问题',exact=True).click()
  answer=reply.value.json();assert reply.value.ok,answer
  (out/'chat.json').write_text(json.dumps(answer,ensure_ascii=False,indent=2))
 else:answer=json.loads((out/'chat.json').read_text())
 assert answer['status']=='answered',answer
 assert not view['config']['approvedSources']
 assert all(s['title'] in {'企业介绍','产品与服务','项目案例','关于企业',*[i['title'] for i in view['draft']['layout']['pages']]} for s in answer['sources'])
 credits=api(builder)['credits'];assert credits['spent']==21 and credits['held']==0,credits
 results.append('真实千问客服答复仅引用已发布网页，扣1分')
 # Leave an explicitly synthetic lead in the local DB only.
 if not (out/'lead.json').exists():
  publicpage.locator('details#sales > summary').click()
  publicpage.get_by_label('联系方式',exact=True).fill('local-acceptance@example.invalid')
  publicpage.get_by_label('想咨询的产品或服务',exact=True).fill('本地验收：核对官网咨询与工作台线索衔接，并非真实客户。')
  publicpage.get_by_role('checkbox',name=re.compile('同意本企业')).check()
  publicpage.get_by_role('button',name='提交联系信息',exact=True).click()
  expect(publicpage.get_by_role('status')).to_contain_text('已收到')
  (out/'lead.json').write_text(json.dumps({'localOnly':True,'contact':'local-acceptance@example.invalid'},ensure_ascii=False))
 page.goto(origin+'/account/premium/'+client+'/site?tab=leads',wait_until='networkidle')
 expect(page.get_by_text('local-acceptance@example.invalid',exact=True)).to_be_visible()
 assert api(builder)['credits']==credits
 results.append('访客提交联系信息可回到客户线索，免费；测试联系信息仅在本机')
 assert not errors,errors
 summary={'status':'passed','origin':origin,'siteId':site,'publicUrl':origin+public,'results':results,'credits':credits,'browserErrors':errors,'modelUsageSource':'audit.json usageSummary includes every actual provider call, including application-rejected output','pages':[{'slug':i['slug'],'title':i['title'],'kind':i.get('kind')} for i in view['draft']['layout']['pages']]}
 (out/'browser-acceptance.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2))
 print(json.dumps(summary,ensure_ascii=False))
 browser.close()
