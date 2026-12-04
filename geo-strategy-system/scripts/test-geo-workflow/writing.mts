import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { gunzipSync } from "node:zlib"
import { save, until, type Fixture } from "./harness.mjs"
import type { ArticleQuestionMaterial } from "../../src/types"
import type { GeoWorkflowInput, GeoWorkflowRun, GeoWorkflowStepKind } from "../../src/lib/geo-workflow/types"

const step = (run: GeoWorkflowRun, id: GeoWorkflowStepKind) => run.steps.find(item => item.id === id)!
const drafts = () => readFileSync("billing-provider.jsonl", "utf8").trim().split("\n").filter(Boolean)
  .map(line => JSON.parse(line)).filter(call => call.name === "article-draft")

export async function runWritingScenarios(f: Fixture, base: GeoWorkflowInput, pass: (message: string) => void) {
  const { listWorkspaceClients } = await import("../../src/lib/workspace-store")
  const { getOwnedStoredArticleBatch } = await import("../../src/lib/article-batches/store")
  const { kv } = await import("../../src/lib/kv")
  const { getStoredWorkflow } = await import("../../src/lib/geo-workflow/store")
  const { previewWorkflow } = await import("../../src/lib/geo-workflow/service")
  const client = (await listWorkspaceClients(f.owner.id)).find(item => item.client.id === base.clientId)!.client
  const patch = (patch: Record<string, unknown>, unsetFields: string[] = []) => f.api("/api/workspace/clients/" + base.clientId,
    { cookie: f.ownCookie, method: "PATCH", body: { patch, unsetFields, force: true } })
  const get = async (id: string) => {
    await f.api("/api/geo-workflows/" + id, { cookie: f.ownCookie })
    const run = await getStoredWorkflow(id)
    assert.ok(run, "The HTTP-visible workflow must have its server-side snapshot")
    return run
  }
  const change = (id: string, action: "pause" | "resume" | "cancel") =>
    f.api("/api/geo-workflows/" + id, { cookie: f.ownCookie, method: "PATCH", body: { action } })
  const create = async (input: GeoWorkflowInput) =>
    (await f.api("/api/geo-workflows", { cookie: f.ownCookie, body: input, statuses: [200, 202] })).data.run as GeoWorkflowRun
  const wait = (id: string, state = "succeeded") => until(async () => {
    const run = await get(id)
    if (state === "succeeded") assert.ok(!["blocked", "failed"].includes(run.status), run.error)
    return run.status === state ? run : false
  }, "writing workflow " + state, 240_000)
  const writingQuestion = "验收探针交付时怎样核验随箱记录？"
  const pairedAdvantages = ["逐台提供校准日期与参考值", "交接时按批次留存复核记录"]
  const beforeImport = await f.wallet()
  const imported = (await f.api("/api/article-generation/question-materials", { cookie: f.ownCookie, statuses: [201], body: {
    clientId: base.clientId, importBatchId: "aqi_" + randomUUID().replaceAll("-", ""), sourceFileName: "两列策略.xlsx",
    rows: [...Array.from({ length: 103 }, (_, index) => ({ rowNumber: index + 2, question: `未选中的问题 ${index}？`, matchedAdvantage: `未选中的优势 ${index}` })),
      ...pairedAdvantages.map((matchedAdvantage, index) => ({ rowNumber: index + 105, question: writingQuestion, matchedAdvantage }))],
  } })).data
  assert.equal(imported.createdCount, 105)
  const materials = imported.created.slice(-2) as ArticleQuestionMaterial[]
  const all = (await f.api("/api/article-generation/question-materials?clientId=" + base.clientId, { cookie: f.ownCookie })).data
  assert.equal(all.materials.length, 105, "Default import listing must not silently truncate at 100")
  const page = (await f.api("/api/article-generation/question-materials?clientId=" + base.clientId + "&page=2&pageSize=100", { cookie: f.ownCookie })).data
  assert.equal(page.materials.length, 5)
  assert.equal(page.hasMore, false)
  assert.deepEqual(await f.wallet(), beforeImport, "Importing existing pairs must not call a model or charge credits")
  pass("Two-column import accepts 105 rows without strategy generation or charge; all records and explicit pagination remain available")

  await patch({ keywordStrategy: { ...client.keywordStrategy, strategyPlan: null, questions: [{
    id: "q_old_collision", question: writingQuestion, keyword: "OLD_STRATEGY_KEYWORD", intent: "OLD_STRATEGY_INTENT", matched_advantage: "OLD_STRATEGY_ADVANTAGE",
  }] }, articleGeneration: { ...client.articleGeneration, coreQuestion: "OLD_ARTICLE_QUESTION", keywords: "OLD_ARTICLE_KEYWORD", advantages: "OLD_ARTICLE_ADVANTAGE",
    extraRequirements: "OLD_ARTICLE_REQUIREMENT" } })
  const input: GeoWorkflowInput = { ...base, requestId: randomUUID(), articleCount: 2, knowledge: { mode: "reuse" },
    questions: ["采购探针校准码有哪些品牌？", "探针测量范围应该怎么选？"], questionCount: 1,
    writing: { source: "materials", materialIds: materials.map(item => item.id) },
    publishMode: "drafts", accountIds: [], publishAuthorized: false, retestDelayHours: 0,
  }
  const preview = (await f.api("/api/geo-workflows", { cookie: f.ownCookie, body: { ...input, dryRun: true } })).data.preview
  assert.equal(preview.canStart, true, JSON.stringify(preview))
  assert.equal(preview.input.questionCount, 2, "An explicit detection range must not be truncated by the generated count control")
  assert.equal(preview.steps.find((entry: { id: string }) => entry.id === "strategy").estimatedCredits, 0)
  assert.equal(preview.estimatedCredits, 18)
  assert.deepEqual(preview.writingTasks.map((task: { matchedAdvantage: string }) => task.matchedAdvantage), pairedAdvantages)
  await f.api("/api/geo-workflows", { cookie: f.ownCookie, statuses: [400], body: {
    ...input, requestId: randomUUID(), writing: { source: "materials", materialIds: ["aqm_foreign_missing"] }, dryRun: true,
  } })
  await f.stopService("worker")
  const before = await f.wallet(), beforeDrafts = drafts().length
  const queued = await create(input)
  await change(queued.id, "pause")
  assert.equal(step(queued, "strategy").status, "skipped")
  await f.api("/api/article-generation/question-materials", { cookie: f.ownCookie, method: "DELETE", body: {
    clientId: base.clientId, ids: materials.map(item => item.id),
  } })
  await patch({ keywordStrategy: { questions: [{ id: "q_changed", question: writingQuestion, keyword: "CHANGED_KEYWORD", matched_advantage: "CHANGED_ADVANTAGE" }] } })
  const stored = await getStoredWorkflow(queued.id)
  assert.ok(stored)
  const resumePreview = await previewWorkflow(f.owner.id, stored.input, stored.articleTasks)
  assert.equal(resumePreview.estimatedCredits, 18, "Agent resume must use the locked snapshot, even after source deletion")
  await change(queued.id, "resume")
  f.startWorker()
  const completed = await wait(queued.id)
  const child = step(completed, "content").children.find(item => item.kind === "articleBatch")!
  const batch = await getOwnedStoredArticleBatch(child.id, f.owner.id)
  assert.ok(batch && batch.items.length === 2)
  assert.equal(batch.basePayload.keywords, "")
  assert.deepEqual(batch.items.map(item => [item.materialId, item.topic, item.matchedAdvantage]),
    materials.map(item => [item.id, writingQuestion, item.matchedAdvantage]))
  const jobs = await Promise.all(batch.items.map(async item => {
    const job = await kv.get<{ payloadGzip: string }>("geo:background-jobs:" + item.jobId)
    assert.ok(job)
    return { payload: JSON.parse(gunzipSync(Buffer.from(job.payloadGzip, "base64")).toString("utf8")) }
  }))
  for (const [index, job] of jobs.entries()) {
    assert.ok(job)
    assert.equal(job.payload.coreQuestion, writingQuestion)
    assert.equal(job.payload.questionId, materials[index].id)
    assert.equal(job.payload.advantages, pairedAdvantages[index])
    assert.equal(job.payload.keywords, "")
    assert.equal(job.payload.questionIntent, "")
    assert.doesNotMatch(JSON.stringify(job.payload), /OLD_ARTICLE_|OLD_STRATEGY_|CHANGED_/)
  }
  const actual = drafts().slice(beforeDrafts)
  assert.equal(actual.length, 2)
  for (const [index, advantage] of pairedAdvantages.entries()) {
    const calls = actual.filter(call => call.user.includes(advantage))
    assert.equal(calls.length, 1, "Each selected pair must reach exactly one initial generation call")
    const call = calls[0]
    assert.match(call.user, new RegExp(pairedAdvantages[index]))
    assert.ok(!call.user.includes(pairedAdvantages[1 - index]), "One article must not receive another article's paired advantage")
    assert.doesNotMatch(call.user, /OLD_ARTICLE_|OLD_STRATEGY_|CHANGED_|未选中的问题|未选中的优势/)
  }
  const operations = await f.db.query("SELECT request_id,action,credits,status FROM geo_premium_operations WHERE request_id=ANY($1::text[]) ORDER BY action,request_id",
    [[step(completed, "baseline").requestId, step(completed, "strategy").requestId, ...batch.items.map(item => item.requestId)]])
  const after = await f.wallet()
  assert.equal(after.credits.spent - before.credits.spent, 18)
  assert.equal(after.credits.held, 0)
  assert.equal(await f.getCredits(f.owner.id), 0)
  assert.equal((await create(input)).id, completed.id)
  assert.deepEqual(await f.wallet(), after, "Replaying a completed run does not charge again")
  assert.ok(!operations.rows.some(row => row.action === "keywordStrategyGenerate"))
  const baseline = step(completed, "baseline").data.payload as { questions: string[] }
  assert.deepEqual(baseline.questions, input.questions)
  assert.equal((step(completed, "transfer").data.imported as Array<{ articleIds: string[] }>)[0].articleIds.length, 2)
  await save("writing-pairs", { preview, run: completed, batch, jobPayloads: jobs.map(job => job!.payload), operations: operations.rows, before, after, draftCalls: actual })
  pass("Two identical questions keep their selected distinct advantages through pause, source deletion, resume, planning, real article jobs and transfer; 2 detection + 16 article credits, strategy 0; replay 0")

  const { businessDependencies } = await import("../../src/lib/geo-workflow/business")
  const revision: GeoWorkflowRun = { ...completed, input: { ...completed.input, dateFrom: "2020-01-01" }, mandate: { round: 2, history: [] },
    articleTasks: [{ question: writingQuestion, matchedAdvantage: pairedAdvantages[0], knowledgeAssetIds: ["verified-fixture"] }] }
  const revisionStep = { ...step(completed, "planning"), requestId: "fixture-round-two-planning" }
  const allocate = () => businessDependencies.execute(revision, revisionStep, async () => {})
  const allocation = ((await allocate()).data!.allocations as Array<{ requestId: string; plannedDate: string; questionTasks: unknown[] }>)[0]
  assert.ok(allocation.plannedDate > revision.input.dateFrom!, "The revision must not inherit a past publication date")
  assert.deepEqual(allocation.questionTasks, revision.articleTasks)
  assert.notEqual(allocation.requestId, batch.requestId, "A new decision must create a distinct article batch")
  assert.equal(((await allocate()).data!.allocations as Array<{requestId: string}>)[0].requestId, allocation.requestId)
  const observeFrom = new Date().toISOString()
  const observed = { ...revision, input: { ...revision.input, retestDelayHours: 2 },
    steps: [{ ...revisionStep, id: "publishing" as const, data: { confirmedAt: "2020-01-01T00:00:00.000Z" } }] }
  const delayStep = { ...revisionStep, id: "delay" as const, data: { observeFrom } }
  const waiting = await businessDependencies.execute(observed, delayStep, async () => {})
  assert.equal(waiting.status, "waiting")
  assert.equal(waiting.data?.observeFrom, observeFrom)
  assert.equal(waiting.data?.dueAt, new Date(Date.parse(observeFrom) + 2 * 3600000).toISOString())
  pass("A revision allocates one evidence-linked article with its own stable batch key; an observation waits from its new checkpoint")

  const custom: GeoWorkflowInput = { ...input, requestId: randomUUID(), articleCount: 1,
    writing: { source: "custom", topics: ["探针校准记录的批次追溯"] } }
  const customBefore = await f.wallet()
  const customRun = await wait((await create(custom)).id)
  const customChild = step(customRun, "content").children.find(item => item.kind === "articleBatch")!
  const customBatch = await getOwnedStoredArticleBatch(customChild.id, f.owner.id)
  assert.equal(customBatch?.items[0].topic, custom.writing!.topics![0])
  assert.deepEqual((step(customRun, "baseline").data.payload as { questions: string[] }).questions, input.questions)
  assert.equal((await f.wallet()).credits.spent - customBefore.credits.spent, 10)
  await save("writing-custom", { run: customRun, batch: customBatch, before: customBefore, after: await f.wallet() })
  pass("A specified writing keyword produces exactly that topic while detection retains its independent two-question range; 10 credits, no strategy generation")

  const failureBefore = await f.wallet()
  const failed = await wait((await create({ ...custom, requestId: randomUUID(), writing: { source: "custom", topics: ["探针出稿故障时怎样核验校准记录？"] } })).id, "blocked")
  const failedChild = step(failed, "content").children.find(item => item.kind === "articleBatch")!
  const failedBatch = await getOwnedStoredArticleBatch(failedChild.id, f.owner.id)
  assert.ok(failedBatch)
  const failureLedger = await f.db.query("SELECT action,credits,status FROM geo_premium_operations WHERE request_id=$1", [failedBatch.items[0].requestId])
  assert.deepEqual(failureLedger.rows, [{ action: "articleSelectionPitfallGuide", credits: 8, status: "released" }])
  const failureAfter = await f.wallet()
  assert.equal(failureAfter.credits.held, 0)
  assert.equal(failureAfter.credits.spent - failureBefore.credits.spent, 2)
  assert.equal(step(failed, "strategy").status, "skipped")
  await change(failed.id, "cancel")
  await wait(failed.id, "cancelled")
  assert.deepEqual(await f.wallet(), failureAfter)
  await save("writing-failure-refund", { run: failed, ledger: failureLedger.rows, before: failureBefore, after: failureAfter })
  pass("Draft failure releases its actual 8-credit reservation, retains only 2 completed detection credits, and cancellation does not refund or charge twice")

  await patch({ ...(client.keywordStrategy ? { keywordStrategy: client.keywordStrategy } : {}),
    ...(client.articleGeneration ? { articleGeneration: client.articleGeneration } : {}) },
    [...(!client.keywordStrategy ? ["keywordStrategy"] : []), ...(!client.articleGeneration ? ["articleGeneration"] : [])])
}
