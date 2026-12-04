"use strict"
const {test}=require("node:test"),assert=require("node:assert/strict"),path=require("node:path"),http=require("node:http")
const {build}=require("esbuild"),{chromium}=require("playwright")
test("only legacy desktop sees a verified update; no installer transport before an explicit click",async()=>{
  const base=path.resolve(__dirname,"../../../..")
  const js=(await build({stdin:{contents:`import {createRoot} from'./node_modules/react-dom/client.js';
    import {DesktopRuntimeBridge} from'./src/components/desktop/desktop-runtime-bridge';
    createRoot(document.getElementById('root')).render(<DesktopRuntimeBridge/>)`,loader:"tsx",resolveDir:base},
    absWorkingDir:base,jsx:"automatic",bundle:true,write:false,outdir:"test-only"})).outputFiles
  const visits=[]
  let version="1.0.1"
  const server=http.createServer((req,res)=>{
    if(req.url==="/app.js"){res.setHeader("Content-Type","text/javascript");res.end(js.find(x=>x.path.endsWith(".js")).contents);return}
    if(req.url==="/app.css"){res.setHeader("Content-Type","text/css");res.end(js.find(x=>x.path.endsWith(".css")).contents);return}
    if(req.url==="/api/desktop/release"){visits.push(req.url);res.end(JSON.stringify({version}));return}
    if(req.url.startsWith("/api/desktop/download/")){visits.push(req.url);res.end("test-only download destination");return}
    res.setHeader("Content-Type","text/html")
    res.end('<!doctype html><html lang="zh"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script>')
  })
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve))
  let browser
  try{
    const origin="http://127.0.0.1:"+server.address().port
    browser=await chromium.launch({headless:true,executablePath:process.env.PW_CHROMIUM_EXECUTABLE||undefined})
    async function pageFor(info){
      const page=await browser.newPage()
      if(info)await page.addInitScript(v=>{window.shituDesktop={isDesktop:true,getInfo:async()=>v,onNavigate:()=>()=>{}}},info)
      await page.goto(origin,{waitUntil:"networkidle"})
      return page
    }
    const web=await pageFor(),modern=await pageFor({version:"1.0.1",platform:"darwin"})
    for(const p of [web,modern])assert.equal(await p.getByRole("complementary",{name:"桌面客户端更新"}).count(),0)
    assert.deepEqual(visits,[])
    const legacy=await pageFor({version:"1.0.0",platform:"win32"})
    const panel=legacy.getByRole("complementary",{name:"桌面客户端更新"})
    await panel.getByText("势途 GEO v1.0.1 可以更新").waitFor()
    assert.deepEqual(visits,["/api/desktop/release"])
    const [popup]=await Promise.all([legacy.waitForEvent("popup"),panel.getByRole("link",{name:"下载新版"}).click()])
    assert.match(await popup.locator("body").innerText(),/test-only download destination/)
    assert.deepEqual(visits,["/api/desktop/release","/api/desktop/download/windows?channel=stable"])
    await legacy.reload({waitUntil:"networkidle"})
    assert.equal(await panel.count(),0)
    version=null
    const unknown=await pageFor({version:"1.0.0",platform:"darwin"})
    assert.equal(await unknown.getByRole("complementary",{name:"桌面客户端更新"}).count(),0)
  }finally{
    if(browser)await browser.close()
    server.closeAllConnections();await new Promise(resolve=>server.close(resolve))
  }
})
