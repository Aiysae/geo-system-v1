import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { chromium, expect } from "@playwright/test"
import { save, startFixture, until } from "./harness.mjs"
import type { AssistantConversation } from "../../src/lib/workspace-assistant/types"

const f = await startFixture()
const endpoint = "/api/workspace-assistant"
const browser = await chromium.launch({ executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, headless:true })
const last = (c:AssistantConversation) => c.messages.at(-1)!
let step = "打开途途"
try {
  const context = await browser.newContext({locale:"zh-CN"})
  const cookie = f.memberCookie
  const split = cookie.indexOf("=")
  await context.addCookies([{url:f.origin,name:cookie.slice(0,split),value:cookie.slice(split+1),httpOnly:true}])
  const page = await context.newPage()
  // Warm the signed session's cold routes before measuring dialog interaction in Next development mode.
  await f.api(endpoint+"?clientId=",{cookie})
  await f.api("/api/task-center?limit=1",{cookie})
  page.on("pageerror", error => console.error("Browser error",error.message))
  page.on("console", event => { if (event.type() === "error") console.error("Browser console",event.text().slice(0,300)) })
  await page.goto(f.origin+"/workspace", {waitUntil:"domcontentloaded",timeout:150000})
  const panel = page.getByRole("dialog",{name:"途途",exact:true})
  await page.getByRole("button",{name:"打开途途",exact:true}).click({timeout:120000})
  const composer = panel.getByRole("textbox",{name:"给途途发消息",exact:true})
  async function send(message:string):Promise<AssistantConversation> {
    step = message
    await expect(composer).toBeEditable({timeout:90000})
    await composer.fill(message)
    await expect(panel.getByRole("button",{name:"发送消息",exact:true})).toBeEnabled({timeout:90000})
    const response = page.waitForResponse(r=>r.url()===f.origin+endpoint && r.request().method()==="POST",{timeout:130000})
    await composer.press("Enter")
    const res = await response
    const json = await res.json()
    assert.equal(res.status(),200,json.error)
    return json.conversation
  }
  assert.match(last(await send("新建客户，名称是星河设备")).text,/确认创建/u)
  const created = last(await send("确认创建")).selectedClient
  assert.ok(created?.id)
  await expect(panel.locator("header")).toContainText("星河设备",{timeout:90000})
  await send("新建客户北方装备")
  await send("确认创建")
  await expect(panel.locator("header")).toContainText("北方装备",{timeout:90000})
  const directory = await send("查看客户列表")
  assert.match(last(directory).text,/星河设备/u)
  assert.match(last(directory).text,/北方装备/u)
  assert.equal(last(await send("切换到星河设备")).selectedClient?.id, created.id)
  await expect(panel.locator("header")).toContainText("星河设备",{timeout:90000})
  assert.equal(context.pages().length,1)
  console.log("PASS clientless same-page creation, confirmation, portfolio listing and switching")
  assert.match(last(await send("把行业改为仪器，官网改为https://198.18.0.21")).text,/确认修改/u)
  assert.match(last(await send("确认修改")).text,/已保存/u)
  await f.adjustCreditsByAdmin({userId:f.member.id,operatorUserId:f.admin.id,operationId:randomUUID(),delta:100})
  const before=await f.getCredits(f.member.id)
  const quote=await send("给官网做一次诊断")
  assert.match(last(quote).text,/预计使用.*积分/u)
  await send("你是谁？")
  await send("好")
  assert.equal(before,await f.getCredits(f.member.id))
  const get=async()=> (await f.api(endpoint+"?clientId="+created.id,{cookie})).data.conversation as AssistantConversation
  const body=await send("给官网做一次诊断")
  assert.match(last(body).text,/确认执行/u)
  const started=await send("确认执行")
  assert.equal(started.nativeRunning,true,last(started).text)
  f.startWorker()
  const done=await until(async()=>{const c=await get();return !c.nativeRunning && c},"catalog diagnosis completion",180000)
  assert.match(last(done).text,/校准|验收/u)
  await expect(panel.getByRole("log",{name:"途途对话"})).toContainText(last(done).text,{timeout:30000})
  const charged=before-await f.getCredits(f.member.id)
  assert.ok(charged>0)
  const confirmation=started.messages.findLast(m=>m.role==="user")!
  await f.api(endpoint,{cookie,body:{clientId:created.id,message:confirmation.text,requestId:confirmation.id,replyTo:last(body).id}})
  assert.equal(before-await f.getCredits(f.member.id),charged)
  assert.match(last(await send("查看官网诊断结果")).text,/GEM 评分|校准|验收/u)
  assert.match(last(await send("查看任务列表")).text,/诊断/u)
  assert.match(last(await send("查看第一个任务")).text,/校准|验收/u)
  const foreign=await f.api(endpoint+"?clientId="+created.id,{cookie:f.ordinaryCookie,statuses:[403]})
  assert.equal(foreign.status,403)
  await send("删除当前企业")
  const removed = await send("确认删除")
  assert.equal(last(removed).deletedClientId,created.id)
  await expect(panel.locator("header")).toContainText("企业目录",{timeout:90000})
  assert.match(last(await send("查看客户列表")).text,/北方装备/u)
  await save("assistant-catalog-browser",{passed:true,samePage:true,newClients:2,workflow:"官网诊断",charged,replayExtraCredits:0,foreignStatus:foreign.status})
  console.log("PASS conversational diagnosis with saved parameters, true queue, actual result, scoped task lookup, replay, and foreign-client denial")
} catch (error) {console.error("Failed at",step,error);process.exitCode=1} finally {await browser.close();await f.cleanup()}
process.exit(process.exitCode||0)
