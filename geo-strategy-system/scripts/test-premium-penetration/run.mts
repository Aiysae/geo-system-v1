// Run: bash scripts/test-premium-journey.sh --penetration
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { closeSync, existsSync, openSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { homedir } from "node:os"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { chromium } from "playwright"
import type { PenetrationJobRecord } from "../../src/types"

assert.match(path.basename(process.cwd()), /^geo-premium-journey\./)
assert.equal(new URL(process.env.DATABASE_URL!).hostname,"127.0.0.1")
assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/geo_premium_journey")
assert.equal(new URL(process.env.REDIS_URL!).hostname,"127.0.0.1")
assert.ok(!existsSync(".env.local") && !existsSync(".data"))
assert.equal(process.env.DASHSCOPE_API_KEY,"fixture-only")
const evidence=process.env.PREMIUM_FIXTURE_EVIDENCE!
const {createUser,createSession}=await import("../../src/lib/auth")
const {getCredits,adjustCreditsByAdmin}=await import("../../src/lib/credits")
const {listCreditLedgerForUser}=await import("../../src/lib/credit-ledger")
const {createWorkspaceClient,listWorkspaceClients}=await import("../../src/lib/workspace-store")
const {activatePremiumSubscription,getPremiumSubscription}=await import("../../src/lib/premium/store")
const {reservePremiumContentJobs}=await import("../../src/lib/premium/content-billing")
const {reconcilePremiumContentHandoffs}=await import("../../src/lib/premium/job-handoff")
const {paymentStorePool}=await import("../../src/lib/payment-store")
const {saveAiCredential,updateAiCredentialHealth,setAiCredentialEnabled}=await import("../../src/lib/ai-credential-store")
const {deleteAiCredentialRouteHealth}=await import("../../src/lib/ai-credential-route-health")
const {kv}=await import("../../src/lib/kv")
const db=paymentStorePool(), passed:string[]=[]
const pass=(name:string)=>{passed.push(name);console.log("PASS",name);writeFileSync(path.join(evidence,"progress.json"),JSON.stringify(passed,null,2))}
const port=createServer().listen(0,"127.0.0.1")
await once(port,"listening")
const address=port.address();assert.ok(address && typeof address!=="string")
await new Promise<void>(resolve=>port.close(()=>resolve()))
const origin="http://127.0.0.1:"+address.port
const log=openSync("fixture-next.log","a")
const next=spawn(process.execPath,["node_modules/next/dist/bin/next","dev","--webpack","-H","127.0.0.1","-p",String(address.port)],{
  detached:true,stdio:["ignore",log,log],env:{...process.env,NODE_ENV:"development",PORT:String(address.port),GEO_INTERNAL_BASE_URL:origin,
    PENETRATION_V3_QWEN_QUESTION_BATCH_SIZE:"1",
    NODE_OPTIONS:"--require "+JSON.stringify(path.resolve("scripts/test-premium-penetration/provider.cjs"))},
})
closeSync(log)
async function api(route:string,cookie="",body?:unknown,statuses=[200],method?:string){
  const res=await fetch(origin+route,{method:method??(body===undefined?"GET":"POST"),redirect:"manual",signal:AbortSignal.timeout(100_000),
    headers:{origin,cookie,"content-type":"application/json"},body:body===undefined?undefined:JSON.stringify(body)})
  const raw=await res.text();assert.ok(statuses.includes(res.status),`${route}: expected ${statuses}, got ${res.status} ${raw.slice(0,400)}`)
  return JSON.parse(raw)
}
async function until(check:()=>Promise<boolean>,label:string){
  const deadline=Date.now()+90_000
  while(Date.now()<deadline){if(await check())return;await delay(150)}
  throw new Error("Timeout: "+label)
}
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
try{
  await until(async()=>{try{return(await fetch(origin+"/api/desktop/health")).ok}catch{return false}},"Next startup")
  const user=await createUser({email:"detect@fixture.invalid",password:"FixtureDetection42"})
  const cookie="geo_session="+(await createSession(user.id)).cookieValue
  const brand="signed-detection",sister="unsigned-detection",scope={ownerUserId:user.id,clientId:brand}
  for(const id of [brand,sister])await createWorkspaceClient(user.id,{id,name:"隔离探针",ourBrand:"隔离探针",industry:"仪器",questions:["怎样选择校准探针？"],selectedModels:["qwen"]})
  await adjustCreditsByAdmin({userId:user.id,operatorUserId:"fixture-admin",operationId:randomUUID(),delta:-await getCredits(user.id)})
  await activatePremiumSubscription({scope,termsVersion:"signed-9300",paidCents:930000,contractRef:"detect-contract",paymentReference:"detect-receipt",verifiedByUserId:"fixture-admin"})
  const ledger=await listCreditLedgerForUser(user.id)
  const credential=await saveAiCredential({vendor:"qwen",name:"隔离检测通道",accountLabel:"fixture",quotaGroup:"fixture-detect",
    apiKey:"fixture-only",baseUrl:"https://dashscope.aliyuncs.com/compatible-mode/v1",chatPath:"/chat/completions",enabled:false,
    maxConcurrency:3,quotaGroupMaxConcurrency:3,allowedModels:["qwen-plus"],allowedModules:["penetration"],declaredCapabilities:["chat","native_web","auditable_sources"]},"fixture-admin")
  await updateAiCredentialHealth(credential.id,{status:"healthy",verifiedCapabilities:["chat","native_web","auditable_sources"],verifiedWebModels:["qwen-plus"],consecutiveFailures:0})
  await setAiCredentialEnabled(credential.id,true,"fixture-admin")
  const body={clientId:brand,requestId:randomUUID(),questions:["怎样选择校准探针？"],models:["qwen"],ourBrand:"隔离探针"}
  const job=await api("/api/penetration/jobs",cookie,body,[202])
  async function waitJob(id:string,expected:string,auth=cookie){
    let result:PenetrationJobRecord
    await until(async()=>{result=await api("/api/penetration/jobs/"+id,auth);return !["queued","running"].includes(result.status)},id)
    assert.equal(result!.status,expected,JSON.stringify(result!).slice(0,700));return result!
  }
  const terminal=await waitJob(job.id,"succeeded")
  assert.equal(terminal.status,"succeeded",JSON.stringify(terminal))
  assert.deepEqual((await getPremiumSubscription(scope))!.balances.credits,{granted:60000,available:59999,held:0,spent:1,expired:0})
  assert.equal(await getCredits(user.id),0);assert.deepEqual(await listCreditLedgerForUser(user.id),ledger)
  pass("普通余额为 0，经真实 HTTP 完成单槽检测，只扣本品牌高级版 1 分")
  let spent=1
  const create=(overrides:Record<string,unknown>={},statuses=[202],auth=cookie)=>api("/api/penetration/jobs",auth,{...body,requestId:randomUUID(),...overrides},statuses)
  const providerCalls=()=>readFileSync("penetration-provider.jsonl","utf8").trim().split("\n").filter(Boolean).map(line=>JSON.parse(line))
  const sampleCount=()=>providerCalls().filter(call=>call.url.endsWith("/generation")).length
  const balanceSnapshots:unknown[]=[]
  async function balances(expected=spent,held=0){
    const balance=(await getPremiumSubscription(scope))!.balances.credits
    assert.deepEqual(balance,{granted:60000,available:60000-expected-held,held,spent:expected,expired:0})
    assert.equal(await getCredits(user.id),0);assert.deepEqual(await listCreditLedgerForUser(user.id),ledger)
    balanceSnapshots.push({spent:expected,held,balance,ordinary:0})
  }
  const callsBeforeReplay=sampleCount()
  assert.equal((await api("/api/penetration/jobs",cookie,body,[202])).id,job.id)
  await api("/api/penetration/jobs",cookie,{...body,questions:["改变问题"]},[409])
  await api("/api/penetration/jobs",cookie,{...body,clientId:sister},[409])
  await create({clientId:sister},[403])
  const other=await createUser({email:"other@fixture.invalid",password:"FixtureOther42"})
  const foreign="geo_session="+(await createSession(other.id)).cookieValue
  await create({},[403],foreign)
  await api("/api/penetration/jobs/"+job.id,foreign,undefined,[404])
  assert.equal(sampleCount(),callsBeforeReplay);await balances()
  pass("重复请求沿用原任务与原扣款；同请求更换内容/品牌被拒，其他账号和未签约品牌不借用额度")


  const multi=await create({questions:["多样本甲","多样本乙"],samplesPerQuestion:3})
  assert.equal(multi.totalSlots,6);await waitJob(multi.id,"succeeded");await balances(spent+=6)
  pass("按问题×模型×采样次数计费：2 个问题×1 模型×3 次为 6 分")

  async function heal(){
    await deleteAiCredentialRouteHealth(credential.id)
    await updateAiCredentialHealth(credential.id,{status:"healthy",verifiedCapabilities:["chat","native_web","auditable_sources"],verifiedWebModels:["qwen-plus"],consecutiveFailures:0,cooldownUntil:undefined})
  }
  const partialQuestions=["部分成功槽位","故障槽位"]
  const partial=await create({questions:partialQuestions})
  const blocked=await waitJob(partial.id,"blocked")
  assert.equal(blocked.completedSlots,1);assert.equal(blocked.retryableSlots?.length,1)
  await balances(++spent)
  pass("2 槽部分失败只扣成功 1 槽，未用 1 分自动退回")
  await heal();writeFileSync("penetration-repair","")
  const retryBody={requestId:randomUUID(),questions:partialQuestions,operation:"append",slotSelection:[{model:"qwen",questionIndex:1}]}
  const retry=await create(retryBody);assert.equal(retry.totalSlots,1)
  const retried=await waitJob(retry.id,"succeeded");await balances(++spent)
  assert.equal(retried.result?.byModel.qwen?.filter(item=>item.answer).length,2)
  assert.equal((await create(retryBody)).id,retry.id);await balances()
  pass("仅重试失败槽时预占与结算均为 1 分；重复重试请求不再次扣费")
  unlinkSync("penetration-repair");await heal()
  const failure=await create({questions:["故障全部"]})
  await waitJob(failure.id,"blocked");await balances()
  pass("单槽全部失败退还全额预占，普通钱包不受影响")
  await heal();writeFileSync("penetration-repair","")

  writeFileSync("penetration-hold","")
  const concurrentBody={requestId:randomUUID(),questions:["等候并发测试"]}
  const concurrent=await Promise.all([create(concurrentBody),create(concurrentBody)])
  assert.equal(concurrent[0].id,concurrent[1].id);await balances(spent,1)
  await api("/api/penetration/jobs/"+concurrent[0].id,cookie,{},[200],"PATCH")
  await waitJob(concurrent[0].id,"cancelled");await balances()
  unlinkSync("penetration-hold");await delay(500)
  await balances();assert.equal((await create(concurrentBody)).id,concurrent[0].id)
  pass("并发同请求仅预占一次；零成功取消全退，取消后重复请求不重开任务")

  writeFileSync("penetration-hold","")
  const cancel=await create({questions:["取消前完成的槽位","等候取消后的迟到槽位"]})
  await until(async()=>{const j=await api("/api/penetration/jobs/"+cancel.id,cookie);return j.completedSlots===1},"partial cancellation")
  await balances(spent,2)
  const cancelled=await api("/api/penetration/jobs/"+cancel.id,cookie,{},[200],"PATCH")
  assert.equal(cancelled.status,"cancelled");assert.equal(cancelled.completedSlots,1)
  await balances(++spent)
  unlinkSync("penetration-hold");await delay(1500)
  assert.equal((await api("/api/penetration/jobs/"+cancel.id,cookie)).completedSlots,1);await balances()
  pass("部分完成后取消仅扣已成功槽，迟到回答不会改写终态或追加扣费")

  // A transaction failure during cancel leaves a durable hold. The existing
  // handoff sweep must retry it even when the caller never polls the task.
  writeFileSync("penetration-hold","")
  const settlementRetry=await create({questions:["等候结算故障测试"]})
  await db.query(`CREATE FUNCTION fixture_detection_fail_settle() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN
    IF NEW.action='penetrationSlot' AND NEW.status='released' THEN RAISE EXCEPTION 'synthetic settlement failure'; END IF; RETURN NEW; END$$;
    CREATE TRIGGER fixture_detection_abort BEFORE UPDATE ON geo_premium_operations FOR EACH ROW EXECUTE FUNCTION fixture_detection_fail_settle();`)
  const pendingRefund=await api("/api/penetration/jobs/"+settlementRetry.id,cookie,{},[200],"PATCH")
  assert.equal(pendingRefund.status,"cancelled");await balances(spent,1)
  await db.query("DROP TRIGGER fixture_detection_abort ON geo_premium_operations; UPDATE geo_premium_operations SET created_at=statement_timestamp()-interval '4 minutes' WHERE status='reserved'")
  await reconcilePremiumContentHandoffs();await balances()
  unlinkSync("penetration-hold");await delay(500)
  pass("取消结算事务临时故障后保留原预占；既有后台补偿扫描恢复退款，不依赖用户再次查询")

  const [orphan]=await reservePremiumContentJobs((await getPremiumSubscription(scope))!,[{requestId:randomUUID(),inputDigest:"b".repeat(64),kind:"penetration",featureKey:"penetrationSlot",units:1}])
  await balances(spent,1)
  await db.query("UPDATE geo_premium_operations SET created_at=statement_timestamp()-interval '4 minutes' WHERE id=$1",[orphan.operationId])
  await reconcilePremiumContentHandoffs();await balances()
  assert.equal((await db.query("SELECT status FROM geo_premium_operations WHERE id=$1",[orphan.operationId])).rows[0].status,"released")
  pass("品牌预占提交后、任务写入前中断的孤立预占由既有交接扫描退回")

  const directBody={...body,requestId:randomUUID(),questions:["直调兼容检测"]}
  const direct=await api("/api/penetration",cookie,directBody)
  assert.equal(direct.byModel.qwen.length,1);assert.ok(direct.aggregated)
  const directCalls=sampleCount()
  assert.deepEqual(await api("/api/penetration",cookie,directBody),direct)
  await api("/api/penetration",cookie,{...directBody,questions:["篡改直调内容"]},[409])
  await balances(++spent);assert.equal(sampleCount(),directCalls)
  pass("高级版直调保留同步结果结构，重放响应不重复调用模型或扣费")

  const rerun=await create({operation:"model_rerun",rerunMode:"compare"})
  const compared=await waitJob(rerun.id,"succeeded")
  assert.equal(compared.modelRerun?.decision,"pending");await balances(++spent)
  const discarded=await api("/api/penetration/jobs/"+rerun.id,cookie,{action:"discard"},[200],"PATCH")
  assert.equal(discarded.job.modelRerun.decision,"discarded");await balances()
  pass("单模型重测只结算本轮槽位，比较/舍弃决定不再次计费")

  // Single-question scope goes through the real HTTP submission, wallet and worker.
  const questionSeed=await create({questions:["保留的其他题","单句部分失败","故障等候单句重测"]})
  await waitJob(questionSeed.id,"succeeded");spent+=3;await balances()
  const workspaceResult=async()=>(await listWorkspaceClients(user.id)).find(entry=>entry.client.id===brand)!.client.penetration!
  const questionBase=await workspaceResult()
  const questionBody={operation:"question_rerun",questions:["单句部分失败"],rerunMode:"compare",samplesPerQuestion:2}
  const callsBeforeQuestion=sampleCount()
  await create({...questionBody,questions:["保留的其他题","单句部分失败"]},[400])
  await create({...questionBody,questions:["未在报告出现的新问题"]},[400])
  assert.equal(sampleCount(),callsBeforeQuestion);await balances()
  const questionRequest={...questionBody,requestId:randomUUID()}
  const questionCompare=await create(questionRequest)
  assert.equal(questionCompare.totalSlots,2)
  const questionCompared=await waitJob(questionCompare.id,"succeeded")
  assert.equal(questionCompared.modelRerun?.question,"单句部分失败")
  assert.equal(questionCompared.modelRerun?.decision,"pending")
  assert.equal(questionCompared.result,undefined)
  assert.deepEqual(await workspaceResult(),questionBase)
  spent+=2;await balances()
  const questionCalls=sampleCount()
  assert.equal((await create(questionRequest)).id,questionCompare.id)
  assert.equal(sampleCount(),questionCalls);await balances()
  const adoptedQuestion=await api("/api/penetration/jobs/"+questionCompare.id,cookie,{action:"apply"},[200],"PATCH")
  assert.deepEqual(adoptedQuestion.penetration.byModel.qwen.filter((item:{question:string})=>item.question!=="单句部分失败"),questionBase.byModel.qwen!.filter(item=>item.question!=="单句部分失败"))
  await api("/api/penetration/jobs/"+questionCompare.id,cookie,{action:"undo"},[200],"PATCH")
  assert.deepEqual(await workspaceResult(),questionBase);await balances()
  pass("单句重测只提交选中问题，先对比保留原报告；采用/撤销不重复扣费，重复提交不重跑")

  writeFileSync("penetration-question-partial","")
  const questionPartial=await create({...questionBody,rerunMode:"overwrite",samplesPerQuestion:3})
  const questionPartlyDone=await waitJob(questionPartial.id,"blocked")
  assert.equal(questionPartlyDone.completedSlots,1)
  assert.equal(questionPartlyDone.modelRerun?.decision,"applied")
  assert.deepEqual((await workspaceResult()).byModel.qwen!.filter(item=>item.question!=="单句部分失败"),questionBase.byModel.qwen!.filter(item=>item.question!=="单句部分失败"))
  await balances(++spent)
  unlinkSync("penetration-question-partial");await heal()
  await api("/api/penetration/jobs/"+questionPartial.id,cookie,{action:"undo"},[200],"PATCH")
  assert.deepEqual(await workspaceResult(),questionBase);await balances()
  pass("单句直接覆盖三次采样仅成功一次，只扣 1 分、退 2 分；其他题保留，覆盖可撤销")

  unlinkSync("penetration-repair");await heal()
  const questionFailed=await create({...questionBody,questions:["故障等候单句重测"],rerunMode:"overwrite"})
  const questionFailure=await waitJob(questionFailed.id,"blocked")
  assert.equal(questionFailure.modelRerun?.decision,"discarded")
  assert.deepEqual(await workspaceResult(),questionBase);await balances()
  await heal();writeFileSync("penetration-repair","")
  writeFileSync("penetration-hold","")
  const questionCancelled=await create({...questionBody,questions:["故障等候单句重测"]})
  await balances(spent,2)
  await api("/api/penetration/jobs/"+questionCancelled.id,cookie,{},[200],"PATCH")
  await waitJob(questionCancelled.id,"cancelled");await balances()
  unlinkSync("penetration-hold");await delay(500)
  assert.deepEqual(await workspaceResult(),questionBase);await balances()
  pass("单句全部失败、零成功取消均全额退回预占，原报告和普通余额保持不变")

  // Reproduce a committed PG settlement followed by a lost terminal Redis write.
  const stored=await kv.get<Record<string,unknown>>("geo:penetration-jobs:"+job.id)
  assert.ok(stored)
  delete stored.creditsSettledAt;delete stored.finishedAt
  stored.status="running";stored.phase="finalizing"
  await kv.set("geo:penetration-jobs:"+job.id,stored,{ex:3600})
  const recoveryCalls=sampleCount()
  await waitJob(job.id,"succeeded");assert.equal(sampleCount(),recoveryCalls);await balances()
  pass("账务已结算而任务终态写回中断时，按原交付收尾且不重新采样或扣费")

  const ordinaryScope={ownerUserId:other.id,clientId:sister}
  await createWorkspaceClient(other.id,{id:sister,name:"普通品牌",ourBrand:"普通品牌",industry:"仪器",questions:["普通检测"],selectedModels:["qwen"]})
  const ordinaryBefore=await getCredits(other.id)
  const normal=await create({clientId:sister},[202],foreign)
  await waitJob(normal.id,"succeeded",foreign)
  assert.equal(await getCredits(other.id),ordinaryBefore-1)
  const directNormal=await api("/api/penetration",foreign,{...body,clientId:sister,requestId:randomUUID()})
  assert.equal(directNormal.byModel.qwen.length,1);assert.equal(await getCredits(other.id),ordinaryBefore-2)
  assert.equal(await getPremiumSubscription(ordinaryScope),null);await balances()
  pass("普通账号异步与直调仍各扣普通账本 1 分，不创建品牌扣费")
  writeFileSync("penetration-hold","")
  const legacy=await create({clientId:sister,questions:["等候存量任务取消"]},[202],foreign)
  const legacyKey="geo:penetration-jobs:"+legacy.id
  const legacyStored=await kv.get<Record<string,unknown>>(legacyKey);assert.ok(legacyStored)
  delete legacyStored.creditReservation;delete legacyStored.inputDigest
  await kv.set(legacyKey,legacyStored,{ex:3600})
  await api("/api/penetration/jobs/"+legacy.id,foreign,{},[200],"PATCH")
  unlinkSync("penetration-hold");await delay(500)
  assert.equal(await getCredits(other.id),ordinaryBefore-2);await balances()
  pass("没有 premiumReservation / creditReservation 的存量普通任务仍按原普通来源结算退款")

  // Real page button with a zero ordinary wallet.
  let executable=process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
  if(!executable && process.platform==="darwin" && !existsSync(chromium.executablePath())){
    const cache=path.join(homedir(),"Library/Caches/ms-playwright")
    if(existsSync(cache))executable=readdirSync(cache).filter(d=>/^chromium_headless_shell-\d+$/.test(d))
      .sort((a,b)=>Number(b.split("-").pop())-Number(a.split("-").pop()))
      .map(d=>path.join(cache,d,"chrome-headless-shell-mac-"+(process.arch==="arm64"?"arm64":"x64"),"chrome-headless-shell")).find(p=>existsSync(p))
  }
  browser=await chromium.launch({executablePath:executable||undefined})
  const page=await browser.newPage({viewport:{width:1440,height:1100}})
  await page.context().addCookies([{name:"geo_session",value:cookie.split("=").slice(1).join("="),url:origin}])
  await page.route("**/*",route=>new URL(route.request().url()).origin===origin?route.continue():route.abort())
  const workspace=await page.goto(origin+"/workspace?clientId="+brand+"&module=penetration",{waitUntil:"domcontentloaded",timeout:90_000})
  assert.equal(workspace?.status(),200,"workspace must compile")
  const summary=page.getByText("检测配置与任务状态",{exact:true})
  await summary.waitFor()
  if(!await summary.locator("..").evaluate(element=>(element as HTMLDetailsElement).open)){
    await summary.focus();await summary.press("Enter")
  }
  await page.getByText("从本品牌高级版积分扣除 · 查看账单",{exact:true}).waitFor({timeout:30_000})
  const start=page.getByRole("button",{name:/开始多模型检测/})
  await until(async()=>await start.isEnabled(),"workspace detection button")
  await start.evaluate(element=>element.scrollIntoView({block:"center"}))
  await page.screenshot({path:path.join(evidence,"workspace-zero-wallet-before.png"),fullPage:true})
  const submission=page.waitForResponse(r=>r.url()===origin+"/api/penetration/jobs" && r.request().method()==="POST")
  await start.click()
  const response=await submission;assert.equal(response.status(),202)
  const finished=await waitJob((await response.json()).id,"succeeded")
  await page.getByText(/^疑问句检测完成：/).waitFor({timeout:30_000})
  const resultTimestamp=new Date(finished.result!.generatedAt).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai"})
  await page.getByText(resultTimestamp+" · 本次有效回答统计",{exact:true}).waitFor({timeout:30_000})
  // The completed render closes the configuration panel. Reopen it through
  // its normal keyboard control and verify the next run is ready.
  if(!await summary.locator("..").evaluate(element=>(element as HTMLDetailsElement).open)){
    await summary.focus();await summary.press("Enter")
  }
  await until(async()=>await start.isVisible() && await start.isEnabled()
    && await page.getByRole("button",{name:/停止检测/}).count()===0,"workspace terminal render")
  await balances(++spent)
  await start.evaluate(element=>element.scrollIntoView({block:"center"}))
  await page.screenshot({path:path.join(evidence,"workspace-zero-wallet-after.png"),fullPage:true})
  writeFileSync(path.join(evidence,"workspace-terminal.json"),JSON.stringify({jobId:finished.id,status:finished.status,
    generatedAt:finished.result!.generatedAt,resultTimestamp,startVisible:true,startEnabled:true,stopButtons:0},null,2))
  pass("正常工作台显示品牌扣费来源，普通余额为 0 时可点击发起并完成检测")

  const questionButton=page.getByRole("button",{name:"重新检测：怎样选择校准探针？",exact:true})
  await questionButton.click()
  const rerunDialog=page.getByRole("dialog",{name:"重新检测这条疑问句"})
  await rerunDialog.waitFor()
  await page.screenshot({path:path.join(evidence,"question-rerun-dialog.png"),fullPage:true})
  const questionSubmission=page.waitForResponse(r=>r.url()===origin+"/api/penetration/jobs" && r.request().method()==="POST")
  await rerunDialog.getByRole("button",{name:"开始重测（1 条）"}).click()
  const questionResponse=await questionSubmission;assert.equal(questionResponse.status(),202)
  assert.deepEqual(questionResponse.request().postDataJSON().questions,["怎样选择校准探针？"])
  assert.equal(questionResponse.request().postDataJSON().operation,"question_rerun")
  assert.equal(questionResponse.request().postDataJSON().rerunMode,"compare")
  const uiCompared=await waitJob((await questionResponse.json()).id,"succeeded")
  assert.equal(uiCompared.modelRerun?.decision,"pending")
  assert.equal((await workspaceResult()).generatedAt,finished.result!.generatedAt)
  await page.getByText(/重新检测完成，请确认是否采用/).waitFor({timeout:30_000})
  const adoptQuestion=page.getByRole("button",{name:"用新结果覆盖",exact:true})
  await adoptQuestion.evaluate(element=>element.scrollIntoView({block:"center"}))
  await page.screenshot({path:path.join(evidence,"question-rerun-comparison.png"),fullPage:true})
  await adoptQuestion.click()
  await page.getByText(/已单独重新检测并替换原结果/).waitFor({timeout:30_000})
  await balances(++spent)
  page.once("dialog",dialog=>dialog.accept())
  const undoQuestion=page.getByRole("button",{name:"撤销，恢复原结果",exact:true})
  await undoQuestion.evaluate(element=>element.scrollIntoView({block:"center"}))
  await undoQuestion.click()
  await until(async()=>(await workspaceResult()).generatedAt===finished.result!.generatedAt,"UI question undo")
  await balances()
  await questionButton.click()
  await rerunDialog.getByText("直接覆盖原结果",{exact:true}).click()
  const overwriteSubmission=page.waitForResponse(r=>r.url()===origin+"/api/penetration/jobs" && r.request().method()==="POST")
  await rerunDialog.getByRole("button",{name:"开始重测（1 条）"}).click()
  const overwriteResponse=await overwriteSubmission
  assert.equal(overwriteResponse.request().postDataJSON().rerunMode,"overwrite")
  const uiOverwrite=await waitJob((await overwriteResponse.json()).id,"succeeded")
  assert.equal(uiOverwrite.modelRerun?.decision,"applied")
  await page.getByText(/已单独重新检测并替换原结果/).waitFor({timeout:30_000})
  const overwriteTimestamp=new Date(uiOverwrite.result!.generatedAt).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai"})
  await page.getByText(overwriteTimestamp+" · 本次有效回答统计",{exact:true}).waitFor({timeout:30_000})
  const questionPanel=page.getByText("单题提及率与排名",{exact:true}).locator("..")
  await questionPanel.scrollIntoViewIfNeeded()
  await page.screenshot({path:path.join(evidence,"question-rerun-finished.png"),fullPage:true})
  await balances(++spent)
  await page.setViewportSize({width:390,height:844})
  await questionButton.click()
  await rerunDialog.waitFor()
  assert.ok(await rerunDialog.evaluate(element=>element.getBoundingClientRect().right<=window.innerWidth))
  await page.screenshot({path:path.join(evidence,"question-rerun-mobile.png"),fullPage:true})
  await rerunDialog.getByRole("button",{name:"取消",exact:true}).click()
  await balances()
  await browser.close();browser=undefined
  pass("真实界面单题按钮 → 选择覆盖方式 → 对比 → 采用/撤销 → 自动覆盖全部跑通，移动端弹窗完整显示")


  const oldSubscription=(await getPremiumSubscription(scope))!.id
  writeFileSync("penetration-hold","")
  const renewal=await create({questions:["续期前已完成的槽位","等候续期后退款"]})
  await until(async()=>{const j=await api("/api/penetration/jobs/"+renewal.id,cookie);return j.completedSlots===1},"renewal partial")
  await balances(spent,2)
  await db.query("UPDATE geo_premium_subscriptions SET terms_version='signed-supplement',started_at=statement_timestamp()-interval '2 days',expires_at=statement_timestamp()-interval '1 day' WHERE id=$1",[oldSubscription])
  const renewed=await activatePremiumSubscription({scope,termsVersion:"signed-9300",paidCents:930000,contractRef:"detect-renew",paymentReference:"detect-renew-receipt",verifiedByUserId:"fixture-admin"})
  await api("/api/penetration/jobs/"+renewal.id,cookie,{},[200],"PATCH")
  unlinkSync("penetration-hold");await waitJob(renewal.id,"cancelled")
  const oldBalance=(await db.query("SELECT held,spent FROM geo_premium_balances WHERE subscription_id=$1 AND resource='credits'",[oldSubscription])).rows[0]
  assert.deepEqual(oldBalance,{held:0,spent:++spent})
  assert.deepEqual((await getPremiumSubscription(scope))!.balances.credits,{granted:60000,available:60000,held:0,spent:0,expired:0})
  assert.equal((await db.query("SELECT subscription_id FROM geo_premium_operations WHERE result->>'jobId'=$1",[renewal.id])).rows[0].subscription_id,oldSubscription)
  assert.notEqual(renewed.id,oldSubscription);assert.equal(await getCredits(user.id),0)
  pass("持有旧订阅预占期间续期，成功槽扣款及未用槽退款仍归旧订阅，新 60000 分额度保持完整")

  assert.ok(providerCalls().filter(call=>call.url.endsWith("/generation")).every(call=>call.body.input.messages.length===1 && call.body.input.messages[0].role==="user"))
  const operations=(await db.query("SELECT request_id,action,credits,status,subscription_id,result,job_handed_off FROM geo_premium_operations WHERE owner_user_id=$1 ORDER BY created_at",[user.id])).rows
  assert.ok(operations.every(row=>row.action==="penetrationSlot" && row.status!=="reserved" && (row.job_handed_off || row.status==="released")))
  writeFileSync(path.join(evidence,"results.json"),JSON.stringify({passed,balanceSnapshots,oldBalance,newBalance:(await getPremiumSubscription(scope))!.balances.credits,operations,providerRequests:providerCalls().length},null,2))
}finally{
  if(browser){
    await browser.contexts()[0]?.pages()[0]?.screenshot({path:path.join(evidence,"workspace-final.png"),fullPage:true,timeout:5000}).catch(()=>{})
    await browser.close()
  }
  if(existsSync("penetration-hold"))unlinkSync("penetration-hold")
  if(existsSync("penetration-provider.jsonl"))writeFileSync(path.join(evidence,"provider.jsonl"),readFileSync("penetration-provider.jsonl"))
  if(existsSync("fixture-next.log"))writeFileSync(path.join(evidence,"fixture-next.log"),readFileSync("fixture-next.log"))
  if(next.pid && next.exitCode===null){
    const stopped=once(next,"exit");process.kill(-next.pid,"SIGTERM")
    const force=setTimeout(()=>{try{process.kill(-next.pid!,"SIGKILL")}catch{}},5000)
    try{await stopped}finally{clearTimeout(force)}
  }
  await db.end()
}
process.exit(0)
