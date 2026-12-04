import assert from "node:assert/strict"
import { spawn, execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { setTimeout as delay } from "node:timers/promises"
import path from "node:path"
import { chromium, type Page } from "playwright"

type Input = { origin: string; clientId: string; email: string; password: string; name: string }
async function login(page: Page, input: Input) {
  const target = "/account/premium?brand=" + input.clientId
  await page.goto(input.origin+"/sign-in?redirect_url="+encodeURIComponent(target),{waitUntil:"domcontentloaded"})
  await page.waitForFunction(() => document.querySelector<HTMLButtonElement>("button[type=submit]")?.disabled === false)
  await page.locator('input[type=email]').fill(input.email)
  await page.locator('input[type=password]').fill(input.password)
  await page.locator('button[type=submit]').click()
  await page.waitForURL(url => url.pathname === "/account/premium", {timeout:60000})
  await page.getByRole("heading",{name: new RegExp(input.name)}).waitFor()
  assert.match(await page.locator('section[aria-label="套餐权益"]').innerText(), /60,000/)
}
export async function testContractBrowser(input: Input) {
  const evidence = process.env.PREMIUM_FIXTURE_EVIDENCE!
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined})
  const page = await browser.newPage()
  try {
    await login(page,input)
    await page.locator('aside').getByRole("link",{name:/数据与词库/}).click()
    await page.getByRole("heading",{name:/5,000 个词/}).waitFor()
    await page.getByText("75.0%",{exact:true}).waitFor()
    await page.getByRole("button",{name:"价格预算 2500"}).click()
    await page.getByText("匹配 2500 个词",{exact:false}).waitFor()
    await page.getByLabel("搜索词项").fill("零件5000报价")
    await page.getByRole("cell",{name:"零件5000报价"}).waitFor()
    await page.getByText("匹配 1 个词",{exact:false}).waitFor()
    await page.locator("main").screenshot({path:path.join(evidence,"keyword-dashboard.png")})
    await page.getByRole("link",{name:"查看 GEO 效果报表"}).click()
    await page.getByText("历史报告中心",{exact:true}).waitFor({timeout:90000})
    assert.equal(new URL(page.url()).searchParams.get("clientId"),input.clientId)
    await page.goBack({waitUntil:"domcontentloaded"})
    await page.locator('aside').getByRole("link",{name:/媒体与额度/}).click()
    await page.locator('aside').getByRole("link",{name:"媒体投放与回执",exact:true}).click()
    const selector = page.getByLabel("按合作分站筛选")
    await selector.selectOption("local")
    await page.getByRole("checkbox",{name:/验收栏目-local/}).waitFor()
    assert.equal(await page.getByRole("checkbox",{name:/验收栏目-news/}).count(),0)
    console.log("PASS real customer UI first sign-in, keyword category/search and regional station filter")
  } catch (error) {
    await page.screenshot({path:path.join(evidence,"contract-browser-failure.png"),fullPage:true}).catch(()=>{})
    const text = await page.locator("body").innerText().catch(()=>"")
    writeFileSync(path.join(evidence,"contract-browser-failure.txt"),page.url()+"\n\n"+text)
    throw error
  } finally { await browser.close() }
  const dmg = process.env.PREMIUM_TEST_MAC_DMG
  if (!dmg) { console.log("SKIP optional clean macOS DMG install; set PREMIUM_TEST_MAC_DMG");return }
  assert.ok(process.platform === "darwin" && path.isAbsolute(dmg) && existsSync(dmg))
  const mount = path.resolve("mounted-dmg"), install = path.resolve("Applications"), profile = path.resolve("desktop-profile")
  for (const dir of [mount,install,profile]) mkdirSync(dir)
  execFileSync("hdiutil", ["attach", "-nobrowse", "-readonly", "-mountpoint", mount, dmg],{stdio:"pipe"})
  const name = "势途 GEO.app"
  try { execFileSync("ditto",[path.join(mount,name),path.join(install,name)]) }
  finally { execFileSync("hdiutil",["detach",mount]) }
  const proc = spawn(path.join(install,name,"Contents/MacOS/势途 GEO"),["--user-data-dir="+profile,"--remote-debugging-port=0","--use-mock-keychain","--password-store=basic"],{
    env:{ ...process.env, HOME:profile, SHITU_DESKTOP_TEST_MODE:"1", SHITU_DESKTOP_URL:input.origin },stdio:"ignore",
  })
  let installed
  try {
    const portFile = path.join(profile,"DevToolsActivePort")
    for (let i=0; i<150 && !existsSync(portFile); i++) { assert.equal(proc.exitCode,null); await delay(200) }
    const port = readFileSync(portFile,"utf8").split("\n")[0]
    installed = await chromium.connectOverCDP("http://127.0.0.1:"+port)
    const context=installed.contexts()[0]
    let page: Page | undefined
    for (let i=0; i<150 && !page;i++) {
      page=context.pages().find(p=>p.url().startsWith(input.origin)); if(!page) await delay(200)
    }
    assert.ok(page, "packaged app did not reach local service. Open pages: " + context.pages().map(p => p.url()).join(", "))
    assert.ok(await page.evaluate(()=>Boolean(window.shituDesktop?.isDesktop)))
    await login(page,input)
    await page.locator('section[aria-label="套餐权益"]').screenshot({path:path.join(evidence,"mac-first-login.png")})
    console.log("PASS macOS arm64 DMG copied to fresh Applications directory, clean installed app profile signed in and displayed correct premium balance")
  } finally { proc.kill("SIGTERM"); if (installed) await installed.close().catch(()=>{}); if (proc.exitCode === null) proc.kill("SIGKILL") }
}
