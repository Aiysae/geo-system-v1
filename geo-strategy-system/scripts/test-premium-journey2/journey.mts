// bash scripts/test-premium-journey.sh --content-media
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { Pool } from "pg"
import type { JourneyHttp } from "../test-premium-journey/journey.mjs"

const scope = "first-draft-brand"
const sister = "unopened-sister"
const subject = "晴堤探针"
const fileName = "探针随箱核对说明.txt"
const question = "探针收货时怎样核对装箱记录？"
const freshFact = () => `本次探针装箱识别码为LQ-${randomBytes(6).toString("hex").toUpperCase()}，收货时逐件核对随箱校准卡。`
const evidenceDir = process.env.PREMIUM_FIXTURE_EVIDENCE!

type ProviderCall = { stage: string; messages: { role: string; content: string }[] }
function calls(stage: string): ProviderCall[] {
  return existsSync("provider-calls.jsonl") ? readFileSync("provider-calls.jsonl", "utf8").trimEnd().split("\n")
    .map(line => JSON.parse(line) as ProviderCall).filter(item => item.stage === stage) : []
}

async function until<T>(what: string, read: () => Promise<T>, ready: (value: T) => boolean) {
  const deadline = Date.now() + 120_000
  let value = await read()
  while (!ready(value) && Date.now() < deadline) {
    await delay(250)
    value = await read()
  }
  assert.ok(ready(value), `${what} timed out: ${JSON.stringify(value).slice(0, 600)}`)
  return value
}
const providerStarted = (stage: string, before: number) =>
  until(`provider ${stage}`, async () => calls(stage).length, n => n > before)

async function pauseProvider<T>(stage: string, run: () => Promise<T>) {
  const gate = `hold-${stage}`
  await writeFile(gate, "")
  try { return await run() } finally { await rm(gate, { force: true }) }
}

export async function runContentMedia(api: JourneyHttp, db: Pool, origin: string) {
  assert.ok(evidenceDir && path.isAbsolute(evidenceDir))
  const { createUser } = await import("../../src/lib/auth")
  const { adjustCreditsByAdmin, getCredits } = await import("../../src/lib/credits")
  const { listCreditLedgerForUser } = await import("../../src/lib/credit-ledger")
  const password = "PremiumFixtureUser42"
  const admin = await createUser({ email: "operator@fixture.invalid", password })
  const owner = await createUser({ email: "customer@fixture.invalid", password })
  const outsider = await createUser({ email: "independent@fixture.invalid", password })
  const [adminCookie, cookie, foreign] = await Promise.all([admin, owner, outsider].map(async user => {
    const login = await api("/api/auth/sign-in", { body: { email: user.email, password } })
    assert.match(login.cookie, /geo_session=/)
    return login.cookie
  }))
  // Exhaust the ordinary signup grant as fixture setup, before the paid contract starts.
  await adjustCreditsByAdmin({ userId: owner.id, operatorUserId: admin.id,
    operationId: "fixture-ordinary-zero-baseline", delta: -await getCredits(owner.id) })
  const ordinaryBaseline = await listCreditLedgerForUser(owner.id)
  const normal = async (who = cookie) => (await api("/api/credits", { cookie: who })).data
  async function assertOrdinaryZero() {
    const value = await normal()
    assert.deepEqual([value.credits, value.permanentCredits, value.monthlyCredits, value.unlimited, value.membership.tier], [0, 0, 0, false, "free"])
    assert.deepEqual(await listCreditLedgerForUser(owner.id), ordinaryBaseline, "An ordinary charge or refund occurred during a branded operation")
  }
  const addBrand = (id: string, name: string, who = cookie) => api("/api/workspace/clients", {
    cookie: who, body: { client: { id, name, ourBrand: name, industry: "仪器收货" } }, statuses: [201],
  })
  await addBrand(scope, subject)
  await addBrand(sister, "霁川探针")
  await addBrand(scope, "别家探针", foreign) // Same workspace ID under another payer.
  const activate = async (brand: string) => (await api("/api/admin/premium/activations", { cookie: adminCookie, body: {
    ownerUserId: owner.id, clientId: brand, contractRef: `FIXTURE-CONTRACT-${brand}`, paymentReference: `FIXTURE-PAY-${brand}`,
    termsVersion: "signed-9300", paidCents: 930000, confirmed: true,
  } })).data.subscription.id as string
  const premium = async (id = scope, who = cookie) => (await api(`/api/account/premium/${id}`, { cookie: who })).data.subscription
  const subscription = await activate(scope)
  const snapshots: { step: string; normal: number; available: number; held: number; spent: number }[] = []
  async function checkCredits(step: string, available: number, held: number, spent: number) {
    await assertOrdinaryZero()
    const { balances } = await premium()
    assert.deepEqual(balances.credits, { granted: 60000, available, held, spent, expired: 0 }, step)
    snapshots.push({ step, normal: 0, available, held, spent })
    await writeFile(path.join(evidenceDir, "balances.json"), JSON.stringify(snapshots, null, 2))
  }
  await checkCredits("签约", 60000, 0, 0)
  assert.equal(await premium(sister), null)
  assert.equal(await premium(scope, foreign), null)

  const fact = freshFact()
  const omitted = `内部复核码PRIVATE-${randomBytes(5).toString("hex")}`
  const material = `企业交付说明\n资料条目（探针样本装箱规则）：${fact}\n资料条目（内部核对备用码）：${omitted}\n`
  const importKey = randomUUID()
  const upload = (key: string, content: string, statuses: number[], brand = scope, who = cookie) => {
    const form = new FormData()
    form.set("requestId", key)
    form.set("clientId", brand)
    form.append("files", new Blob([content], { type: "text/plain" }), fileName)
    return api("/api/knowledge-base/imports", { cookie: who, body: form, statuses })
  }
  const uploadInfo = async (id: string, statuses = [200], brand = scope, who = cookie) =>
    (await api(`/api/knowledge-base/imports/${id}?clientId=${brand}`, { cookie: who, statuses })).data.import
  const importStatus = (id: string) => until("upload reaches review or failure", () => uploadInfo(id),
    record => ["review", "failed", "cancelled"].includes(record.status))
  const importId = await pauseProvider("extract", async () => {
    const first = await upload(importKey, material, [202])
    const id = first.data.import.id
    await providerStarted("extract", 0)
    assert.ok(JSON.stringify(calls("extract")[0].messages).includes(fact))
    assert.equal((await upload(importKey, material, [200])).data.import.id, id)
    await upload(importKey, material + "更换文件内容", [409])
    await upload(importKey, material, [409], sister)
    await checkCredits("资料提炼预占（重复上传后）", 59998, 2, 0)
    return id as string
  })
  const reviewed = await importStatus(importId)
  assert.equal(reviewed.status, "review", reviewed.error)
  const candidate = reviewed.candidates.find((item: { content: string }) => item.content === fact)
  assert.ok(candidate && reviewed.candidates.some((item: { content: string }) => item.content === omitted))
  assert.equal(candidate.sourceFileName, fileName)
  await checkCredits("资料提炼完成", 59998, 0, 2)
  const commit = () => api(`/api/knowledge-base/imports/${importId}/commit?clientId=${scope}`, {
    cookie, body: { candidates: [{ id: candidate.id, selected: true }] },
  })
  assert.equal((await commit()).data.addedCount, 1)
  const duplicateCommit = (await commit()).data
  assert.deepEqual([duplicateCommit.addedCount, duplicateCommit.skippedCount], [0, 1])
  await uploadInfo(importId, [403, 404], scope, foreign)
  await uploadInfo(importId, [403, 404], sister)
  await api(`/api/knowledge-base/imports/${importId}/commit?clientId=${scope}`, {
    cookie: foreign, body: { candidates: [{ id: candidate.id, selected: true }] }, statuses: [403, 404],
  })
  const afterForeignCommit = await uploadInfo(importId)
  assert.deepEqual([afterForeignCommit.status, afterForeignCommit.stage], ["completed", duplicateCommit.import.stage])
  const workspace = await api(`/api/workspace/clients/${scope}?sections=knowledgeBase`, { cookie })
  const knowledgeBase = workspace.data.snapshot.sections.knowledgeBase.knowledgeBase
  assert.equal(knowledgeBase.assets.length, 1)
  const asset = knowledgeBase.assets[0]
  assert.deepEqual([asset.content, asset.sourceFileName, asset.importJobId], [fact, fileName, importId])
  assert.ok(!JSON.stringify(knowledgeBase).includes(omitted))
  await checkCredits("审核入库并重复确认", 59998, 0, 2)
  console.log("PASS actual UTF-8 multipart upload → provider saw unique file fact → two review candidates → selected one asset → persisted with source file; 2 points charged once")

  const payload = { clientId: scope, clientName: subject, brandName: subject, business: "仪器交付", region: "本地",
    coreQuestion: question, promptKey: "pitfallGuide", modelProvider: "qwen", model: "qwen-plus" }
  assert.ok(!JSON.stringify(payload).includes(fact), "Require the server to load the reviewed knowledge for this brand")
  const jobApi = (brand: string, requestId: string, body: unknown, statuses: number[], who = cookie) => api("/api/background-jobs", {
    cookie: who, body: { kind: "articleGeneration", clientId: brand, requestId, payload: body }, statuses,
  })
  const jobDone = (id: string) => until("background article terminal", async () =>
    (await api(`/api/background-jobs/${id}`, { cookie })).data, job => ["succeeded", "failed", "cancelled"].includes(job.status))
  const draftKey = randomUUID()
  const draftId = await pauseProvider("draft", async () => {
    const first = await jobApi(scope, draftKey, payload, [202])
    await providerStarted("draft", 0)
    const copies = await Promise.all([jobApi(scope, draftKey, payload, [200]), jobApi(scope, draftKey, payload, [200])])
    assert.ok(copies.every(copy => copy.data.id === first.data.id))
    assert.equal(calls("draft").length, 1)
    await checkCredits("生成首稿预占（并发重试后）", 59993, 5, 2)
    return first.data.id as string
  })
  const job = await jobDone(draftId)
  assert.equal(job.status, "succeeded", job.error)
  assert.ok(job.outputRecordId, "The first draft must be retrievable after returning to the workspace")
  const outputPath = `/api/system-outputs/${job.outputRecordId}`
  const output = (await api(outputPath, { cookie })).data
  const trace = output.result.methodologyTrace
  await writeFile(path.join(evidenceDir, "article-trace.json"), JSON.stringify({
    synthetic: true, provider: "offline fixture", fileName, fileHash: reviewed.files[0].sha256, fact,
    importId, assetId: asset.id, claimIds: trace.knowledgeClaimIds, sourceIds: trace.knowledgeSourceIds,
    jobId: draftId, outputId: job.outputRecordId, quality: output.result.qualityAudit,
  }, null, 2))
  assert.equal(output.result.article, job.result.article)
  assert.ok(output.result.article.includes(fact))
  assert.ok(!output.result.article.includes(omitted))
  assert.ok(trace.knowledgeAssetIds.includes(asset.id))
  assert.ok(trace.knowledgeClaimIds.length)
  assert.ok(knowledgeBase.sources.some((source: { id: string; fileName?: string }) =>
    source.fileName === fileName && trace.knowledgeSourceIds.includes(source.id)), "Draft lineage must identify the uploaded file")
  assert.equal(calls("draft").length, 1, `Unexpected repair calls: ${JSON.stringify(job.result.qualityAudit)}`)
  assert.ok(JSON.stringify(calls("draft")[0].messages).includes(fact))
  assert.ok(!JSON.stringify(calls("draft")[0].messages).includes(omitted))
  assert.equal(job.result.generationDisposition, "passed", JSON.stringify(job.result.qualityAudit))
  await checkCredits("第一篇稿已落库", 59993, 0, 7)
  await writeFile(path.join(evidenceDir, "first-draft.md"), output.result.article)
  await api(outputPath, { cookie: foreign, statuses: [403, 404] })
  await api(`/api/background-jobs/${draftId}`, { cookie: foreign, statuses: [403, 404] })
  console.log("PASS first article traversed real writer, quality and output storage; exact reviewed fact, source lineage, 5 points charged once; ordinary balance still zero")

  const foreignRequest = { ...payload, clientId: sister, clientName: "霁川探针", brandName: "霁川探针", knowledgeBase: undefined }
  const collision = await jobApi(sister, draftKey, foreignRequest, [403, 409])
  assert.ok(!JSON.stringify(collision.data).includes(fact))
  const legacyZero = await jobApi(sister, randomUUID(), foreignRequest, [402, 403])
  assert.deepEqual([legacyZero.data.required, legacyZero.data.balance], [5, 0])
  const importFailureId = (await upload(randomUUID(), "格式故障样本", [202])).data.import.id
  assert.equal((await importStatus(importFailureId)).status, "failed")
  const failedArticle = await jobApi(scope, randomUUID(), { ...payload, coreQuestion: "出稿故障样本如何核验？" }, [202])
  assert.equal((await jobDone(failedArticle.data.id)).status, "failed")
  await checkCredits("供应商提炼及出稿故障释放", 59993, 0, 7)
  const ledgerRows = async (subscriptionId: string) => (await db.query(`SELECT action,status,credits FROM geo_premium_operations
    WHERE subscription_id=$1 ORDER BY created_at,id`, [subscriptionId])).rows
  const ledger = await ledgerRows(subscription)
  assert.deepEqual(ledger, [
    { action: "knowledge_import", status: "settled", credits: 2 }, { action: "articlePitfallGuide", status: "settled", credits: 5 },
    { action: "knowledge_import", status: "released", credits: 2 }, { action: "articlePitfallGuide", status: "released", credits: 5 },
  ])
  await writeFile(path.join(evidenceDir, "premium-ledger.json"), JSON.stringify(ledger, null, 2))
  console.log("PASS empty ordinary sister brand, same key across brands, cross-owner output access, failed extraction and draft; SQL shows only 2 + 5 settled plus two released holds")

  const direct = (body: unknown, statuses: number[], who = cookie) => api("/api/article-generation", { cookie: who, body, statuses })
  const directSub = await activate(sister)
  const directPayload = { ...foreignRequest, requestId: randomUUID(), advantages: freshFact() }
  // A separate signed brand keeps the primary customer's first-draft ledger independently auditable.
  const before = calls("draft").length
  let response!: ReturnType<typeof direct>
  await pauseProvider("draft", async () => {
    response = direct(directPayload, [200])
    await Promise.race([providerStarted("draft", before), response.then(() => { throw new Error("Direct writer returned before its provider gate") })])
    await direct(directPayload, [202])
  })
  const original = (await response).data
  assert.ok(original.article.includes(directPayload.advantages))
  const replay = (await direct(directPayload, [200])).data
  assert.deepEqual([replay.article, replay.lineage], [original.article, original.lineage])
  await direct({ ...directPayload, coreQuestion: "同号替换另一篇题目" }, [409])
  assert.equal(calls("draft").length, before + 1)
  assert.deepEqual(await ledgerRows(directSub), [{ action: "articlePitfallGuide", status: "settled", credits: 5 }])
  assert.equal((await premium(sister)).balances.credits.available, 59995)
  const ordinaryBefore = (await normal(foreign)).credits
  assert.ok(ordinaryBefore >= 5)
  const plainFact = freshFact()
  const plain = { ...payload, clientName: "别家探针", brandName: "别家探针", advantages: plainFact, knowledgeBase: undefined }
  assert.ok((await direct(plain, [200], foreign)).data.article.includes(plainFact))
  assert.equal((await normal(foreign)).credits, ordinaryBefore - 5)
  assert.equal(await premium(scope, foreign), null)
  await checkCredits("同步直调与未开通品牌回归后", 59993, 0, 7)
  console.log("PASS signed direct POST 202→200 and same-key replay: same lineage, one provider draft and one 5-point operation; an unsigned owner with the same brand ID spends 5 ordinary points")

  const adminMedia = "/api/admin/premium/media"
  const channelName = "晴堤测试新闻栏目"
  await api(adminMedia, { cookie: adminCookie, body: { action: "channel", name: channelName, kind: "news", hostname: "news.fixture.invalid" } })
  const child = spawn("python3", ["scripts/test-premium-journey2/media.py"], { stdio: ["pipe", "inherit", "inherit"] })
  child.stdin.end(JSON.stringify({ origin, scope, cookie, adminCookie, channelName, evidenceDir, article: output.result.article }))
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject)
    child.once("close", resolve)
  })
  assert.equal(code, 0, "The two-browser media order journey did not finish")
  const info = JSON.parse(readFileSync(path.join(evidenceDir, "media.json"), "utf8"))
  await api(`/api/account/premium/${scope}/media?order=${info.orderId}`, { cookie: foreign, statuses: [403, 404] })
  await api(`/api/account/premium/${sister}/media?order=${info.orderId}`, { cookie, statuses: [403, 404] })
  await api(adminMedia + "?inbox=1", { cookie, statuses: [403] })
  assert.deepEqual((await premium()).balances.news, { granted: 200, available: 199, held: 0, spent: 1, expired: 0 })
  assert.equal((await premium()).balances.commercial.available, 7200)
  await checkCredits("媒体回执已交付", 59993, 0, 7)
  console.log("PASS customer and operator Chromium workflows with durable inbox, acceptance, receipt, customer link and cross-brand read checks; news 199 / held 0 / spent 1")

  type Source = { title: string; content: string; name: string }
  const files: Source[] = [
    {title:"简介",content:"晴堤探针为本次验收的合成品牌。",name:"品牌简介.txt"},
    {title:"产品",content:"晴堤合成产品包含短探针和长探针。",name:"产品目录.txt"},
    {title:"资质",content:"本地测试证书编号 QDF-001。",name:"资质登记.txt"},
  ]
  async function reviewFiles(sources: Source[], updated = false) {
    const form = new FormData()
    form.set("requestId", randomUUID())
    form.set("clientId", scope)
    for (const file of sources) form.append("files", new Blob([`资料条目（${file.title}）：${file.content}\n`], {type:"text/plain"}), file.name)
    const id = (await api("/api/knowledge-base/imports", {cookie,body:form,statuses:[202]})).data.import.id
    const candidateSet = await importStatus(id)
    assert.equal(candidateSet.status, "review", candidateSet.error)
    assert.deepEqual(candidateSet.candidates.map((c:{sourceFileName:string})=>c.sourceFileName).sort(),sources.map(file=>file.name).sort())
    if (updated) assert.equal(candidateSet.candidates[0].conflictWith.length,1)
    const committed = await api(`/api/knowledge-base/imports/${id}/commit?clientId=${scope}`, {
      cookie,body:{candidates:candidateSet.candidates.map((c:{id:string})=>({id:c.id,selected:true}))}})
    assert.equal(committed.data.addedCount, sources.length)
  }
  await reviewFiles(files)
  const revised = {...files[2], content:"本地测试证书编号 QDF-002。", name:"资质更新.txt"}
  await reviewFiles([revised], true)
  const dbKnowledge = (await api(`/api/workspace/clients/${scope}?sections=knowledgeBase`,{cookie})).data.snapshot.sections.knowledgeBase.knowledgeBase
  for (const file of [...files,revised]) {
    const asset = dbKnowledge.assets.find((a:{sourceFileName:string})=>a.sourceFileName === file.name)
    assert.equal(asset.content,file.content)
    assert.equal(asset.status,file===files[2] ? "archived" : "reviewed")
  }
  await checkCredits("另测三份品牌资料入库及资质更新",59989,0,11)
  console.log("PASS three distinct brand profile, product and credential files reviewed; new credential archives superseded fact; two batches cost 4 points total")
}
