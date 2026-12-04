// Offline component test: real rendered component; OAuth provider and account API are controlled fixtures.
const { test } = require("node:test")
const assert = require("node:assert/strict")
const http = require("node:http")
const path = require("node:path")
const fs = require("node:fs")
const esbuild = require("esbuild")
const { chromium } = require("playwright")
const root = path.resolve(__dirname, "../../../..")
test("官网多账号 UI：客户选择、分步绑定、同名账号、错号重授、移除、只读、人工官网与切换隔离", async () => {
  const build = await esbuild.build({ stdin: { contents: `import React from 'react';import{createRoot}from'react-dom/client';import Console from './src/components/publishing/publishing-console';createRoot(document.querySelector('#app')).render(<Console access={{mode:'standard'}} notifiers={{}}/>)`,
    sourcefile: "harness.tsx", loader: "tsx", resolveDir: root }, absWorkingDir: root, bundle: true, write: false, outdir: "out", jsx: "automatic",
    plugins: [{ name: "test-workspace-shell", setup(build) {
      build.onResolve({ filter: /^(next\/navigation|@\/components\/|@\/lib\/(premium\/)?workspace-navigation)/ }, args=>({path:args.path, namespace:"test-shell"}))
      build.onLoad({filter:/.*/, namespace:"test-shell"}, ()=>({contents:"export const useRouter=()=>({push(){}}),MODULE_ICONS={},WorkspaceFrame=p=>p.children,WorkspaceHeader=()=>null,ModuleBadge=()=>null,ModuleIcon=()=>null,PlatformMark=()=>null,useCredits=()=>({}),buildWorkspaceResultUrl=()=>'',buildPublishingWorkspaceUrl=()=>'';export default ()=>null"}))
    }}],
    define: { "process.env.NODE_ENV": '"production"' } })
  const js = build.outputFiles.find(f => f.path.endsWith(".js")).contents, css = build.outputFiles.find(f => f.path.endsWith(".css")).contents
  const server = http.createServer((req, res) => {
    if (req.url === "/app.js") { res.setHeader("Content-Type","application/javascript"); res.end(js) }
    else if (req.url === "/app.css") { res.setHeader("Content-Type","text/css"); res.end(css) }
    else { res.setHeader("Content-Type","text/html"); res.end('<html lang="zh-CN"><meta charset="utf-8"/><link rel="stylesheet" href="/app.css"/><div id="app"></div><script src="/app.js"></script></html>') }
  })
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
  let browser
  try {
    const localDownloaded=path.join(root,".data/local-publishing-browsers/chromium-1228/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing")
    browser = await chromium.launch({headless:true, executablePath:process.env.PW_CHROMIUM_EXECUTABLE || (fs.existsSync(localDownloaded) ? localDownloaded : undefined)})
    const page = await browser.newPage({ viewport: { width: 840, height: 600 } })
    const errors=[];page.on("pageerror",e=>errors.push(e.message))
    const origin = "http://127.0.0.1:" + server.address().port
    const clients = [{id:"one",name:"甲客户"},{id:"two",name:"乙客户"}]
    const state = {enabled:true,canManage:true,provider:"douyin",accounts:[],pending:[],attempts:[]}
    const other = {...state,canManage:false,enabled:false,accounts:[]}, writes=[]
    let n=0, late=null, hold=false, legacyDown=true, badLink=false
    await page.addInitScript(()=>{window.realOpen=window.open.bind(window);window.opened=[];window.open=(url)=>{window.opened.push(url);return null}})
    await page.route("**/api/local-publishing**", r=> r.request().url().includes("/import")
      ? r.fulfill({json:{clients:[]}}) : legacyDown ? r.fulfill({status:503,json:{error:"隔离测试：旧版执行器离线"}})
      : r.fulfill({json:{accounts:[],articles:[],assets:[],drafts:[],tasks:[],events:[],loginWindows:[],paused:false,runtime:{running:true},platforms:[{id:"CSDN",name:"CSDN",login:true,contentTypes:["article"],draftTypes:[]}]}}))
    await page.route("**/api/account/clients", r=>r.fulfill({json:{clients}}))
    await page.route("**/api/publishing-official**", async r=>{
      const req=r.request(),u=new URL(req.url())
      if(req.method()==="GET")return r.fulfill({json:u.searchParams.get("clientId")==="one"?state:other})
      const payload=req.postDataJSON(), id=payload.id;writes.push(payload)
      assert.equal(payload.clientId,"one")
      if(payload.action==="start"){
        const requestId="intent"+(++n),url="https://open.douyin.com/platform/oauth/connect/?response_type=code&client_key=test&scope=user_info&redirect_uri=https%3A%2F%2Ffixture.invalid%2Fapi%2Fpublishing-official%2Fcallback&state="+requestId
        state.attempts.push({id:requestId,status:"waiting"});if(hold) await new Promise(resolve=>late=resolve)
        return r.fulfill({json:{url:badLink ? "https://invalid.example/unverified" : url,requestId,expiresAt:new Date(Date.now()+600000).toISOString()}})
      }
      if(payload.action==="confirm"){
        const p=state.pending.find(x=>x.id===id);assert.ok(p)
        state.accounts.push({id:"account-"+p.hint,name:p.name,hint:p.hint,capability:"identity",verifiedAt:new Date().toISOString()})
      }
      if(payload.action==="remove")state.accounts=state.accounts.filter(x=>x.id!==id)
      state.pending=state.pending.filter(x=>x.id!==id);state.attempts=state.attempts.filter(x=>x.id!==id)
      return r.fulfill({json:{ok:true}})
    })
    await page.goto(origin); const select=page.getByRole("combobox",{name:"官网授权所属客户"})
    await page.getByText("隔离测试：旧版执行器离线").waitFor()
    await select.waitFor()
    assert.equal(await select.inputValue(),"");assert.equal(await page.getByRole("button",{name:/添加抖音账号/}).count(),0)
    await select.selectOption({label:"甲客户"})
    const focus = ()=>page.evaluate(()=>window.dispatchEvent(new Event("focus")))
    for(const hint of ["0011","0022"]){
      await page.getByRole("button",{name:/添加抖音账号/}).click()
      await page.getByRole("link",{name:"打开抖音官网"}).waitFor()
      const q=state.attempts.at(-1);q.status="pending";state.pending=[{id:q.id,name:"同名账号",hint,reauthId:null}]
      await focus()
      await page.getByText("将「同名账号 · "+hint+"」关联至「甲客户」").waitFor()
      assert.equal(await page.getByText("识别码 "+hint+" · 身份已验证").count(),0)
      await page.getByRole("button",{name:"确认绑定"}).click()
      await page.getByText("识别码 "+hint+" · 身份已验证").waitFor()
    }
    await page.reload();await select.selectOption({label:"甲客户"});await page.getByText("识别码 0022 · 身份已验证").waitFor()
    assert.equal(await page.getByText("同名账号",{exact:true}).count(),2)
    await page.getByRole("listitem").filter({hasText:"0011"}).getByRole("button",{name:"重新授权"}).click()
    await page.getByRole("link",{name:"打开抖音官网"}).waitFor()
    assert.equal(writes.at(-1).id,"account-0011")
    state.attempts.at(-1).status="failed";state.attempts.at(-1).message="不是原账号，请切回原账号重新授权"
    await focus();await page.getByText("不是原账号，请切回原账号重新授权").waitFor()
    await page.getByRole("button",{name:"清除提示"}).click()
    await page.getByRole("listitem").filter({hasText:"0022"}).getByRole("button",{name:"解除关联"}).click()
    assert.equal(state.accounts.length,2);await page.getByRole("button",{name:"确认解除"}).click()
    await page.getByText("识别码 0022 · 身份已验证").waitFor({state:"detached"})
    await page.getByText("手动去平台官网",{exact:true}).click()
    const manuals=page.getByRole("combobox",{name:"选择平台官网"})
    assert.equal(await manuals.locator("option").count(),45)
    const before = writes.length
    await manuals.selectOption("Juejin")
    assert.match(await page.getByRole("link",{name:/前往掘金官网/}).getAttribute("href"),/^https:\/\//)
    assert.equal(writes.length,before)
    hold=true
    await page.getByRole("button",{name:/添加抖音账号/}).click()
    const deadline=Date.now()+6000;while(!late && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,25));assert.ok(late)
    const opened=await page.evaluate(()=>window.opened.length)
    await select.selectOption({label:"乙客户"})
    await page.getByText("抖音官网授权暂未启用。").waitFor()
    late();await page.waitForTimeout(80)
    assert.equal(await page.evaluate(()=>window.opened.length),opened)
    assert.equal(await page.getByText("同名账号",{exact:true}).count(),0)
    assert.equal(await page.getByRole("button",{name:/添加抖音账号|重新授权|确认绑定/}).count(),0)
    if(process.env.UI_EVIDENCE_FILE){await select.selectOption({label:"甲客户"});await page.getByText("同名账号",{exact:true}).waitFor();await page.screenshot({path:process.env.UI_EVIDENCE_FILE})}
    hold=false; state.attempts=[];state.pending=[]
    await select.selectOption({label:"甲客户"});await focus()
    await page.evaluate(()=>{
      window.bridgeCalls=[];window.dispatchOk=true
      window.shituDesktop={isDesktop:true,async openOfficialAuthorization(url){window.bridgeCalls.push(url);return window.dispatchOk}}
    })
    await page.getByRole("button",{name:/添加抖音账号/}).click()
    await page.getByRole("button",{name:"取消本次授权"}).waitFor()
    assert.match(await page.evaluate(()=>window.bridgeCalls[0]),/^https:\/\/open\.douyin\.com\/platform\/oauth\/connect\//)
    await page.getByRole("button",{name:"取消本次授权"}).click()
    await page.evaluate(()=>{window.dispatchOk=false})
    await page.getByRole("button",{name:/添加抖音账号/}).click()
    await page.getByText("可点下方链接手动打开官网。").waitFor()
    const fallback=page.getByRole("link",{name:"打开抖音官网"});assert.equal(await fallback.getAttribute("target"),"_blank")
    assert.match(await fallback.getAttribute("rel"),/noopener/)
    // Verify the fallback opens only the synthetic intercepted destination: no live account, credentials, or traffic.
    await page.context().route("https://open.douyin.com/**", r=>r.fulfill({contentType:"text/html",body:"<!doctype html><title>offline official fixture</title>"}))
    const popupWait=page.waitForEvent("popup")
    await fallback.click()
    const popup=await popupWait;await popup.waitForLoadState();assert.equal(await popup.title(),"offline official fixture");await popup.close()
    await page.getByRole("button",{name:"取消本次授权"}).click()
    await page.getByRole("button",{name:"取消本次授权"}).waitFor({state:"detached"})
    const calls=await page.evaluate(()=>window.bridgeCalls.length), webOpens=await page.evaluate(()=>window.opened.length)
    badLink=true
    await page.getByRole("button",{name:/添加抖音账号/}).click()
    await page.getByText("授权地址无法核实，请重新发起。").waitFor()
    assert.equal(await page.evaluate(()=>window.bridgeCalls.length),calls)
    assert.equal(await page.evaluate(()=>window.opened.length),webOpens);assert.equal(await fallback.count(),0)
    await page.getByRole("button",{name:"取消本次授权"}).click()
    badLink=false
    await page.evaluate(()=>{delete window.shituDesktop;window.open=window.realOpen})
    const regularPopup=page.waitForEvent("popup")
    await page.getByRole("button",{name:/添加抖音账号/}).click()
    const actualTab=await regularPopup
    await actualTab.waitForURL("https://open.douyin.com/**")
    assert.equal(await actualTab.title(),"offline official fixture")
    assert.equal(await actualTab.evaluate(()=>window.opener),null)
    await actualTab.close()
    await page.getByRole("button",{name:"取消本次授权"}).click()
    await page.getByRole("button",{name:"取消本次授权"}).waitFor({state:"detached"})
    state.writes=true
    state.accounts=[{id:"account-A",name:"抖音 A",hint:"AA01",capability:"identity"},{id:"account-B",name:"抖音 B",hint:"BB01",capability:"video"}]
    state.jobs=[]
    const videoSubmissions=[]
    await page.route("**/api/publishing-official/douyin/video?*",route=>{
      const form=route.request().postData()
      videoSubmissions.push(form)
      state.jobs=[{id:"job-B",account:"account-B",name:"抖音 B",status:"submitted",error:null}]
      return route.fulfill({status:202,json:{ok:true,jobId:"job-B"}})
    })
    await focus()
    await page.getByRole("button",{name:"授权发视频",exact:true}).waitFor()
    assert.equal(await page.getByRole("button",{name:"授权发视频",exact:true}).count(),1)
    await page.getByRole("button",{name:"发视频",exact:true}).click()
    const videoForm=page.getByRole("form",{name:"抖音视频投稿"})
    await videoForm.getByLabel("视频",{exact:true}).setInputFiles({name:"fixture.mp4",mimeType:"video/mp4",buffer:Buffer.from("0000ftypisom0000")})
    await videoForm.getByLabel("文案").fill("只投稿给抖音 B")
    await videoForm.getByLabel("可见范围").selectOption("1")
    await videoForm.getByRole("button",{name:"确认投稿"}).click()
    assert.equal(videoSubmissions.length,0)
    await videoForm.getByRole("checkbox",{name:"确认由此账号向抖音提交"}).check()
    await videoForm.getByRole("button",{name:"确认投稿"}).click()
    await page.getByText("投稿记录").click()
    await page.getByText("抖音 B · 已提交抖音").waitFor()
    assert.equal(await page.getByText("已发布",{exact:true}).count(),0)
    assert.equal(videoSubmissions.length,1)
    assert.ok(videoSubmissions[0].includes("account-B")&&!videoSubmissions[0].includes("account-A"))
    if(process.env.UI_DOUYIN_VIDEO_EVIDENCE_FILE)await page.screenshot({path:process.env.UI_DOUYIN_VIDEO_EVIDENCE_FILE})
    legacyDown=false
    await page.getByRole("button",{name:"重新连接",exact:true}).click()
    await page.getByRole("button",{name:"添加分发账号",exact:true}).click()
    await page.getByRole("dialog",{name:"添加工作台分发账号"}).waitFor()
    assert.equal(await page.getByRole("dialog").getByText("工作台登录",{exact:true}).count(),1)
    assert.equal(await page.getByRole("dialog").getByRole("button",{name:"选择平台 CSDN"}).count(),1)
    await page.keyboard.press("Escape");await page.getByRole("dialog").waitFor({state:"detached"})
    const wc = {enabled:true,canManage:true,writes:true,attempts:[],accounts:[
      {id:"a",name:"品牌公众号",hint:"A-01",capability:"publish"},
      {id:"b",name:"合伙门店号",hint:"B-02",capability:"publish"},
      {id:"c",name:"未获权账号",hint:"C-03",capability:"identity"}
    ],jobs:[]}
    const wechatMutations=[]
    await page.route("**/api/publishing-official/wechat**",route=>{
      if(route.request().method()==="GET")return route.fulfill({json:wc})
      const v=route.request().postDataJSON();wechatMutations.push(v)
      if(v.action==="enqueue"){
        wc.jobs=[{id:"p",account:v.id,mode:v.mode,title:v.content.title,display:"合伙门店号",due:1800000000000,status:"submitted",submitted:"receipt-B",message:"平台受理"}]
        return route.fulfill({status:202,json:{ok:true,jobId:"p"}})
      }
      return route.fulfill({json:{ok:true}})
    })
    await page.getByRole("button",{name:"微信公众号",exact:true}).click()
    const panel=page.getByRole("region",{name:"公众号官方分发"})
    await panel.getByText("合伙门店号",{exact:true}).waitFor()
    assert.equal(await panel.getByRole("button",{name:"分发",exact:true}).count(),2)
    await panel.getByRole("button",{name:"分发",exact:true}).nth(1).click()
    await panel.getByLabel("操作",{exact:true}).selectOption("publish")
    await panel.getByLabel("标题",{exact:true}).fill("续做验收稿")
    await panel.getByLabel("正文",{exact:true}).fill("只到 B")
    await panel.getByLabel("封面",{exact:false}).setInputFiles({name:"cover.png",mimeType:"image/png",buffer:Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jOfsAAAAASUVORK5CYII=","base64")})
    assert.equal(await panel.getByRole("button",{name:"确认入队"}).isEnabled(),false)
    await panel.getByRole("checkbox",{name:/合伙门店号/}).check()
    await panel.getByRole("button",{name:"确认入队"}).click()
    await panel.getByText("已提交 · 待确认",{exact:true}).waitFor()
    assert.equal(await panel.getByText("已发布",{exact:true}).count(),0)
    assert.deepEqual(wechatMutations.map(v=>[v.action,v.id,v.mode]),[["enqueue","b","publish"]])
    wc.jobs[0]={...wc.jobs[0],status:"published",receipt:"wx-fixture-B",message:"微信公众平台确认已发布"}
    await panel.getByRole("button",{name:"刷新",exact:true}).click()
    await panel.getByText("已发布",{exact:true}).waitFor()
    if(process.env.UI_WECHAT_EVIDENCE_FILE)await panel.screenshot({path:process.env.UI_WECHAT_EVIDENCE_FILE})
    await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth))
    assert.deepEqual(errors,[])
  } finally {
    if(browser) await browser.close()
    await new Promise(resolve=>server.close(resolve))
  }
})
