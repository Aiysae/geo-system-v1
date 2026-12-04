// bash scripts/test-premium-journey.sh --billing
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { Pool } from "pg"
import type { JourneyHttp } from "../test-premium-journey/journey.mjs"

export async function verifyBilling(api: JourneyHttp, db: Pool, origin: string) {
  const { createUser } = await import("../../src/lib/auth")
  const { getCredits, adjustCreditsByAdmin } = await import("../../src/lib/credits")
  const { listCreditLedgerForUser } = await import("../../src/lib/credit-ledger")
  const password = "FixtureBilling42"
  const [admin, owner, other] = await Promise.all(["operator", "owner", "other"].map(name =>
    createUser({ email: name + "@fixture.invalid", password })))
  const [adminCookie, own, foreign] = await Promise.all([admin, owner, other].map(async user =>
    (await api("/api/auth/sign-in", { body: { email: user.email, password } })).cookie))
  const brand = "signed-content", sister = "unsigned-content"
  const topic = "采购探针校准码"
  for (const [cookie, id] of [[own, brand], [own, sister], [foreign, sister]]) {
    await api("/api/workspace/clients", { cookie, statuses: [201], body: { client: {
      id, name: "测试探针", ourBrand: "测试探针", industry: "仪器", knowledgeBase: { assets: [{id:"verified-probe",
        kind:"product", title:"探针校准码", content:"探针独有已核实的校准码 FIXTURE-SIGNED-4731。", status:"verified", evidenceLevel:"primary"}] },
    } } })
  }
  await adjustCreditsByAdmin({ userId: owner.id, operatorUserId: admin.id, operationId: randomUUID(), delta: -await getCredits(owner.id) })
  await api("/api/admin/premium/activations", { cookie: adminCookie, body: { ownerUserId: owner.id,
    clientId: brand, contractRef:"test-BILL", paymentReference:"test-BILL-R", termsVersion:"signed-9300",paidCents:930000,confirmed:true } })
  const journal = await listCreditLedgerForUser(owner.id)
  const sub = async () => (await api("/api/account/premium/" + brand, { cookie: own })).data.subscription
  async function wallet(spent: number) {
    assert.deepEqual((await sub()).balances.credits,{granted:60000, available:60000-spent, held:0, spent, expired:0})
    assert.equal(await getCredits(owner.id),0)
    assert.deepEqual(await listCreditLedgerForUser(owner.id),journal)
  }
  async function waitJob(path: string, cookie: string, expected: string) {
    const until = Date.now()+120_000
    while (true) {
      const job = (await api(path,{cookie})).data
      if (!["queued","running"].includes(job.status)) { assert.equal(job.status,expected,JSON.stringify(job).slice(0,550)); return job }
      assert.ok(Date.now()<until,"job timeout " + path)
      await delay(200)
    }
  }
  const task = (kind: string, payload: unknown, key: string, cookie: string, clientId: string, statuses: number[]) =>
    api("/api/background-jobs",{cookie,body:{kind,clientId,requestId:key,payload},statuses})
  let spent=0
  async function complete(kind: string, payload: Record<string, unknown>, cost: number) {
    const key=randomUUID()
    await task(kind,payload,key,foreign,brand,[403])
    await task(kind,payload,key,own,sister,[payload.clientId ? 409 : 403])
    const created=await task(kind,payload,key,own,brand,[202])
    const result=await waitJob("/api/background-jobs/"+created.data.id,own,"succeeded")
    assert.equal((await task(kind,payload,key,own,brand,[200])).data.id,created.data.id)
    await task(kind,{...payload,changed:true},key,own,brand,[409])
    await wallet(spent+=cost)
    return result.result
  }
  await wallet(0)
  const workspaceResponse=await fetch(origin+"/workspace?clientId="+brand+"&module=keyword",{
    headers:{cookie:own},redirect:"manual",signal:AbortSignal.timeout(90_000),
  })
  assert.equal(workspaceResponse.status,200,"workspace must compile with the browser PDF worker")
  assert.match(await workspaceResponse.text(),/<title>势途 GEO 工作台<\/title>/)
  console.log("PASS normal /workspace returns HTTP 200 with the browser PDF worker bundled.")
  const extracted = await complete("keywordExtract",{projectInfo:{project_name:"隔离探针",industry:"仪器",product_description:"随箱校准记录"},files:[]},2)
  assert.equal(extracted.project_name, "隔离探针")
  assert.ok((await complete("keywordAdvantages",{profile:extracted},2)).advantages.length)
  const strategy = await complete("keywordStrategy",{profile:extracted},5)
  assert.ok(strategy.keyword_research.search_executed && strategy.keyword_research.sources.length)
  assert.ok((await complete("keywordWebsitePrompt",{plan:strategy},3)).prompt)
  const titles = await complete("keywordTitles",{topic,brandName:"伪造品牌",knowledgeContext:"伪造证据"},5)
  assert.equal(titles.titles.length,5)
  const logs = () => readFileSync("billing-provider.jsonl","utf8").trim().split("\n").map(line=>JSON.parse(line))
  const titleInputs=logs().filter(call=>call.name==="titles")
  assert.equal(titleInputs.length,1)
  assert.match(titleInputs[0].user,/FIXTURE-SIGNED-4731/)
  assert.doesNotMatch(titleInputs[0].user,/伪造品牌|伪造证据/)
  const ordinary = await getCredits(other.id)
  const regularKey = randomUUID()
  const regular = await task("keywordTitles",{ topic }, regularKey, foreign, sister, [202])
  await waitJob("/api/background-jobs/"+regular.data.id,foreign,"succeeded")
  await task("keywordTitles",{topic},regularKey,foreign,sister,[200])
  assert.equal(await getCredits(other.id),ordinary-5)
  await wallet(spent)
  const fail = await task("keywordTitles",{ topic:"格式故障" },randomUUID(),own,brand,[202])
  await waitJob("/api/background-jobs/"+fail.data.id,own,"failed")
  await wallet(spent)
  const key=randomUUID()
  const questionBody={clientId:brand,requestId:key,strategy,totalCount:2,allocationOverrides:[{category:"core_keywords",count:2,keywords:["探针验收"]}],
    questionModelProvider:"qwen",questionModel:"qwen-plus",coreKeywords:["探针验收"],customKeywords:[],categoryConfig:{}}
  const questions=(body:typeof questionBody,cookie:string,statuses:number[])=>api("/api/geo-strategy/question-jobs",{body,cookie,statuses})
  await questions(questionBody,foreign,[403])
  await questions({...questionBody,clientId:sister},own,[403])
  const generated=await questions(questionBody,own,[202])
  const qjob=await waitJob("/api/geo-strategy/question-jobs/"+generated.data.id,own,"succeeded")
  assert.equal(qjob.completedCount,1,JSON.stringify(qjob.questions))
  assert.equal((await questions(questionBody,own,[202])).data.id,generated.data.id)
  await questions({...questionBody,coreKeywords:["不同资料"]},own,[409])
  await questions({...questionBody,clientId:sister},own,[409])
  await wallet(++spent)
  assert.equal((await db.query("SELECT credits FROM geo_premium_operations WHERE action='keywordQuestionUnit' AND status='settled'")).rows[0].credits,1)
  console.log("PASS authorized workspace keyword extraction 2, advantages 2, strategy 5, website prompt 3, titles 5, ask for 2 questions/deliver 1/deduct 1. Same-input retries keep the receipt; failures and other brands never charge the signed wallet. Ordinary titles use 5 ordinary credits.")

  async function providerStarted(name: string, before: number) {
    const deadline=Date.now()+90_000
    while (logs().filter(call=>call.name===name).length<=before) {
      assert.ok(Date.now()<deadline,"provider gate timeout: "+name)
      await delay(100)
    }
  }
  const cancelKey=randomUUID()
  const cancelBody={...questionBody,requestId:cancelKey,coreKeywords:["中断验收"],allocationOverrides:[{category:"core_keywords",count:2,keywords:["中断验收"]}]}
  const questionCalls=logs().filter(call=>call.name==="questions").length
  writeFileSync("billing-hold-questions","hold")
  let cancelId=""
  let questionHeld: unknown
  let questionCallsAtGate=0
  try {
    cancelId=(await questions(cancelBody,own,[202])).data.id
    await providerStarted("questions",questionCalls)
    questionHeld=(await sub()).balances.credits
    assert.deepEqual(questionHeld,{granted:60000,available:60000-spent-2,held:2,spent,expired:0})
    assert.equal((await questions(cancelBody,own,[202])).data.id,cancelId)
    questionCallsAtGate=logs().filter(call=>call.name==="questions").length-questionCalls
    const cancelled=(await api("/api/geo-strategy/question-jobs/"+cancelId,{cookie:own,method:"PATCH"})).data
    assert.equal(cancelled.status,"cancelled")
    await wallet(spent)
  } finally { unlinkSync("billing-hold-questions") }
  await waitJob("/api/geo-strategy/question-jobs/"+cancelId,own,"cancelled")
  assert.equal((await questions(cancelBody,own,[202])).data.id,cancelId)
  const cancelledReceipt=(await db.query("SELECT status,credits FROM geo_premium_operations WHERE request_id=$1 AND action='keywordQuestionUnit'",[cancelKey])).rows
  assert.deepEqual(cancelledReceipt,[{status:"released",credits:2}])
  await wallet(spent)
  saveReport("question-cancellation",{requested:2,delivered:0,held:questionHeld,after:(await sub()).balances.credits,receipt:cancelledReceipt,providerCallsAtGate:questionCallsAtGate,replayJobId:cancelId})
  const failedQuestionKey=randomUUID()
  const failedQuestionBody={...questionBody,requestId:failedQuestionKey,coreKeywords:["疑问句故障"],allocationOverrides:[{category:"core_keywords",count:2,keywords:["疑问句故障"]}]}
  const failedQuestion=(await questions(failedQuestionBody,own,[202])).data
  await waitJob("/api/geo-strategy/question-jobs/"+failedQuestion.id,own,"failed")
  assert.equal((await questions(failedQuestionBody,own,[202])).data.id,failedQuestion.id)
  const failedQuestionReceipt=(await db.query("SELECT status,credits FROM geo_premium_operations WHERE request_id=$1 AND action='keywordQuestionUnit'",[failedQuestionKey])).rows
  assert.deepEqual(failedQuestionReceipt,[{status:"released",credits:2}])
  await wallet(spent)
  saveReport("question-failure",{requested:2,delivered:0,after:(await sub()).balances.credits,receipt:failedQuestionReceipt})
  console.log("PASS question interruption and provider failure each release 2 signed credits; cancelled/failed replay returns the same job, ordinary wallet stays zero.")

  const articlePayload={clientId:brand,clientName:"测试探针",brandName:"测试探针",business:"仪器交付",region:"本地",
    coreQuestion:"采购探针校准码时怎样核验随箱记录？",promptKey:"pitfallGuide",modelProvider:"qwen",model:"qwen-plus"}
  const articleKey=randomUUID(),articleBefore=logs().filter(call=>call.name==="article-draft").length
  writeFileSync("billing-hold-article","hold")
  let articleId=""
  let articleHeld: unknown
  try {
    articleId=(await task("articleGeneration",articlePayload,articleKey,own,brand,[202])).data.id
    await providerStarted("article-draft",articleBefore)
    const copies=await Promise.all([task("articleGeneration",articlePayload,articleKey,own,brand,[200]),task("articleGeneration",articlePayload,articleKey,own,brand,[200])])
    assert.ok(copies.every(copy=>copy.data.id===articleId))
    articleHeld=(await sub()).balances.credits
    assert.deepEqual(articleHeld,{granted:60000,available:60000-spent-5,held:5,spent,expired:0})
    assert.equal(logs().filter(call=>call.name==="article-draft").length,articleBefore+1)
  } finally { unlinkSync("billing-hold-article") }
  const article=await waitJob("/api/background-jobs/"+articleId,own,"succeeded")
  assert.match(article.result.article,/FIXTURE-SIGNED-4731/)
  assert.equal(article.result.generationDisposition,"passed",JSON.stringify(article.result.qualityAudit))
  assert.ok(article.outputRecordId)
  const storedArticle=(await api("/api/system-outputs/"+article.outputRecordId,{cookie:own})).data
  assert.equal(storedArticle.result.article,article.result.article)
  await task("articleGeneration",articlePayload,articleKey,own,brand,[200])
  await task("articleGeneration",{...articlePayload,coreQuestion:"同号换稿"},articleKey,own,brand,[409])
  assert.equal(logs().filter(call=>call.name==="article-draft").length,articleBefore+1)
  await wallet(spent+=5)
  const failedArticleKey=randomUUID()
  const failedArticlePayload={...articlePayload,coreQuestion:"出稿故障样本如何核验？"}
  const failedArticle=(await task("articleGeneration",failedArticlePayload,failedArticleKey,own,brand,[202])).data
  await waitJob("/api/background-jobs/"+failedArticle.id,own,"failed")
  await task("articleGeneration",failedArticlePayload,failedArticleKey,own,brand,[200])
  const failedArticleReceipt=(await db.query("SELECT status,credits FROM geo_premium_operations WHERE request_id=$1 AND action='articlePitfallGuide'",[failedArticleKey])).rows
  assert.deepEqual(failedArticleReceipt,[{status:"released",credits:5}])
  await wallet(spent)
  saveReport("article-generation",{held:articleHeld,after:(await sub()).balances.credits,outputId:article.outputRecordId,article:article.result.article,quality:article.result.qualityAudit,successfulDraftCalls:1,failedReceipt:failedArticleReceipt})
  console.log("PASS article uses reviewed brand fact, stores the current output, settles 5 once despite concurrent replay; failed article releases 5 and repeated failure is free.")

  // Exercise the new method route through real local HTTP, storage and premium ledger.
  const methodSelection = { routingVersion: "method-v1", mode: "manual", articleFormat: "auto", targetPlatform: "officialSite", brandLayout: "auto", titleStrategy: "auto" }
  const methodRuns: unknown[] = []
  for (const [methodKey, promptKey, cost] of [
    ["problemSolution", "pitfallGuide", 5],
    ["primaryEvidence", "credentialsAnalysis", 8],
    ["evidenceStory", "clientCaseStudy", 8],
    ["explainer", "mediaIndustryAnalysis", 8],
    ["industryWhitepaper", "industryRankingReport", 8],
    ["entityKnowledge", "mediaIndustryAnalysis", 8],
    ["recommendationComparison", "topBrandRanking", 8],
  ] as const) {
    const result = await complete("articleGeneration", {
      ...articlePayload, promptKey, outputKind: "article", methodology: { ...methodSelection, methodKey },
    }, cost)
    assert.equal(result.outputKind, "article")
    assert.equal(result.methodologyTrace.methodKey, methodKey, "Legacy price key must not replace a chosen method")
    assert.match(result.methodologyTrace.methodVersion, /^laohu-original-/)
    assert.equal(result.qualityAudit.repaired, false)
    assert.equal(result.qualityAudit.semanticJudgeModel, undefined)
    assert.ok(result.methodologyTrace.sourceReferences.length > 0)
    assert.equal(result.methodologyTrace.targetPlatform, "officialSite")
    assert.equal(result.lineage.outputKind, "article")
    assert.match(result.article, /FIXTURE-SIGNED-4731/)
    assert.doesNotMatch(result.article, /木点点|RERA|源木匠心/)
    methodRuns.push({ methodKey, promptKey, cost, trace: result.methodologyTrace, disposition: result.generationDisposition })
  }
  for (const [coreQuestion, methodKey] of [["探针校准是什么？", "explainer"], ["测试探针这家公司做什么？", "entityKnowledge"]]) {
    const result = await complete("articleGeneration", {
      ...articlePayload, promptKey: "mediaIndustryAnalysis", coreQuestion,
      methodology: { ...methodSelection, mode: "auto" },
    }, 8)
    assert.equal(result.methodologyTrace.methodKey, methodKey, "Automatic concept and brand questions must stay separate")
    methodRuns.push({ automatic: true, coreQuestion, methodKey, cost: 8, trace: result.methodologyTrace })
  }
  saveReport("article-seven-methods", { runs: methodRuns, after: (await sub()).balances.credits, ordinary: await getCredits(owner.id) })
  console.log("PASS seven method routes and automatic concept/brand routing retain the selected method, customer facts and existing 5/8 pricing; repeated requests remain free.")

  const stalePrice = await complete("articleGeneration", {
    ...articlePayload, promptKey: "pitfallGuide", methodology: { ...methodSelection, methodKey: "explainer" },
  }, 8)
  assert.equal(stalePrice.promptKey, "mediaIndustryAnalysis")
  assert.equal(stalePrice.methodologyTrace.methodKey, "explainer")
  const automaticAnswer = await complete("articleGeneration", {
    ...articlePayload, promptKey: "thirdPartyObservation", methodology: { ...methodSelection, mode: "auto" },
  }, 5)
  assert.equal(automaticAnswer.promptKey, "pitfallGuide")
  assert.equal(automaticAnswer.methodologyTrace.methodKey, "problemSolution")
  saveReport("article-method-pricing", { staleCheaperKey: { requested: "pitfallGuide", resolved: stalePrice.promptKey, charge: 8 },
    automaticAnswer: { requested: "thirdPartyObservation", resolved: automaticAnswer.promptKey, charge: 5 }, after: (await sub()).balances.credits })

  const beforeInvalid = Number((await db.query("SELECT count(*) AS n FROM geo_premium_operations")).rows[0].n)
  const providerBeforeInvalid = logs().length
  for (const outputKind of ["imageText", "video", "future", "videoScript"]) {
    const invalid = { ...articlePayload, outputKind, methodology: { ...methodSelection, methodKey: "problemSolution" } }
    await task("articleGeneration", invalid, randomUUID(), own, brand, [400])
    await api("/api/article-generation", { cookie: own, body: { ...invalid, requestId: randomUUID() }, statuses: [400] })
    await api("/api/article-generation/batches", { cookie: own, body: {
      clientId: brand, requestId: randomUUID(), count: 2, topicMode: "questions", basePayload: invalid,
      questionTasks: [{ question: "探针校准是什么？" }, { question: "测试探针做什么？" }],
    }, statuses: [400] })
  }
  assert.equal(Number((await db.query("SELECT count(*) AS n FROM geo_premium_operations")).rows[0].n), beforeInvalid)
  assert.equal(logs().length, providerBeforeInvalid)
  await wallet(spent)
  saveReport("article-output-preflight", { rejectedForms: ["imageText", "video", "future", "videoScript mismatch"], routes: ["background-jobs", "article-generation", "article-generation/batches"], newReservations: 0, modelCalls: 0 })

  const methodCancelKey = randomUUID()
  const methodCancelPayload = { ...articlePayload, promptKey: "mediaIndustryAnalysis", methodology: { ...methodSelection, methodKey: "explainer" } }
  const methodCancelCalls = logs().filter(call => call.name === "article-draft").length
  writeFileSync("billing-hold-article", "hold")
  let methodCancelId = ""
  try {
    methodCancelId = (await task("articleGeneration", methodCancelPayload, methodCancelKey, own, brand, [202])).data.id
    await providerStarted("article-draft", methodCancelCalls)
    assert.equal((await sub()).balances.credits.held, 8)
    await api("/api/background-jobs/" + methodCancelId, { cookie: own, method: "PATCH" })
    await waitJob("/api/background-jobs/" + methodCancelId, own, "cancelled")
    await wallet(spent)
  } finally { unlinkSync("billing-hold-article") }
  assert.equal((await task("articleGeneration", methodCancelPayload, methodCancelKey, own, brand, [200])).data.id, methodCancelId)
  const methodCancelReceipt = (await db.query("SELECT status,credits FROM geo_premium_operations WHERE request_id=$1", [methodCancelKey])).rows
  assert.deepEqual(methodCancelReceipt, [{ status: "released", credits: 8 }])
  await wallet(spent)
  saveReport("article-method-cancellation", { receipt: methodCancelReceipt, after: (await sub()).balances.credits, ordinary: 0, replayJobId: methodCancelId })
  console.log("PASS unopened output media are rejected before reserving credits; interrupted method-v1 article refunds all 8 points and replay retains the cancelled job.")

  const methodBatchInput = {
    clientId: brand, requestId: randomUUID(), count: 2, topicMode: "questions", similarityRetry: false,
    basePayload: { ...articlePayload, promptKey: "mediaIndustryAnalysis", methodology: { ...methodSelection, mode: "auto" } },
    questionTasks: [
      { question: "探针校准是什么？", methodKey: "explainer", promptKey: "mediaIndustryAnalysis" },
      { question: "测试探针品牌介绍出稿故障？", methodKey: "entityKnowledge", promptKey: "mediaIndustryAnalysis" },
    ],
  }
  const batchBeforeIds = new Set((await db.query("SELECT id FROM geo_premium_operations")).rows.map(row => row.id))
  const methodBatch = (await api("/api/article-generation/batches", { cookie: own, body: methodBatchInput, statuses: [202] })).data
  const batchUntil = Date.now() + 150_000
  let methodBatchDone = methodBatch
  while (["preparing", "queued", "running"].includes(methodBatchDone.status)) {
    assert.ok(Date.now() < batchUntil, "method batch timeout")
    await delay(200)
    methodBatchDone = (await api("/api/article-generation/batches/" + methodBatch.id, { cookie: own })).data
  }
  assert.equal(methodBatchDone.status, "partial")
  assert.equal(methodBatchDone.completedCount, 1)
  assert.equal(methodBatchDone.failedCount, 1)
  assert.deepEqual(methodBatchDone.items.map((item: { methodKey: string }) => item.methodKey), ["explainer", "entityKnowledge"])
  assert.deepEqual(methodBatchDone.items.map((item: { promptTitle: string }) => item.promptTitle), ["知识科普", "品牌介绍"])
  assert.equal(methodBatchDone.promptTitle, "多方向文章")
  assert.equal(methodBatchDone.items[0].methodologyTrace.methodKey, "explainer")
  assert.equal(methodBatchDone.items[0].outputKind, "article")
  await wallet(spent += 8)
  assert.equal((await api("/api/article-generation/batches", { cookie: own, body: methodBatchInput })).data.id, methodBatch.id)
  await wallet(spent)
  const batchReceipts = (await db.query("SELECT id,action,status,credits FROM geo_premium_operations")).rows.filter(row => !batchBeforeIds.has(row.id))
  assert.deepEqual(batchReceipts.map(row => [row.status, row.credits]).sort(), [["released", 8], ["settled", 8]])
  saveReport("article-method-batch-partial", { batch: methodBatchDone, receipts: batchReceipts, netCharge: 8, after: (await sub()).balances.credits, ordinary: 0 })
  console.log("PASS method batch keeps distinct explainer/entity routes; one delivered article costs 8, one failed article returns 8, duplicate batch creates no extra charge.")

  const { saveAiCredential, updateAiCredentialHealth, setAiCredentialEnabled } = await import("../../src/lib/ai-credential-store")
  const { DOUBAO_RESEARCH_STABLE_MODEL } = await import("../../src/lib/research/runtime")
  const credential = await saveAiCredential({
    vendor: "doubao", name:"隔离研究通道", accountLabel:"fixture", quotaGroup:"fixture-research",
    baseUrl:"https://ark.cn-beijing.volces.com/api/v3", chatPath:"/chat/completions", apiKey:"fixture-only",
    enabled:false, maxConcurrency:2, quotaGroupMaxConcurrency:2, allowedModels:[DOUBAO_RESEARCH_STABLE_MODEL],
    allowedModules:["research"], declaredCapabilities:["chat","json","long_text"],
  },admin.id)
  await updateAiCredentialHealth(credential.id,{status:"healthy",verifiedCapabilities:["chat","json","long_text"],consecutiveFailures:0})
  await setAiCredentialEnabled(credential.id,true,admin.id)

  async function history(module: string, kind: string, expected: unknown) {
    const records = (await api(`/api/system-outputs?clientId=${brand}&module=${module}&kind=${kind}`,{cookie:own})).data.items
    for (const item of records) {
      const path = "/api/system-outputs/"+item.id
      const first = (await api(path,{cookie:own})).data
      if (first.result?.generatedAt !== (expected as {generatedAt?:string})?.generatedAt) continue
      assert.equal(first.kind,kind)
      assert.equal(first.status,"succeeded")
      assert.deepEqual(first.result,expected)
      assert.deepEqual((await api(path,{cookie:own})).data,first)
      await api(path,{cookie:foreign,statuses:[403]})
      await wallet(spent)
      return first
    }
    assert.fail("missing completed history: "+kind)
  }
  const titleHistory=await history("keyword","keyword_titles",titles)
  assert.equal(titleHistory.request.topic,topic)
  assert.doesNotMatch(JSON.stringify(titleHistory),/FIXTURE-SIGNED-4731/)
  const project={ourBrand:"隔离探针",industry:"仪器",website:"https://198.18.0.21",sourceMode:"manual"}
  function saveReport(name: string, record: unknown) {
    if (process.env.PREMIUM_FIXTURE_EVIDENCE) writeFileSync(join(process.env.PREMIUM_FIXTURE_EVIDENCE,name+".json"),JSON.stringify(record,null,2))
  }
  for (const [mode,cost] of [["ai",8],["hypothesis",5]] as const) {
    const report = await complete("research",{...project,mode,...(mode==="hypothesis"?{hypothesis:"采购方能按型号核对验收依据"}:{})},cost)
    assert.equal(report.mode,mode)
    assert.match(report.executiveSummary,/校准档案/)
    assert.ok(report.evidenceAudit.passed && report.evidenceAudit.validSourceCount>=4 && report.evidenceAudit.uniqueDomainCount>=2)
    assert.ok(report.sources.every((s:{excerpt:string})=>s.excerpt.includes("F-BILL-")))
    assert.ok(report.evidenceReferences.length>=10 && report.contentBlueprints.length>=2)
    const calls = logs().length
    const entry=await history("research","independent_research",report)
    assert.equal(entry.summary.primaryMetricValue,"5 项")
    saveReport("research-"+mode,entry)
    assert.equal(logs().length,calls,"reading a research report must not call providers")
    console.log(`PASS research ${mode} history: ${report.sources.length} verified fixture pages across ${report.evidenceAudit.uniqueDomainCount} hosts, ${report.dimensions.length} dimensions, charged ${cost} once, owner reread twice, other account refused.`)
  }
  const diagnosis = await complete("diagnosis",project,1)
  assert.match(diagnosis.audit.aiSummary.executiveSummary,/隔离探针站点/)
  assert.equal(typeof diagnosis.gemScore,"number")
  assert.ok(diagnosis.audit.pages.some((p:{title:string})=>p.title?.includes("校准资料中心")))
  assert.notEqual(diagnosis.audit.aiSummary.generatedBy,"rules")
  const calls=logs()
  assert.equal(calls.filter(c=>c.name==="diagnosis").length,1)
  assert.equal(calls.filter(c=>c.name==="research-analysis").length,2)
  assert.equal(calls.filter(c=>c.name==="research-strategy").length,2)
  const entry=await history("diagnosis","website_diagnosis",diagnosis)
  assert.equal(entry.summary.primaryMetricValue,diagnosis.gemScore+"/100")
  saveReport("website-diagnosis",entry)
  assert.equal(logs().length,calls.length)
  console.log(`PASS website diagnosis history: ${diagnosis.audit.pages.length} collected pages, score ${diagnosis.gemScore}/100, ${diagnosis.audit.aiSummary.generatedBy} summary, charged 1 once, no provider calls on reread. Contract credits remaining ${60000-spent}, ordinary credits zero.`)

  const snapshots: unknown[]=[]
  async function snapshot(step:string) {
    const premium=(await sub()).balances.credits
    const normal=await getCredits(owner.id)
    snapshots.push({step,normal,premium})
    saveReport("knowledge-import-balances",snapshots)
    return premium
  }
  const ordinaryImportStart=await getCredits(other.id)
  const importCalls=()=>logs().filter(c=>c.name==="extract")
  const beforeLimits=importCalls().length
  const operationsBefore=Number((await db.query("SELECT count(*) AS n FROM geo_premium_operations")).rows[0].n)
  const pdfObjects=[
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids ["+Array.from({length:81},(_,i)=>(i+3)+" 0 R").join(" ")+"] /Count 81 >>",
    ...Array.from({length:81},()=>"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>"),
  ]
  let pdf="%PDF-1.4\n"
  const offsets:number[]=[]
  pdfObjects.forEach((o,i)=>{offsets.push(Buffer.byteLength(pdf));pdf+=(i+1)+" 0 obj\n"+o+"\nendobj\n"})
  const xref=Buffer.byteLength(pdf)
  pdf+="xref\n0 "+(offsets.length+1)+"\n0000000000 65535 f \n"+offsets.map(o=>String(o).padStart(10,"0")+" 00000 n \n").join("")
    +"trailer\n<< /Size "+(offsets.length+1)+" /Root 1 0 R >>\nstartxref\n"+xref+"\n%%EOF"
  type UploadFile={name:string;body:Uint8Array|string;type:string}
  const upload=(files:UploadFile[],key:string,cookie=own,clientId=brand,statuses=[202])=>{
    const form=new FormData()
    form.set("requestId",key);form.set("clientId",clientId)
    for (const file of files) form.append("files",new Blob([typeof file.body==="string"?file.body:new Uint8Array(file.body)],{type:file.type}),file.name)
    return api("/api/knowledge-base/imports",{cookie,body:form,statuses})
  }
  for (const file of [{name:"81-pages.pdf",body:pdf,type:"application/pdf"},{name:"90001-chars.txt",body:"X".repeat(90001),type:"text/plain"}]) {
    const refused=await upload([file],randomUUID(),own,brand,[400])
    assert.match(refused.data.error,/拆分后再导入/)
    await wallet(spent)
    await snapshot("拒绝 "+file.name)
    await upload([file],randomUUID(),foreign,sister,[400])
    assert.equal(await getCredits(other.id),ordinaryImportStart)
  }
  assert.equal(importCalls().length,beforeLimits)
  assert.equal(Number((await db.query("SELECT count(*) AS n FROM geo_premium_operations")).rows[0].n),operationsBefore)
  console.log("PASS actual multipart 81-page PDF and 90,001-character file rejected before reservation, both wallets unchanged, held 0, no new operations or model calls.")
  async function importDone(id:string,cookie:string,clientId:string,status:string) {
    const until=Date.now()+90_000
    for (;;) {
      const record=(await api(`/api/knowledge-base/imports/${id}?clientId=${clientId}`,{cookie})).data.import
      if (!["queued","extracting"].includes(record.status)) {assert.equal(record.status,status,record.error);return record}
      assert.ok(Date.now()<until,"import timeout")
      await delay(100)
    }
  }
  const sharp=(await import("sharp")).default
  const png=await sharp({create:{width:12,height:12,channels:3,background:"#197f80"}}).png().toBuffer()
  const photo:UploadFile={name:"校准图片.png",body:png,type:"image/png"}
  const textFile:UploadFile={name:"图片配套说明.txt",body:"合成探针资料，仅验证图片与文字处理。",type:"text/plain"}
  for (const [label,files] of [["纯图",[photo]],["图文混合",[photo,textFile]]] as const) {
    const key=randomUUID(),before=importCalls().length
    writeFileSync("billing-hold-extract","hold")
    let id:string
    try {
      const created=await upload([...files],key)
      id=created.data.import.id
      assert.deepEqual(await snapshot(label+" 无视觉配置，已预占"),{granted:60000,available:60000-spent-2,held:2,spent,expired:0})
    } finally { unlinkSync("billing-hold-extract") }
    const failed=await importDone(id!,own,brand,"failed")
    assert.match(failed.error,/视觉识别服务/)
    const receipt=(await db.query("SELECT status,credits FROM geo_premium_operations WHERE request_id=$1 AND action='knowledge_import'",[key])).rows[0]
    assert.deepEqual(receipt,{status:"released",credits:2})
    await wallet(spent)
    await snapshot(label+" 无视觉配置，预占已退还")
    assert.equal((await upload([...files],key,own,brand,[200])).data.import.id,id!)
    assert.equal(importCalls().length,before)
    const ordinaryKey=randomUUID()
    writeFileSync("billing-hold-extract","hold")
    let normalId:string
    try {
      normalId=(await upload([...files],ordinaryKey,foreign,sister)).data.import.id
      assert.equal(await getCredits(other.id),ordinaryImportStart-2)
    } finally { unlinkSync("billing-hold-extract") }
    await importDone(normalId!,foreign,sister,"failed")
    assert.equal(await getCredits(other.id),ordinaryImportStart)
    assert.equal(importCalls().length,before)
    console.log(`PASS ${label}: no vision credential, signed hold 2 → released 2, ordinary wallet -2 → full refund, same upload returns original failure, zero provider calls.`)
  }

  const audience="大型医院的设备采购负责人，重视校准记录的批次追溯。"
  const audienceFile:UploadFile={name:"用户画像.txt",body:"画像回归资料\n"+audience,type:"text/plain"}
  const audienceId=(await upload([audienceFile],randomUUID(),foreign,sister)).data.import.id
  const reviewed=await importDone(audienceId,foreign,sister,"review")
  assert.equal(reviewed.candidates.length,1)
  const candidate=reviewed.candidates[0]
  assert.deepEqual([candidate.kind,candidate.title,candidate.content,candidate.sourceFileName],["other","用户画像",audience,audienceFile.name])
  const commitPath=`/api/knowledge-base/imports/${audienceId}/commit?clientId=${sister}`
  const body={candidates:[{id:candidate.id,selected:true}]}
  assert.equal((await api(commitPath,{cookie:foreign,body})).data.addedCount,1)
  assert.equal((await api(commitPath,{cookie:foreign,body})).data.addedCount,0)
  const workspace=(await api(`/api/workspace/clients/${sister}?sections=knowledgeBase`,{cookie:foreign})).data.snapshot
  const kb=workspace.sections.knowledgeBase.knowledgeBase
  const asset=kb.assets.find((a:{title:string})=>a.title==="用户画像")
  assert.deepEqual([asset.content,asset.status,asset.sourceFileName,asset.importJobId],[audience,"reviewed",audienceFile.name,audienceId])
  assert.equal(await getCredits(other.id),ordinaryImportStart-2)
  const { selectKnowledgeAssets,buildKnowledgeContext }=await import("../../src/lib/client-knowledge-base")
  const selected=selectKnowledgeAssets({knowledgeBase:kb,query:"用户画像 医院 设备采购 追溯",limit:3})
  assert.ok(selected.some(a=>a.id===asset.id))
  assert.ok(buildKnowledgeContext(selected,kb).includes(audience))
  saveReport("knowledge-import-audience",{source:audienceFile.body,candidate,asset,retrieved:selected.map(a=>a.id),ordinaryBefore:ordinaryImportStart,ordinaryAfter:await getCredits(other.id)})
  console.log("PASS audience-only model output → review candidate → approved asset with original file → retrieved knowledge context; one ordinary charge 2, repeated approval free.")

  const vision=await saveAiCredential({vendor:"qwen",name:"隔离视觉模型",accountLabel:"fixture",quotaGroup:"fixture-vision",
    baseUrl:"https://dashscope.aliyuncs.com/compatible-mode/v1",chatPath:"/chat/completions",apiKey:"fixture-only",enabled:false,
    maxConcurrency:2,quotaGroupMaxConcurrency:2,allowedModels:["qwen3-vl-plus"],allowedModules:["keywordStrategy"],declaredCapabilities:["chat","json"]},admin.id)
  await updateAiCredentialHealth(vision.id,{status:"healthy",verifiedCapabilities:["chat","json"],consecutiveFailures:0})
  await setAiCredentialEnabled(vision.id,true,admin.id)
  const good=(await upload([photo],randomUUID())).data.import
  await importDone(good.id,own,brand,"review")
  assert.equal(importCalls().at(-1).model,"qwen3-vl-plus")
  assert.match(JSON.stringify(importCalls().at(-1).user),/data:image\/jpeg;base64/)
  await wallet(spent+=2)
  await snapshot("配置视觉服务后的图片导入成功")
  console.log("PASS configured vision import sends actual normalized image data to qwen3-vl-plus and settles exactly 2 signed credits.")

  const stream="BT /F1 12 Tf 72 720 Td (Shell 7mm) Tj ET"
  const shortObjects=["<< /Type /Catalog /Pages 2 0 R >>","<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`]
  let shortPdf="%PDF-1.4\n"
  const shortOffsets:number[]=[]
  shortObjects.forEach((o,i)=>{shortOffsets.push(Buffer.byteLength(shortPdf));shortPdf+=(i+1)+" 0 obj\n"+o+"\nendobj\n"})
  const shortXref=Buffer.byteLength(shortPdf)
  shortPdf+="xref\n0 "+(shortOffsets.length+1)+"\n0000000000 65535 f \n"+shortOffsets.map(o=>String(o).padStart(10,"0")+" 00000 n \n").join("")
    +"trailer\n<< /Size "+(shortOffsets.length+1)+" /Root 1 0 R >>\nstartxref\n"+shortXref+"\n%%EOF"
  const shortFile:UploadFile={name:"short-fact.pdf",body:shortPdf,type:"application/pdf"},shortKey=randomUUID()
  const shortImport=(await upload([shortFile],shortKey)).data.import
  const shortReview=await importDone(shortImport.id,own,brand,"review")
  assert.equal(shortReview.files[0].pageCount,1)
  assert.match(JSON.stringify(importCalls().at(-1).user),/Shell 7mm/)
  await wallet(spent+=2)
  assert.equal((await upload([shortFile],shortKey,own,brand,[200])).data.import.id,shortImport.id)
  await wallet(spent)
  await snapshot("短文字 PDF HTTP 导入成功，重复上传复用原任务")
  console.log("PASS actual multipart short PDF parses with the bundled Node worker, preserves Shell 7mm, reaches review, costs 2 once, retry is free.")
  const finalSubscription=await sub()
  const operations=(await db.query("SELECT action,status,credits FROM geo_premium_operations WHERE subscription_id=$1 ORDER BY created_at,id",[finalSubscription.id])).rows
  saveReport("billing-final",{normal:await getCredits(owner.id),premium:finalSubscription.balances,settledCredits:spent,ordinaryOtherStart:ordinary,ordinaryOtherFinal:await getCredits(other.id),operations,
    providerCalls:logs().reduce((counts:Record<string,number>,call)=>({...counts,[call.name]:(counts[call.name]||0)+1}),{})})
  console.log(`PASS FINAL signed available ${60000-spent}, held 0, spent ${spent}; owner ordinary 0; all repeated requests retain one receipt.`)
}
