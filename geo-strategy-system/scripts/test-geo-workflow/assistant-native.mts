import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { startFixture, save, until } from "./harness.mjs"
import type { AssistantConversation } from "../../src/lib/workspace-assistant/types"

const f = await startFixture()
try {
  const { getPenetrationJob } = await import("../../src/lib/penetration/jobs")
  const { getBackgroundJob } = await import("../../src/lib/background-jobs")
  const { estimateFeatureCredits } = await import("../../src/lib/pricing")
  const { clientId } = f.ordinaryScope
  const user = f.ordinary.id
  const cookie = f.ordinaryCookie
  const endpoint = "/api/workspace-assistant"
  const read = async () => (await f.api(endpoint+"?clientId="+clientId,{cookie})).data.conversation as AssistantConversation
  const post = async (message: string, replyTo?: string, requestId = randomUUID()) =>
    (await f.api(endpoint,{cookie,body:{clientId,message,replyTo,requestId}})).data.conversation as AssistantConversation
  const last = (chat: AssistantConversation) => chat.messages.at(-1)!
  const subject = { subjectType:"brand", subjectName:"隔离探针" }
  const fact = "探针独有已核实的校准码 FIXTURE-SIGNED-4731。"
  await f.adjustCreditsByAdmin({userId:user, operatorUserId:f.admin.id, operationId:randomUUID(), delta:100})
  await f.api("/api/workspace/clients/"+clientId,{cookie,method:"PATCH",body:{force:true,patch:{questions:["如何验收仪器探针？"],
    selectedModels:["qwen"],penetrationSamplesPerQuestion:1,knowledgeBase:{schemaVersion:2,...subject,products:["仪器探针"],assets:[
      {id:"native-article-fact",...subject,kind:"product",title:"采购探针验收校准码",content:fact,status:"verified",evidenceLevel:"primary",tags:["仪器探针","采购","选型","验收","校准码"]}]}}}})
  const credits = () => f.getCredits(user)
  const before = await credits()
  const detectQuote = await post("只测千问上的品牌提及率")
  assert.match(last(detectQuote).text,/通义千问.+1 道问题/u)
  const detectRequest = randomUUID()
  const detection = await post("确认执行",last(detectQuote).id,detectRequest)
  assert.equal(detection.nativeRunning,true)
  const detectId = last(detection).text.match(/pjob_[a-z0-9_-]+/iu)?.[0]
  assert.ok(detectId,last(detection).text)
  const replay = await post("确认执行",last(detectQuote).id,detectRequest)
  assert.equal(last(replay).id,last(detection).id)
  f.startWorker()
  const completed = await until(async () => { const state=await read(); return !state.nativeRunning && state },"automatic detection completion")
  assert.match(last(completed).text,/已完成 1\/1/u)
  assert.match(last(completed).text,/品牌提及率 100\.0%（1\/1）/u)
  const detectionJob=await getPenetrationJob(detectId,user)
  assert.equal(detectionJob?.status,"succeeded")
  const afterDetect=await credits()
  assert.equal(before-afterDetect,estimateFeatureCredits("penetrationSlot"))
  assert.equal((await read()).messages.length,completed.messages.length)
  const noAction = await post("确认执行",last(detectQuote).id)
  assert.equal(noAction.nativeRunning,false)
  assert.equal(afterDetect,await credits())
  const writingQuote=await post("写一篇关于采购探针验收校准码的文章",last(noAction).id)
  await post("开始",last(writingQuote).id)
  const written = await until(async()=>{const chat=await read();assert.notEqual(chat.status,"failed",chat.progress);return chat.status==="idle" && chat.outputs.length===1 && chat},"original saved article")
  const original=written.outputs[0]
  assert.match(original.markdown!,/FIXTURE-SIGNED-4731/u)
  const beforeRewrite=await credits()
  const rewriteQuote=await post("把第一篇改成口语，保留校准码",last(written).id)
  assert.match(last(rewriteQuote).text,/改写《/u)
  const rewriteRequest=randomUUID()
  const rewriting=await post("确认执行",last(rewriteQuote).id,rewriteRequest)
  assert.equal(rewriting.nativeRunning,true)
  const rewriteId=last(rewriting).text.match(/bgjob_[a-z\d_-]+/iu)?.[0]
  assert.ok(rewriteId,last(rewriting).text)
  await post("确认执行",last(rewriteQuote).id,rewriteRequest)
  const revised=await until(async()=>{const chat=await read();return !chat.nativeRunning && chat},"automatic rewrite completion")
  assert.match(last(revised).text,/改写稿已保存/u)
  assert.equal(revised.outputs[0].id,original.id)
  assert.equal(revised.outputs[0].jobId,rewriteId)
  assert.equal(revised.outputs[0].version,2)
  assert.match(revised.outputs[0].markdown!,/咱们.+FIXTURE-SIGNED-4731/u)
  const rewriteJob=await getBackgroundJob(rewriteId,user)
  assert.equal(rewriteJob?.status,"succeeded")
  const afterRewrite=await credits()
  assert.equal(beforeRewrite-afterRewrite,estimateFeatureCredits("articleRewrite"))
  assert.equal((await read()).messages.length,revised.messages.length)
  assert.equal((await post("确认执行",last(rewriteQuote).id,rewriteRequest)).messages.length,revised.messages.length)
  assert.equal(await credits(),afterRewrite)
  const { saveAiCredential, updateAiCredentialHealth, setAiCredentialEnabled } = await import("../../src/lib/ai-credential-store")
  const { DOUBAO_RESEARCH_STABLE_MODEL } = await import("../../src/lib/research/runtime")
  const researchAccount = await saveAiCredential({
    vendor: "doubao", name: "竞品对比隔离测试", accountLabel: "fixture", quotaGroup: "fixture-research",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3", chatPath: "/chat/completions", apiKey: "fixture-only",
    enabled: false, allowedModels: [DOUBAO_RESEARCH_STABLE_MODEL], allowedModules: ["research"],
    declaredCapabilities: ["chat", "json", "long_text"],
  }, f.admin.id)
  await updateAiCredentialHealth(researchAccount.id, { status: "healthy", verifiedCapabilities: ["chat", "json", "long_text"] })
  await setAiCredentialEnabled(researchAccount.id, true, f.admin.id)

  const strategies = []
  for (const check of [
    { kind: "competitorCompare", command: "对比竞品校准仪器乙", quoted: /校准仪器乙/u, result: /校准仪器乙.+随箱校准记录/u,
      feature: "competitorCompareUnit" },
    { kind: "keywordStrategy", command: "基于企业资料生成关键词策略", quoted: /生成关键词策略/u, result: /随箱记录0类0/u,
      feature: "keywordStrategyGenerate" },
  ] as const) {
    const openingBalance = await credits()
    const proposal = last(await post(check.command))
    assert.match(proposal.text, check.quoted)
    const expectedPrice = estimateFeatureCredits(check.feature)
    assert.ok(proposal.text.includes(`预计 ${expectedPrice} 积分`), proposal.text)
    const confirmation = randomUUID()
    const accepted = await post("确认执行", proposal.id, confirmation)
    assert.equal(accepted.nativeRunning, true, last(accepted).text)
    const jobId = last(accepted).text.match(/bgjob_[a-z\d_-]+/iu)?.[0]
    assert.ok(jobId, last(accepted).text)
    const result = await until(async () => {
      const chat = await read()
      return !chat.nativeRunning && chat
    }, check.kind + " returned to conversation")
    const job = await getBackgroundJob(jobId, user)
    assert.equal(job?.status, "succeeded", job?.error || last(result).text)
    assert.equal(job.kind, check.kind)
    assert.equal(job.clientId, clientId)
    assert.match(last(result).text, check.result)
    if (check.kind === "competitorCompare") assert.match(last(result).text, /https:\/\/198\.18\.0\./u)
    const settledCredits = openingBalance - await credits()
    assert.equal(settledCredits, expectedPrice)
    assert.equal((await post("确认执行", proposal.id, confirmation)).messages.length, result.messages.length)
    assert.equal(await credits(), openingBalance - settledCredits)
    strategies.push({ kind: check.kind, jobId, credits: settledCredits, receipt: last(result).text })
  }
  const events=(await readFile("workflow-provider.jsonl","utf8")).trim().split("\n").map(line=>JSON.parse(line))
  assert.equal(events.filter(e=>e.name==="penetration-sample").length,1)
  assert.equal(events.filter(e=>e.name==="assistant-native-rewrite").length,1)
  assert.equal(events.filter(e=>e.name==="assistant-native-comparison").length,1)
  await save("assistant-native",{detection:{jobId:detectId,history:detectionJob.historyRecordId,receipt:last(completed).text,credits:before-afterDetect},
    rewrite:{jobId:rewriteId,articleId:original.id,version:2,credits:beforeRewrite-afterRewrite},strategies,replayedExtraCredits:0,duplicateFinalMessages:0})
  console.log("PASS detection, rewrite, competitor comparison and keyword strategy via isolated Next + worker, with automatic receipts and matching charges")
} catch (error) { console.error(error); process.exitCode = 1 } finally { await f.cleanup() }
// startFixture owns this subprocess and its application connection pools.
process.exit(process.exitCode || 0)
