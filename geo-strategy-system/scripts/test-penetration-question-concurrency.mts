import { seedPenetrationSearchAccount } from "./fixtures/penetration-search-account.mjs"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { PenetrationItem } from "../src/types"

const directory = mkdtempSync(join(tmpdir(), "geo-question-concurrency-"))
delete process.env.DATABASE_URL
delete process.env.REDIS_URL
Object.assign(process.env, {
  KV_BACKEND: "file", LOCAL_KV_FILE: join(directory, "kv.json"),
  WORKSPACE_STORE: "file", WORKSPACE_FILE: join(directory, "workspace.json"),
  TEAM_STORE: "file", TEAM_FILE: join(directory, "teams.json"),
  PENETRATION_HISTORY_STORE: "file", PENETRATION_HISTORY_FILE: join(directory, "history.json"),
  TASK_CENTER_STORE: "kv", TASK_QUEUE_BACKEND: "local",
  PENETRATION_SCHEDULER_V2: "false", PENETRATION_SCHEDULER_V3: "false",
  PENETRATION_JOB_CONCURRENCY: "2", PENETRATION_JOB_PER_USER_CONCURRENCY: "2",
  AI_CONFIG_ENCRYPTION_KEY: "fixture-question-concurrency", CREDITS_INITIAL: "50", PORT: "3000",
})

const { saveAiCredential, setAiCredentialEnabled, updateAiCredentialHealth } = await import("../src/lib/ai-credential-store")
const { BackgroundJobRequestError, createIdempotentApiJob } = await import("../src/lib/background-job-client")
const { listCreditLedgerForUser } = await import("../src/lib/credit-ledger")
const { getCredits } = await import("../src/lib/credits")
const { PenetrationJobSubmissionError, submitPenetrationJob } = await import("../src/lib/penetration/job-creation")
const { cancelPenetrationJob, getPenetrationJob, getPenetrationQueueSnapshot } = await import("../src/lib/penetration/jobs")
const { buildPenetrationBatchResult } = await import("../src/lib/penetration/result-merge")
const { estimateFeatureCredits } = await import("../src/lib/pricing")
const { createWorkspaceClient, listWorkspaceClients } = await import("../src/lib/workspace-store")

const owner = "question-rerun-owner"
const clientId = "question-rerun-client"
const ourBrand = "测试品牌"
const [first, equivalent, second, untouched] = ["产品 Ａ 怎么选？", "产品   A 怎么选?", "如何验货？", "质保多久？"]
const questions = [first, equivalent, second, untouched]
const common = { actorUserId: owner, clientId, ourBrand, models: ["qwen"], samplesPerQuestion: 1 }
const cost = estimateFeatureCredits("penetrationSlot", 1)
const accepted = new Set<string>()
const waiting = new Map<string, () => void>()
const failures = new Set<string>()
let cleaningUp = false

function answer(question: string, runId: string, index: number): PenetrationItem {
  const sampleId = `${runId}_qwen_${index + 1}`
  return {
    question, sampleId, answer: `${question} 的回答 ${sampleId}`, mentionedBrands: [], topRecommended: null, hitOur: false,
    searchMode: "native_web", promptPurity: "raw_question_only", requestAuditVerified: true,
    webExecutionVerified: true, webVerified: true, providerRequestIds: [sampleId],
    searchSources: [{ title: "检测依据", url: `https://example.com/news/${sampleId}`, snippet: "检测依据", domain: "example.com", query: question }],
    extraction: { status: "succeeded", attempts: 1, version: 2 },
  }
}

const originalFetch = globalThis.fetch
globalThis.fetch = async (url, init) => {
  assert.equal(String(url), "http://127.0.0.1:3000/api/penetration")
  const body = JSON.parse(String(init?.body)) as { runId: string; questions: string[]; sampleStart: number; models: string[] }
  assert.deepEqual(body.models, ["qwen"])
  if (!cleaningUp) await new Promise<void>(resolve => waiting.set(body.runId, resolve))
  waiting.delete(body.runId)
  return Response.json({
    generatedAt: new Date().toISOString(),
    byModel: { qwen: failures.has(body.runId) ? [] : body.questions.map((q, i) => answer(q, body.runId, body.sampleStart + i)) },
    modelErrors: failures.has(body.runId) ? { qwen: "HTTP 403" } : {},
  })
}

async function until(label: string, check: () => boolean | Promise<boolean>) {
  const end = Date.now() + 8_000
  while (Date.now() < end) {
    if (await check()) return
    await delay(15)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function workspace() {
  const clients = await listWorkspaceClients(owner)
  return clients.find(entry => entry.client.id === clientId)!.client
}

function rerun(question: string) {
  return { ...common, requestId: randomUUID(), operation: "question_rerun" as const, rerunMode: "overwrite", questions: [question] }
}

async function submit(input: Parameters<typeof submitPenetrationJob>[0]) {
  const { job } = await submitPenetrationJob(input)
  accepted.add(job.id)
  return job
}

function busy(error: unknown): error is InstanceType<typeof PenetrationJobSubmissionError> {
  return error instanceof PenetrationJobSubmissionError && error.status === 409 && error.name === "PENETRATION_CLIENT_BUSY"
}

async function terminal(id: string) {
  await until(id, async () => {
    const job = await getPenetrationJob(id, owner)
    return Boolean(job && job.status !== "queued" && job.status !== "running")
  })
  return (await getPenetrationJob(id, owner))!
}

try {
  const credential = await saveAiCredential({
    vendor: "qwen", name: "测试千问", accountLabel: "fixture", apiKey: "fixture-only",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", chatPath: "/chat/completions", enabled: false,
    allowedModels: ["qwen-plus"], allowedModules: ["penetration"], declaredCapabilities: ["chat", "native_web", "auditable_sources"],
  }, owner)
  await updateAiCredentialHealth(credential.id, {
    status: "healthy", verifiedCapabilities: ["chat", "native_web", "auditable_sources"], verifiedWebModels: ["qwen-plus"],
  })
  await setAiCredentialEnabled(credential.id, true, owner)
  await seedPenetrationSearchAccount(owner)
  const base = buildPenetrationBatchResult({
    operation: "replace", incomingByModel: { qwen: questions.map((q, i) => answer(q, "original", i)) },
    ourBrand, brandAliases: [], competitors: [], generatedAt: "2026-01-01T00:00:00.000Z",
  })
  await createWorkspaceClient(owner, {
    id: clientId, name: ourBrand, ourBrand, selectedModels: ["qwen"], questions, penetration: base,
    penetrationRerunJobIds: Array.from({ length: 12 }, (_, i) => `pjob_expired_question_${i}`),
  })
  const startingBalance = await getCredits(owner)
  const q1 = rerun(first)
  const q2 = rerun(second)
  const a = await submit(q1)
  await until("first question in flight", () => waiting.has(q1.requestId))
  const b = await submit(q2)
  await until("second question in flight", () => waiting.has(q2.requestId))
  assert.notEqual(a.id, b.id)
  assert.deepEqual(new Set((await workspace()).penetrationRerunJobIds), new Set([a.id, b.id]))
  assert.equal(await getCredits(owner), startingBalance - 2 * cost)
  const ledger = await listCreditLedgerForUser(owner)
  for (const question of [first, equivalent]) {
    await assert.rejects(submit(rerun(question)), error => busy(error) && error.details?.jobId === a.id)
  }
  for (const operation of ["replace", "append", "model_rerun"] as const) {
    await assert.rejects(submit({ ...common, requestId: randomUUID(), operation, questions }), busy)
  }
  assert.equal((await submit(q1)).id, a.id, "replaying the original request reuses its running job")
  assert.deepEqual(await listCreditLedgerForUser(owner), ledger, "rejected requests and a replay create no credit entries")

  waiting.get(q1.requestId)!()
  waiting.get(q2.requestId)!()
  const completed = await Promise.all([terminal(a.id), terminal(b.id)])
  assert.deepEqual(completed.map(job => [job.status, job.modelRerun?.decision]), [["succeeded", "applied"], ["succeeded", "applied"]])
  const report = (await workspace()).penetration!
  assert.deepEqual(report.byModel.qwen?.map(item => item.sampleId), [
    `${q1.requestId}_qwen_1`, "original_qwen_2", `${q2.requestId}_qwen_1`, "original_qwen_4",
  ])
  assert.deepEqual(new Set(report.modelReruns?.map(record => record.jobId)), new Set([a.id, b.id]))
  assert.equal(report.aggregated.totalSlots, base.aggregated.totalSlots)

  // Two clicks can meet at the short creation lock. The caller retries its original request ID.
  const pair = [rerun(first), rerun(second)]
  const submitted = await Promise.allSettled(pair.map(submit))
  const jobs = await Promise.all(submitted.map((result, i) => {
    if (result.status === "fulfilled") return result.value
    if (!busy(result.reason)) throw result.reason
    return submit(pair[i])
  }))
  await until("second pair in flight", () => pair.every(input => waiting.has(input.requestId)))
  const [cancelled, blocked] = jobs
  assert.equal((await cancelPenetrationJob(cancelled.id, owner))?.status, "cancelled")
  waiting.get(pair[0].requestId)!()
  assert.equal((await getPenetrationJob(blocked.id, owner))?.status, "running")
  assert.equal(await getCredits(owner), startingBalance - 3 * cost, "cancelling one job leaves the other reservation in place")
  failures.add(pair[1].requestId)
  waiting.get(pair[1].requestId)!()
  assert.equal((await terminal(blocked.id)).status, "blocked")
  await cancelPenetrationJob(cancelled.id, owner)
  assert.equal(await getCredits(owner), startingBalance - 2 * cost)
  const refunds = (await listCreditLedgerForUser(owner)).filter(entry => entry.type === "usage_refund")
  assert.deepEqual(refunds.map(entry => entry.sourceId).sort(), jobs.map(job => job.id).sort())
  assert.ok(refunds.every(entry => entry.delta === cost))
  assert.deepEqual((await workspace()).penetration, report)
  assert.deepEqual(new Set((await workspace()).penetrationRerunJobIds), new Set([a.id, b.id]))

  // A duplicate must not retry after the earlier paid job finishes. A temporary creation lock can retry.
  const options = { endpoint: "/api/penetration/jobs", payload: rerun(first), requestId: randomUUID(), label: "单题重测", maxAttempts: 2 }
  const attempts: string[] = []
  let blockingJob: string | undefined = a.id
  const batchFetch = globalThis.fetch
  Object.defineProperty(globalThis, "window", { configurable: true, value: Object.assign(new EventTarget(), { setTimeout, clearTimeout }) })
  try {
    globalThis.fetch = async (_url, init) => {
      attempts.push(JSON.parse(String(init?.body)).requestId)
      return attempts.length === 1
        ? Response.json({ error: "检测任务正在运行", code: "PENETRATION_CLIENT_BUSY", jobId: blockingJob }, { status: 409 })
        : Response.json({ id: b.id }, { status: 202 })
    }
    await assert.rejects(createIdempotentApiJob(options), error => error instanceof BackgroundJobRequestError && !error.retryable)
    assert.deepEqual(attempts, [options.requestId])
    blockingJob = undefined
    attempts.length = 0
    assert.deepEqual(await createIdempotentApiJob(options), { id: b.id })
    assert.deepEqual(attempts, [options.requestId, options.requestId])
  } finally {
    Reflect.deleteProperty(globalThis, "window")
    globalThis.fetch = batchFetch
  }
  console.log("PASS overlapping question submissions, duplicate exclusion, concurrent report merge, isolated refunds and client retries")
} finally {
  cleaningUp = true
  for (const release of waiting.values()) release()
  try {
    await Promise.all([...accepted].map(terminal))
    await until("worker cleanup", () => getPenetrationQueueSnapshot().active === 0)
  } finally {
    globalThis.fetch = originalFetch
    rmSync(directory, { recursive: true, force: true })
  }
}
