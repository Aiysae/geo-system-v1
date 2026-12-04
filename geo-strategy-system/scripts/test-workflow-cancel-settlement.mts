import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createRequire } from "node:module"
import { gzipSync } from "node:zlib"
import type { GeoWorkflowRun } from "../src/lib/geo-workflow/types"

const directory = mkdtempSync(join(tmpdir(), "geo-workflow-cancel-"))
delete process.env.DATABASE_URL
delete process.env.REDIS_URL
Object.assign(process.env, {
  KV_BACKEND: "file", LOCAL_KV_FILE: join(directory, "kv.json"),
  WORKSPACE_STORE: "file", WORKSPACE_FILE: join(directory, "workspace.json"),
  TASK_CENTER_STORE: "kv", TASK_QUEUE_BACKEND: "local",
  GEO_WORKFLOW_STORE: "file", GEO_WORKFLOW_FILE: join(directory, "workflows.json"), GEO_WORKFLOW_AUTORUN: "0",
  PENETRATION_HISTORY_STORE: "file", PENETRATION_HISTORY_FILE: join(directory, "history.json"),
})
const { kv, closeKvConnection } = await import("../src/lib/kv")
const { cancelBackgroundJob } = await import("../src/lib/background-jobs")
const { cancelPenetrationJob } = await import("../src/lib/penetration/jobs")
const { listCreditLedgerForUser } = await import("../src/lib/credit-ledger")
const originalIncrement = kv.incrby.bind(kv)
const originalFetch = globalThis.fetch
globalThis.fetch = async () => { throw new Error("This cancellation test must not call an external provider") }

try {
  for (const source of ["background", "penetration"] as const) {
    for (const status of ["queued", "failed", "cancelled"] as const) {
      const userId = `cancel-${source}-${status}`, id = `job-${source}-${status}`
      const key = `geo:${source}-jobs:${id}`, now = new Date().toISOString()
      const reservation = { userId, amount: 8, balanceAfterReserve: 92 }
      await kv.set(`user_credits:${userId}`, 92)
      const common = { id, ownerUserId: userId, workspaceOwnerUserId: userId, clientId: "fixture-client", status,
        createdAt: now, updatedAt: now, requestId: id, stage: "fixture", progressPercent: 0 }
      await kv.set(key, source === "background" ? {
        ...common, kind: "queryGeneration", label: "fixture", endpoint: "/api/query-generate",
        payloadGzip: gzipSync(JSON.stringify({ industry: "fixture", count: 1 })).toString("base64"),
        reservation, creditCost: 8,
      } : {
        ...common, reservedCredits: 8, creditReservation: reservation, batchBaseUrls: [],
        completedSlots: 0, totalSlots: 1, completedBatches: 0, totalBatches: 1, skipped: [],
        request: { clientId: "fixture-client", clientName: "fixture", runId: id, operation: "replace", ourBrand: "fixture",
          brandAliases: [], industry: "fixture", competitors: [], questions: ["fixture question"], models: ["qwen"] },
      })
      let failOnce = true
      kv.incrby = async (key, amount) => {
        if (key === `user_credits:${userId}` && failOnce) { failOnce = false; throw new Error("injected wallet outage") }
        return originalIncrement(key, amount)
      }
      const cancel = source === "background" ? cancelBackgroundJob : cancelPenetrationJob
      await assert.rejects(cancel(id, userId), /injected wallet outage/, "a failed refund must reach the parent workflow")
      assert.equal(await kv.get(`user_credits:${userId}`), 92)
      const incomplete = await kv.get<Record<string, unknown>>(key)
      assert.equal(incomplete?.creditsSettledAt, undefined, "a failed refund must remain recoverable")
      const recovered = await cancel(id, userId)
      assert.ok(recovered && ["failed", "cancelled"].includes(recovered.status))
      assert.equal(await kv.get(`user_credits:${userId}`), 100, "retrying the terminal child must finish its original refund")
      assert.ok((await kv.get<Record<string, unknown>>(key))?.creditsSettledAt)
      await cancel(id, userId)
      assert.equal(await kv.get(`user_credits:${userId}`), 100, "a completed settlement must not refund twice")
      assert.equal((await listCreditLedgerForUser(userId)).filter(entry => entry.type === "usage_refund").length, 1)
    }
  }
  kv.incrby = originalIncrement

  const { createStoredWorkflow, getStoredWorkflow } = await import("../src/lib/geo-workflow/store")
  const { runWorkflowFromWorker } = await import("../src/lib/geo-workflow/service")
  const now = new Date().toISOString(), actor = "workflow-cancel-owner", childId = "workflow-cancel-child"
  await kv.set(`user_credits:${actor}`, 92)
  await kv.set(`geo:background-jobs:${childId}`, {
    id: childId, kind: "queryGeneration", ownerUserId: actor, clientId: "fixture-client", status: "queued",
    requestId: childId, createdAt: now, updatedAt: now, progressPercent: 0, label: "fixture", stage: "fixture",
    payloadGzip: gzipSync("{}").toString("base64"), endpoint: "/api/query-generate",
    reservation: { userId: actor, amount: 8, balanceAfterReserve: 92 }, creditCost: 8,
  })
  const run: GeoWorkflowRun = {
    id: "workflow-cancel-run", requestId: "workflow-cancel-request", inputHash: "fixture", ownerUserId: actor, actorUserId: actor, billingUserId: actor,
    clientId: "fixture-client", clientName: "fixture", input: { clientId: "fixture-client", maxCredits: 8, publishMode: "drafts" },
    clientSnapshot: { id: "fixture-client", name: "fixture", subjectType: "brand", ourBrand: "fixture", brandAliases: [], industry: "fixture", website: "", questions: [], competitors: [], selectedModels: ["qwen"], createdAt: now, updatedAt: now },
    status: "cancelling", stage: "正在停止", progressPercent: 0, outputRefs: [], estimatedCredits: 8, admittedCredits: 8, maxCredits: 8, newsPublishes: 0, createdAt: now, updatedAt: now,
    steps: [{ id: "questions", label: "questions", status: "running", requestId: "workflow-child-request", estimatedCredits: 8, admittedCredits: 8, data: {}, outputRefs: [], children: [{ kind: "background", id: childId, requestId: childId }] }],
  }
  await createStoredWorkflow(run)
  let failWorkflowRefund = true
  kv.incrby = async (key, amount) => {
    if (key === `user_credits:${actor}` && failWorkflowRefund) { failWorkflowRefund = false; throw new Error("injected workflow wallet outage") }
    return originalIncrement(key, amount)
  }
  assert.equal((await runWorkflowFromWorker(run.id)).requeue, true)
  const waiting = await getStoredWorkflow(run.id)
  assert.equal(waiting?.status, "cancelling", "parent must wait for the original child settlement")
  assert.match(waiting?.stage || "", /injected workflow wallet outage/, "settlement errors must be visible")
  await runWorkflowFromWorker(run.id)
  assert.equal((await getStoredWorkflow(run.id))?.status, "cancelled")
  assert.equal(await kv.get(`user_credits:${actor}`), 100)
  await runWorkflowFromWorker(run.id)
  assert.equal(await kv.get(`user_credits:${actor}`), 100)
  kv.incrby = originalIncrement

  const { businessDependencies } = await import("../src/lib/geo-workflow/business")
  const resumedStep = { ...run.steps[0], requestId: "resume-once-request", children: [], data: { payload: { count: 1 }, resumeRequested: true } } as GeoWorkflowRun["steps"][number]
  const resumedId = "resume-once-child"
  const resumedJob = { id: resumedId, kind: "queryGeneration", ownerUserId: actor, clientId: run.clientId,
    status: "running", requestId: resumedStep.requestId, createdAt: now, updatedAt: now, progressPercent: 1, label: "fixture", stage: "fixture",
    payloadGzip: gzipSync("{}").toString("base64"), endpoint: "/api/query-generate", reservation: { userId: actor, amount: 0, balanceAfterReserve: 100 }, creditCost: 0 }
  await kv.set(`geo:background-jobs:${resumedId}`, resumedJob)
  await kv.set(`geo:background-job-requests:${actor}:queryGeneration:${resumedStep.requestId}`, resumedId)
  const checkpoint = async (patch: Partial<GeoWorkflowRun["steps"][number]>) => { Object.assign(resumedStep, patch) }
  assert.equal((await businessDependencies.execute(run, resumedStep, checkpoint)).status, "running")
  assert.equal(resumedStep.data.resumeRequested, false, "continuing an admitted child consumes this resume request")
  await kv.set(`geo:background-jobs:${resumedId}`, { ...resumedJob, status: "failed", creditsRefunded: true, creditsSettledAt: now, error: "fixture failure after resume" })
  assert.equal((await businessDependencies.execute(run, resumedStep, checkpoint)).status, "blocked")
  assert.equal(resumedStep.children.length, 1, "a later failure needs another explicit resume before creating a paid retry")

  const { workflowArticleSettings, estimateWorkflowArticleCredits } = await import("../src/lib/geo-workflow/article-settings")
  const { planArticleBatch } = await import("../src/lib/article-batches/planning")
  const selectedClient = { ...run.clientSnapshot, articleGeneration: {
    promptKey: "pitfallGuide" as const, modelProvider: "qwen" as const, model: "qwen-plus", coreQuestion: "原问题", keywords: "",
    region: "", business: "fixture", advantages: "", audience: "", extraRequirements: "", output: "", status: "idle" as const,
    methodology: {
      routingVersion: "method-v1" as const, mode: "manual" as const, methodKey: "explainer" as const,
      articleFormat: "auto" as const, targetPlatform: "auto" as const,
      brandLayout: "auto" as const, titleStrategy: "auto" as const,
    },
  } }
  const settings = workflowArticleSettings(selectedClient)
  assert.equal(settings.promptKey, "pitfallGuide")
  assert.equal(settings.methodology.methodKey, "explainer")
  const estimateInput = { clientId: run.clientId, questions: ["原问题"], articleCount: 1, platforms: ["zhihu"], maxCredits: 8 }
  assert.equal(estimateWorkflowArticleCredits(selectedClient, estimateInput), 8, "saved methodology uses its original routed article price")
  assert.equal(estimateWorkflowArticleCredits({ ...selectedClient, articleGeneration: { ...selectedClient.articleGeneration, methodology: undefined } }, estimateInput), 5, "the saved expert-answer prompt retains its five-credit price")
  const planInput = { count: 1, topicMode: "questions" as const, coreQuestion: "原问题", keywords: "", questionTasks: [{ question: "原问题", targetPlatform: "zhihu" as const, promptKey: settings.promptKey }] }
  assert.throws(() => planArticleBatch(planInput), /补足到 2 个/, "public batch minimum remains unchanged")
  const single = planArticleBatch({ ...planInput, allowSingle: true })
  assert.equal(single.length, 1)
  assert.equal(single[0].topic, "原问题")
  assert.equal(single[0].targetPlatform, "zhihu")
  assert.equal(single[0].promptKey, "pitfallGuide")

  // Inspect the real adapter at its persisted-payload boundary, before any model task is created.
  const contentStep = { ...run.steps[0], id: "content", data: {}, children: [] } as GeoWorkflowRun["steps"][number]
  const handoffRun: GeoWorkflowRun = { ...run, clientSnapshot: selectedClient,
    input: { ...run.input, modelProvider: "qwen", model: "qwen-plus", articleCount: 1 },
    steps: [
      { ...run.steps[0], id: "strategy", data: { result: {
        project_name: "fixture", profile: { brand_or_product: "fixture", audience: "STRATEGY-AUDIENCE-4731",
          advantages: ["STRATEGY-ADVANTAGE-4731"], terms: ["STRATEGY-TERM-4731"] },
        keyword_strategy: { core_keywords: [{ keyword: "STRATEGY-KEYWORD-4731" }] },
      } } },
      { ...run.steps[0], id: "planning", data: { allocations: [{ platform: "zhihu", questions: ["原问题"],
        questionTasks: [{ materialId: "aqm_selected", question: "原问题", keyword: "SELECTED_KEYWORD", matchedAdvantage: "SELECTED_ADVANTAGE" }],
        requestId: "fixture-article-request" }] } },
      contentStep,
    ],
  }
  await assert.rejects(businessDependencies.execute(handoffRun, contentStep, async patch => {
    Object.assign(contentStep, patch)
    throw new Error("fixture persisted payload boundary")
  }), /fixture persisted payload boundary/)
  const captured = (contentStep.data.payload as { batches: Array<{ basePayload: Record<string, unknown>; questionTasks: Array<Record<string, unknown>> }> }).batches[0]
  assert.equal(captured.basePayload.keywords, "", "global strategy keywords must not enter every article")
  assert.equal(captured.basePayload.audience, "STRATEGY-AUDIENCE-4731")
  assert.equal(captured.basePayload.advantages, "")
  assert.equal(captured.questionTasks[0].materialId, "aqm_selected")
  assert.equal(captured.questionTasks[0].keyword, "SELECTED_KEYWORD")
  assert.equal(captured.questionTasks[0].matchedAdvantage, "SELECTED_ADVANTAGE")
  assert.equal(captured.questionTasks[0].question, "原问题", "strategy handoff must keep the authorized question")
  assert.equal(captured.basePayload.promptKey, "pitfallGuide")
  assert.equal((captured.basePayload.methodology as { methodKey: string }).methodKey, "explainer")

  const require = createRequire(import.meta.url)
  const { Store } = require("../integrations/local-publisher/store.cjs")
  const publisherDirectory = join(directory, "publisher")
  let store = new Store(publisherDirectory)
  try {
    const account = store.addAccount("owner", "CSDN", "fixture")
    const article = store.saveArticle("owner", { title: "fixture", markdown: "fixture", html: "<p>fixture</p>" })
    const input = { accountIds: [account.id], articleIds: [article.id], mode: "draft", requestKey: "stable-fixture-request" }
    const original = store.createBatch("owner", input)
    store.close(); store = new Store(publisherDirectory)
    const recovered = store.lookupBatch("owner", input.requestKey)
    assert.equal(recovered.id, original.id)
    assert.equal(recovered.tasks.length, 1)
    assert.equal(store.lookupBatch("another-owner", input.requestKey), null, "request lookup must keep tenant isolation")
    assert.equal(store.createBatch("owner", input).id, original.id)
    assert.equal(store.lookupBatch("owner", input.requestKey).tasks.length, 1)
    assert.equal(JSON.stringify(recovered).includes("snapshot"), false, "lookup must expose task receipts only")
  } finally { store.close() }
  console.log("PASS workflow cancellation settlement: wallet failure, terminal retry, exact refund, durable owner-scoped batch lookup")
} finally {
  kv.incrby = originalIncrement
  globalThis.fetch = originalFetch
  await closeKvConnection?.()
  rmSync(directory, { recursive: true, force: true })
}
