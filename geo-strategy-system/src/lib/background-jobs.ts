import "server-only"

import {
  ArticleModelWaitError,
  prepareArticleModelSelection,
  type ArticleModelWaitReason,
} from "@/lib/article-model-runtime"

import { articleCheckpointContext, type ArticleCheckpoint } from "@/lib/article-checkpoint"
import { randomUUID } from "crypto"
import { gzipSync, gunzipSync } from "zlib"
import { NextRequest } from "next/server"
import { kv } from "@/lib/kv"
import { acquireJobSettlementLock } from "@/lib/distributed-concurrency"
import { syncBackgroundJobTask } from "@/lib/task-center/adapters"
import {
  clearTaskCancellation,
  registerTaskAbortController,
  signalTaskCancellation,
} from "@/lib/task-cancellation"
import {
  dispatchDurableTaskOrFallback,
  durableTaskQueueEnabled,
  type TaskWorkerOutcome,
} from "@/lib/task-queue"
import { createInternalApiHeaders } from "@/lib/internal-api"
import { estimateFeatureCredits } from "@/lib/pricing"
import { resolveBackgroundTask } from "@/lib/background-job-definitions"
import { jobIdFromRequest, jobPayloadHash, releaseJobRequestClaim } from "@/lib/job-request-idempotency"
import { contentJobActors, getContentPremiumSubscription, reservePremiumContentJobs, type ContentJobAccount } from "@/lib/premium/content-billing"
import { handoffPremiumContentJob, startPremiumContentReconciliation } from "@/lib/premium/job-handoff"
import {
  getPremiumOperation, PremiumStoreError, releasePremiumOperation, settlePremiumOperation,
  type PremiumOperationRef, type PremiumSubscription,
} from "@/lib/premium/store"
import {
  refundReservedCredits,
  reserveCreditsForUser,
  settleReservedCredits,
  type CreditReservation,
} from "@/lib/with-credits"
import { buildBackgroundSystemOutputRecord } from "@/lib/system-output/builders"
import { saveSystemOutputRecord } from "@/lib/system-output/store"
import { getWorkspaceClientSections, listWorkspaceClients, mutateWorkspaceClientLatest } from "@/lib/workspace-store"
import { formatAudiencePersona, normalizeAudiencePersonas, requireConfirmedAudiencePersona, withoutAudiencePersonas } from "@/lib/audience-personas"
import { buildKnowledgeContext, normalizeClientKnowledgeBase, selectKnowledgeAssets } from "@/lib/client-knowledge-base"
import {
  applyBackgroundJobToClient,
  supportsBackgroundWorkspacePersistence,
  type BackgroundWorkspacePhase,
} from "@/lib/background-job-workspace-state"
import type {
  BackgroundJobKind,
  BackgroundJobRecord,
} from "@/types"

export {
  estimateBackgroundJob,
  isBackgroundJobKind,
  type BackgroundJobEstimate,
} from "@/lib/background-job-definitions"

type JobReservation = CreditReservation | { premium: PremiumOperationRef }

type StoredBackgroundJob = BackgroundJobRecord & {
  ownerUserId: string
  billingUserId?: string
  runtimeUserId?: string
  workspaceOwnerUserId?: string
  teamId?: string
  payloadGzip: string
  endpoint: string
  reservation: JobReservation
  inputDigest?: string
  creditCost: number
  creditsSettledAt?: string
  articleWaitStartedAt?: string
  articleWaitReason?: ArticleModelWaitReason
  articleRetryAt?: string
  articleCheckpoint?: ArticleCheckpoint
}

export type CreateBackgroundJobResult =
  | { ok: true; job: BackgroundJobRecord; reused: boolean }
  | { ok: false; response: Response }

export type CreateBackgroundJobsBatchResult =
  | { ok: true; jobs: BackgroundJobRecord[] }
  | { ok: false; response: Response }

const JOB_TTL_SECONDS = 60 * 60 * 24 * 7
const IDEMPOTENCY_CLAIM_SECONDS = 120
const MAX_PAYLOAD_BYTES = 22 * 1024 * 1024
const JOB_TIMEOUT_MS = 15 * 60 * 1000
// A cooling route may be broken, so waiting is capped tightly. A capacity wait
// means healthy accounts are busy with other articles: the queue is moving,
// so it gets a longer, configurable cap instead of failing paid drafts.
const ARTICLE_COOLDOWN_WAIT_MS = JOB_TIMEOUT_MS
function articleCapacityWaitMs(): number {
  const minutes = Number(process.env.ARTICLE_CAPACITY_WAIT_MINUTES)
  return Math.max(15, Math.min(240, Number.isFinite(minutes) && minutes > 0 ? minutes : 60)) * 60_000
}
function articleWaitLimitMs(reason: ArticleModelWaitReason | undefined): number {
  return reason === "capacity" ? articleCapacityWaitMs() : ARTICLE_COOLDOWN_WAIT_MS
}
function articleWaitExpiredMessage(reason: ArticleModelWaitReason | undefined): string {
  return reason === "capacity"
    ? `模型账号持续繁忙，排队已超过 ${Math.round(articleCapacityWaitMs() / 60_000)} 分钟，积分已退回；请稍后重试或在后台增加该型号的账号并发`
    : "模型线路等待恢复已超过 15 分钟，请检查账号状态后重试"
}
const JOB_RUN_LEASE_SECONDS = Math.ceil(JOB_TIMEOUT_MS / 1000) + 120
const PENDING_SET_KEY = "geo:background-jobs:pending"
const MAX_ATTEMPTS = 2
const MAX_GENERAL_CONCURRENT_JOBS = Math.max(
  1,
  Math.min(4, Math.floor(Number(process.env.BACKGROUND_JOB_CONCURRENCY) || 2)),
)
const MAX_ARTICLE_CONCURRENT_JOBS = Math.max(
  1,
  Math.min(6, Math.floor(Number(process.env.ARTICLE_BACKGROUND_JOB_CONCURRENCY) || 4)),
)
const MAX_TOTAL_CONCURRENT_JOBS = Math.max(
  2,
  Math.min(
    8,
    Math.floor(Number(process.env.BACKGROUND_JOB_TOTAL_CONCURRENCY)
      || Math.max(MAX_GENERAL_CONCURRENT_JOBS, MAX_ARTICLE_CONCURRENT_JOBS + 1)),
  ),
)

const memoryJobs = new Map<string, StoredBackgroundJob>()
const activeJobs = new Set<string>()
const activeArticleJobs = new Set<string>()
const activeGeneralJobs = new Set<string>()
const scheduledJobs = new Set<string>()
const pendingArticleJobs: string[] = []
const pendingGeneralJobs: string[] = []
const activeControllers = new Map<string, AbortController>()
const outputSavingJobs = new Set<string>()

const jobKey = (id: string) => `geo:background-jobs:${id}`
const jobLeaseKey = (id: string) => `geo:background-job-leases:${id}`
const requestKey = (ownerUserId: string, kind: BackgroundJobKind, requestId: string) =>
  `geo:background-job-requests:${ownerUserId}:${kind}:${requestId}`

function nowIso(): string {
  return new Date().toISOString()
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error || "未知错误")
  return message
    .replace(/sk-[A-Za-z0-9_.*-]{6,}/g, "sk-***")
    .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, "Bearer ***")
    .replace(/\s+/g, " ")
    .slice(0, 600)
}

function isRetryable(error: unknown): boolean {
  return /(408|425|429|500|502|503|504|timeout|timed out|超时|ECONN|fetch failed|network|socket|temporar)/i.test(
    safeError(error),
  )
}

function encodePayload(payload: unknown): string {
  const json = JSON.stringify(payload)
  const size = Buffer.byteLength(json)
  if (size > MAX_PAYLOAD_BYTES) {
    throw new Error("本次任务资料超过 22MB，请减少单次上传文件后重试")
  }
  return gzipSync(Buffer.from(json)).toString("base64")
}

function decodePayload(payloadGzip: string): unknown {
  return JSON.parse(gunzipSync(Buffer.from(payloadGzip, "base64")).toString("utf8"))
}

function toPublicJob(job: StoredBackgroundJob): BackgroundJobRecord {
  const publicJob: Partial<StoredBackgroundJob> = { ...job }
  delete publicJob.ownerUserId
  delete publicJob.billingUserId
  delete publicJob.runtimeUserId
  delete publicJob.workspaceOwnerUserId
  delete publicJob.teamId
  delete publicJob.payloadGzip
  delete publicJob.endpoint
  delete publicJob.reservation
  delete publicJob.inputDigest
  delete publicJob.creditCost
  delete publicJob.articleWaitStartedAt
  delete publicJob.articleWaitReason
  delete publicJob.articleRetryAt
  delete publicJob.articleCheckpoint
  delete publicJob.creditsSettledAt
  return publicJob as BackgroundJobRecord
}

async function saveJob(job: StoredBackgroundJob): Promise<void> {
  memoryJobs.set(job.id, job)
  await kv.set(jobKey(job.id), job, { ex: JOB_TTL_SECONDS })
  await syncBackgroundJobTask(job)
  try {
    if (["succeeded", "failed", "cancelled"].includes(job.status) && !premiumSettlementPending(job)) {
      await kv.srem(PENDING_SET_KEY, job.id)
    } else {
      await kv.sadd(PENDING_SET_KEY, job.id)
    }
  } catch (error) {
    console.warn("[background-jobs] pending queue sync failed", job.id, safeError(error))
  }
}

function premiumSettlementPending(job: StoredBackgroundJob): boolean {
  return "premium" in job.reservation && !job.creditsSettledAt && ["succeeded", "failed", "cancelled"].includes(job.status)
}

async function getStoredJob(id: string): Promise<StoredBackgroundJob | null> {
  const memory = memoryJobs.get(id)
  try {
    const stored = await kv.get<StoredBackgroundJob>(jobKey(id))
    if (stored) {
      memoryJobs.set(id, stored)
      return stored
    }
  } catch (error) {
    console.warn("[background-jobs] KV read failed, using memory fallback:", safeError(error))
  }
  return memory || null
}

async function patchJob(
  id: string,
  patch: Partial<StoredBackgroundJob>,
): Promise<StoredBackgroundJob | null> {
  const current = await getStoredJob(id)
  if (!current) return null
  if (
    ["succeeded", "failed", "cancelled"].includes(current.status)
    && patch.status
    && patch.status !== current.status
  ) return current
  const next = { ...current, ...patch, updatedAt: nowIso() }
  await saveJob(next)
  return next
}

async function persistBackgroundJobInWorkspace(
  job: StoredBackgroundJob,
  phase: BackgroundWorkspacePhase,
): Promise<boolean> {
  if (!supportsBackgroundWorkspacePersistence(job.kind)) return false
  const userId = String(job.workspaceOwnerUserId || job.ownerUserId || "").trim()
  if (!userId || !job.clientId) return false
  try {
    const payload = decodePayload(job.payloadGzip)
    const saved = await mutateWorkspaceClientLatest({
      userId,
      clientId: job.clientId,
      mutate: current => {
        const patch = applyBackgroundJobToClient(current, toPublicJob(job), phase, payload)
        return patch ? { patch } : null
      },
    })
    return Boolean(saved)
  } catch (error) {
    console.error("[background-jobs] workspace result persistence failed", job.id, safeError(error))
    return false
  }
}

function createsDurableModuleOutput(kind: BackgroundJobKind): kind is Exclude<BackgroundJobKind, "queryGeneration"> {
  return kind !== "queryGeneration"
}

type BackgroundOutputPatch = Pick<
  BackgroundJobRecord,
  "outputRecordId" | "outputSavedAt" | "outputSavePending"
>

async function persistSuccessfulOutput(
  job: StoredBackgroundJob,
): Promise<BackgroundOutputPatch> {
  if (!createsDurableModuleOutput(job.kind) || job.result === undefined) return {}
  if (job.outputSavedAt) {
    return {
      outputRecordId: job.outputRecordId,
      outputSavedAt: job.outputSavedAt,
      outputSavePending: false,
    }
  }
  if (outputSavingJobs.has(job.id)) {
    return {
      outputRecordId: job.outputRecordId,
      outputSavePending: true,
    }
  }

  outputSavingJobs.add(job.id)
  try {
    const workspaceOwnerUserId = job.workspaceOwnerUserId || job.ownerUserId
    const request = decodePayload(job.payloadGzip)
    const client = (await listWorkspaceClients(workspaceOwnerUserId))
      .find(item => item.client.id === job.clientId)?.client
    const completedAt = job.finishedAt || nowIso()
    const saved = await saveSystemOutputRecord(
      workspaceOwnerUserId,
      buildBackgroundSystemOutputRecord({
        ownerUserId: workspaceOwnerUserId,
        actorUserId: job.ownerUserId,
        taskId: job.id,
        clientId: job.clientId,
        clientName: client?.name?.trim() || job.clientId,
        kind: job.kind,
        request,
        result: job.result,
        createdAt: job.createdAt,
        completedAt,
      }),
    )
    return {
      outputRecordId: saved.record.id,
      outputSavedAt: nowIso(),
      outputSavePending: false,
    }
  } catch (error) {
    console.error("[background-jobs] system output persistence failed", job.id, safeError(error))
    return {
      outputRecordId: job.outputRecordId,
      outputSavePending: true,
    }
  } finally {
    outputSavingJobs.delete(job.id)
  }
}

async function persistSuccessfulOutputToJob(
  job: StoredBackgroundJob,
): Promise<StoredBackgroundJob> {
  const outputPatch = await persistSuccessfulOutput(job)
  if (Object.keys(outputPatch).length === 0) return job
  return await patchJob(job.id, outputPatch) || { ...job, ...outputPatch }
}

async function waitForClaimedJob(
  ownerUserId: string,
  kind: BackgroundJobKind,
  requestId: string,
): Promise<StoredBackgroundJob | null> {
  const key = requestKey(ownerUserId, kind, requestId)
  for (let attempt = 0; attempt < 20; attempt++) {
    const pointer = await kv.get<string>(key)
    if (pointer && !pointer.startsWith("pending:")) {
      const job = await getStoredJob(pointer)
      if (job?.ownerUserId === ownerUserId) return job
    }
    await sleep(100)
  }
  return null
}

async function settleJobCredits(jobId: string, successful: boolean): Promise<void> {
  // The web process (cancel) and the worker process (completion or abort) can
  // settle the same job at once; the lock must be shared across processes or
  // both would see creditsSettledAt unset and refund twice.
  const release = await acquireJobSettlementLock("background", jobId)
  try {
    const job = await getStoredJob(jobId)
    if (!job || job.creditsSettledAt) return
    const shouldCharge = successful && job.status !== "cancelled"
    if ("premium" in job.reservation) {
      const ref = job.reservation.premium
      if (shouldCharge) {
        await settlePremiumOperation({ ...ref, result: { jobId, kind: job.kind } })
      } else {
        await releasePremiumOperation(ref)
      }
    } else if (shouldCharge) {
      await settleReservedCredits(job.reservation, job.creditCost)
    } else {
      await refundReservedCredits(job.reservation)
    }
    await patchJob(jobId, {
      creditsSettledAt: nowIso(),
      creditsRefunded: !shouldCharge,
    })
  } finally {
    await release()
  }
}

function internalBaseUrls(): string[] {
  return Array.from(new Set([
    `http://127.0.0.1:${process.env.PORT || "3000"}`,
    process.env.GEO_INTERNAL_BASE_URL?.trim().replace(/\/+$/, ""),
    process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/+$/, ""),
  ].filter((value): value is string => Boolean(value))))
}

async function readJsonResponse(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text.trim()) throw new Error(`后台任务未返回数据（HTTP ${response.status}）`)
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`后台任务返回格式异常（HTTP ${response.status}）`)
  }
}

export function isDirectBackgroundJobKind(
  kind: BackgroundJobKind,
): kind is Extract<BackgroundJobKind, "research" | "competitorCompare" | "articleGeneration"> {
  return kind === "research" || kind === "competitorCompare" || kind === "articleGeneration"
}

function directTaskUserError(kind: BackgroundJobKind, error: unknown): Error {
  const message = safeError(error)
  if (/\u7528\u6237\u5df2\u505c\u6b62\u4efb\u52a1/.test(message)) return new Error("用户已停止任务")
  if (error instanceof ArticleModelWaitError) return error
  if (kind === "articleGeneration") return new Error(message)
  if (/未达到生成可审计报告的最低标准|请补充更准确的主体/.test(message)) {
    return new Error(message)
  }
  if (/billing|overdue|欠费|余额不足|account.*balance/i.test(message)) {
    return new Error("豆包账号当前不可用，本次任务已停止并退回积分，请稍后重试。")
  }
  if (/timeout|timed out|超时|abort|fetch failed|network|socket/i.test(message)) {
    return new Error("豆包响应时间较长，本次任务未能完成，系统已退回积分。请稍后重试。")
  }
  if (/JSON|字段|引用|蓝图|证据绑定|数据格式/i.test(message)) {
    return new Error("豆包本次返回的报告结构不完整，系统自动重试后仍未通过校验，已退回积分。")
  }
  return new Error(
    kind === "research"
      ? "调研任务未能完成，系统已退回积分，请稍后重试。"
      : "竞品对比任务未能完成，系统已退回积分，请稍后重试。",
  )
}

async function executeDirectBackgroundRequest(
  job: StoredBackgroundJob,
  payload: unknown,
): Promise<unknown> {
  const startedAt = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), JOB_TIMEOUT_MS)
  activeControllers.set(job.id, controller)
  const unregisterTaskController = registerTaskAbortController(
    "background",
    job.id,
    controller,
  )
  let progressPercent = 10
  let progressQueue: Promise<unknown> = Promise.resolve()
  const onProgress = (percent: number, stage: string): Promise<void> => {
    const nextPercent = Math.max(progressPercent, Math.min(95, Math.round(percent)))
    progressPercent = nextPercent
    progressQueue = progressQueue.then(async () => {
      const current = await getStoredJob(job.id)
      if (!current || current.status === "cancelled") {
        controller.abort()
        throw new Error("用户已停止任务")
      }
      await patchJob(job.id, { progressPercent: nextPercent, stage })
    })
    return progressQueue.then(() => undefined)
  }

  try {
    if (job.kind === "articleGeneration") {
      const input = record(payload)
      if (input.promptKey === "rewrite" && typeof input.assistantRevisionSource === "string") {
        await onProgress(20, "正在精简原稿")
        const { executeAssistantShortening } = await import("@/lib/workspace-assistant/operations")
        return await executeAssistantShortening({
          userId: job.ownerUserId, clientId: job.clientId, teamId: job.teamId,
          ownerId: job.workspaceOwnerUserId || job.ownerUserId, billingUserId: job.billingUserId || job.ownerUserId,
          payload: input, signal: controller.signal,
        })
      }
      await onProgress(15, "正在生成文章")
      const { POST } = await import("@/app/api/article-generation/route")
      // Keep the same validation, runtime user and credit bypass without replaying a paid pipeline over HTTP.
      const response = await articleCheckpointContext.run({
        jobId: job.id,
        checkpoint: job.articleCheckpoint,
        save: async checkpoint => {
          // A saved stage is progress: later waits start a fresh clock
          // instead of inheriting time spent before the draft existed.
          const saved = await patchJob(job.id, {
            articleCheckpoint: checkpoint,
            partialArticle: checkpoint.repairedDraft || checkpoint.draft,
            articleWaitStartedAt: undefined,
            articleWaitReason: undefined,
          })
          if (!saved) throw new Error("文章任务不存在")
        },
      }, () => POST(new NextRequest("http://localhost/api/article-generation", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...createInternalApiHeaders("background-job", job.runtimeUserId || job.ownerUserId),
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      })))
      const result = await readJsonResponse(response)
      if (!response.ok) {
        if (record(result).code === "ARTICLE_MODEL_WAIT") {
          throw new ArticleModelWaitError(
            String(record(result).error),
            record(result).waitReason === "capacity" ? "capacity" : "cooldown",
          )
        }
        throw new Error(String(record(result).error || `文章任务执行失败（HTTP ${response.status}）`))
      }
      controller.signal.throwIfAborted()
      console.info("[background-jobs] direct task completed", job.id, job.kind, `${Date.now() - startedAt}ms`)
      return result
    }
    if (job.kind === "research") {
      const { executeResearchTask } = await import("@/app/api/research/route")
      const result = await executeResearchTask(payload, {
        signal: controller.signal,
        onProgress,
      })
      console.info("[background-jobs] direct task completed", job.id, job.kind, `${Date.now() - startedAt}ms`)
      return result
    }
    const { executeCompetitorCompareTask } = await import(
      "@/app/api/competitor-compare/route"
    )
    const result = await executeCompetitorCompareTask(payload, {
      signal: controller.signal,
      onProgress,
    })
    console.info("[background-jobs] direct task completed", job.id, job.kind, `${Date.now() - startedAt}ms`)
    return result
  } catch (error) {
    const current = await getStoredJob(job.id)
    if (current?.status === "cancelled") throw new Error("用户已停止任务")
    console.error("[background-jobs] direct task failed", job.id, safeError(error))
    throw controller.signal.aborted
      ? new Error("后台任务执行超时，系统已退回积分。")
      : directTaskUserError(job.kind, error)
  } finally {
    clearTimeout(timer)
    unregisterTaskController()
    if (activeControllers.get(job.id) === controller) activeControllers.delete(job.id)
  }
}

async function executeInternalRequest(job: StoredBackgroundJob): Promise<unknown> {
  const decodedPayload = decodePayload(job.payloadGzip)
  const payload = job.kind === "imageTextGeneration" || job.kind === "imageTextImage"
    ? {
        ...record(decodedPayload),
        imageTextJob: {
          id: job.id,
          clientId: job.clientId,
          requestId: job.requestId,
          ownerUserId: job.ownerUserId,
          workspaceOwnerUserId: job.workspaceOwnerUserId || job.ownerUserId,
          teamId: job.teamId,
        },
      }
    : decodedPayload
  let lastError: unknown

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    for (const baseUrl of internalBaseUrls()) {
      const current = await getStoredJob(job.id)
      if (!current || current.status === "cancelled") throw new Error("用户已停止任务")

      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), JOB_TIMEOUT_MS)
      activeControllers.set(job.id, controller)
      const unregisterTaskController = registerTaskAbortController(
        "background",
        job.id,
        controller,
      )
      try {
        const response = await fetch(`${baseUrl}${job.endpoint}`, {
          method: "POST",
          cache: "no-store",
          headers: {
            "Content-Type": "application/json",
            ...createInternalApiHeaders("background-job", job.runtimeUserId || job.ownerUserId),
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        })
        const data = await readJsonResponse(response)
        if (!response.ok) {
          const message = record(data).error
          throw new Error(String(message || `后台任务执行失败（HTTP ${response.status}）`))
        }
        return data
      } catch (error) {
        lastError = controller.signal.aborted
          ? new Error("后台任务执行超时")
          : error
      } finally {
        clearTimeout(timer)
        unregisterTaskController()
        if (activeControllers.get(job.id) === controller) activeControllers.delete(job.id)
      }
    }

    if (!isRetryable(lastError) || attempt >= MAX_ATTEMPTS) break
    await sleep(attempt === 1 ? 1500 : 4000)
  }

  throw lastError instanceof Error ? lastError : new Error("后台任务执行失败")
}

async function executeBackgroundRequest(job: StoredBackgroundJob): Promise<unknown> {
  if (isDirectBackgroundJobKind(job.kind)) {
    return executeDirectBackgroundRequest(job, decodePayload(job.payloadGzip))
  }
  return executeInternalRequest(job)
}

async function runJob(jobId: string, kind: BackgroundJobKind): Promise<void> {
  if (activeJobs.has(jobId)) return
  activeJobs.add(jobId)
  const activeKindJobs = kind === "articleGeneration" ? activeArticleJobs : activeGeneralJobs
  activeKindJobs.add(jobId)
  const leaseToken = `${process.pid}:${randomUUID()}`
  let ownsLease = false

  try {
    if (!durableTaskQueueEnabled("background")) {
      ownsLease = Boolean(await kv.set(jobLeaseKey(jobId), leaseToken, {
        nx: true,
        ex: JOB_RUN_LEASE_SECONDS,
      }))
      if (!ownsLease) return
    }

    let job = await getStoredJob(jobId)
    if (!job || ["succeeded", "failed", "cancelled"].includes(job.status)) return
    if ("premium" in job.reservation && job.result === undefined) {
      const receipt = await getPremiumOperation(job.reservation.premium)
      if (receipt?.status !== "reserved") {
        await patchJob(jobId, { status: "failed", stage: "任务没有待结算的预占", finishedAt: nowIso(),
          creditsRefunded: receipt?.status === "released", creditsSettledAt: nowIso() })
        return
      }
    }
    if (job.result === undefined && job.articleRetryAt && Date.parse(job.articleRetryAt) > Date.now()) return
    if (
      job.result === undefined
      && job.articleWaitStartedAt
      && Date.now() - Date.parse(job.articleWaitStartedAt) >= articleWaitLimitMs(job.articleWaitReason)
    ) {
      throw new Error(articleWaitExpiredMessage(job.articleWaitReason))
    }
    job = await patchJob(jobId, {
      status: "running",
      articleRetryAt: undefined,
      progressPercent: 10,
      stage: job.kind === "diagnosis"
        ? "正在读取网站并核验页面结构"
        : "任务正在后台处理",
      startedAt: job.startedAt || nowIso(),
      error: undefined,
    }) || job

    // A recovered article may have finished generation but not output persistence or settlement.
    const result = (job.kind === "articleGeneration" || "premium" in job.reservation) && job.result !== undefined
      ? job.result
      : await executeBackgroundRequest(job)
    const current = await getStoredJob(jobId)
    if (!current || current.status === "cancelled") throw new Error("用户已停止任务")

    const resultJob = await patchJob(jobId, {
      result,
      progressPercent: 100,
      stage: "结果已保存",
    }) || job
    const finishedAt = nowIso()
    const succeededForPersistence: StoredBackgroundJob = {
      ...resultJob,
      status: "succeeded",
      finishedAt,
      updatedAt: finishedAt,
    }
    await persistBackgroundJobInWorkspace(succeededForPersistence, "succeeded")
    const outputPatch = await persistSuccessfulOutput(succeededForPersistence)
    if (Object.keys(outputPatch).length > 0) await patchJob(jobId, outputPatch)
    await settleJobCredits(jobId, true)
    await patchJob(jobId, {
      status: "succeeded",
      finishedAt,
    })
  } catch (error) {
    const current = await getStoredJob(jobId)
    const cancelled = current?.status === "cancelled" || /用户已停止任务/.test(safeError(error))
    if (!cancelled && current?.result !== undefined && "premium" in current.reservation) {
      // The deliverable survived. Reconcile the same receipt after a database
      // interruption, instead of releasing a successful job or invoking AI again.
      console.error("[background-jobs] retrying premium settlement", jobId, safeError(error))
      await patchJob(jobId, { status: "queued", stage: "结果已保存，等待积分结算",
        articleRetryAt: new Date(Date.now() + 10_000).toISOString() })
      return
    }
    if (cancelled) {
      const cancelledAt = current?.finishedAt || nowIso()
      if (current) {
        await persistBackgroundJobInWorkspace({
          ...current,
          status: "cancelled",
          error: "用户已停止任务",
          finishedAt: cancelledAt,
          updatedAt: cancelledAt,
        }, "cancelled")
      }
      await patchJob(jobId, {
        status: "cancelled",
        error: "用户已停止任务",
        finishedAt: cancelledAt,
      })
      await settleJobCredits(jobId, false)
      return
    }

    if (current && error instanceof ArticleModelWaitError) {
      const waitStartedAt = current.articleWaitStartedAt || nowIso()
      const limitMs = articleWaitLimitMs(error.reason)
      if (Date.now() - Date.parse(waitStartedAt) < limitMs) {
        // Tasks that already hold a paid draft retry sooner so new drafts
        // cannot keep taking the only free account ahead of them.
        const retryDelayMs = current.articleCheckpoint ? 10_000 : 30_000
        await patchJob(jobId, {
          status: "queued",
          stage: error.reason === "capacity"
            ? `模型账号正在处理其他文章，排队等待空闲通道（最多 ${Math.round(limitMs / 60_000)} 分钟）`
            : "模型线路暂时不可用，等待恢复后继续（最多 15 分钟）",
          articleWaitStartedAt: waitStartedAt,
          articleWaitReason: error.reason,
          articleRetryAt: new Date(Math.min(Date.now() + retryDelayMs, Date.parse(waitStartedAt) + limitMs)).toISOString(),
          error: undefined,
        })
        return
      }
      // Report why the task ended, not the transient "waiting" message.
      error = new Error(articleWaitExpiredMessage(error.reason))
    }
    console.error("[background-jobs] job failed", jobId, safeError(error))
    const failedAt = nowIso()
    if (current) {
      await persistBackgroundJobInWorkspace({
        ...current,
        status: "failed",
        stage: "任务失败",
        error: safeError(error),
        finishedAt: failedAt,
        updatedAt: failedAt,
      }, "failed")
    }
    await patchJob(jobId, {
      status: "failed",
      stage: "任务失败",
      error: safeError(error),
      finishedAt: failedAt,
    })
    await settleJobCredits(jobId, false)
  } finally {
    if (ownsLease) {
      try {
        const currentLease = await kv.get<string>(jobLeaseKey(jobId))
        if (currentLease === leaseToken) await kv.del(jobLeaseKey(jobId))
      } catch (error) {
        console.warn("[background-jobs] failed to release job lease", jobId, safeError(error))
      }
    }
    activeJobs.delete(jobId)
    activeKindJobs.delete(jobId)
    activeControllers.delete(jobId)
    if (!durableTaskQueueEnabled("background")) {
      const latest = await getStoredJob(jobId)
      if (latest?.status === "queued" && latest.articleRetryAt) {
        const timer = setTimeout(() => scheduleLocalJob(jobId, kind), Math.max(1, Date.parse(latest.articleRetryAt) - Date.now()))
        timer.unref()
      }
    }
    drainQueue()
  }
}

function drainQueue(): void {
  while (activeJobs.size < MAX_TOTAL_CONCURRENT_JOBS) {
    let jobId: string | undefined
    let kind: BackgroundJobKind | undefined

    if (pendingGeneralJobs.length > 0 && activeGeneralJobs.size < MAX_GENERAL_CONCURRENT_JOBS) {
      jobId = pendingGeneralJobs.shift()
      kind = "research"
    } else if (pendingArticleJobs.length > 0 && activeArticleJobs.size < MAX_ARTICLE_CONCURRENT_JOBS) {
      jobId = pendingArticleJobs.shift()
      kind = "articleGeneration"
    } else if (pendingGeneralJobs.length > 0 && activeGeneralJobs.size < MAX_GENERAL_CONCURRENT_JOBS) {
      jobId = pendingGeneralJobs.shift()
      kind = "research"
    }

    if (!jobId || !kind) break
    scheduledJobs.delete(jobId)
    void runJob(jobId, kind)
  }
}

function scheduleLocalJob(jobId: string, kind: BackgroundJobKind): void {
  if (activeJobs.has(jobId) || scheduledJobs.has(jobId)) return
  scheduledJobs.add(jobId)
  if (kind === "articleGeneration") pendingArticleJobs.push(jobId)
  else pendingGeneralJobs.push(jobId)
  drainQueue()
}

async function dispatchBackgroundJob(
  jobId: string,
  kind: BackgroundJobKind,
): Promise<void> {
  await dispatchDurableTaskOrFallback(
    "background",
    jobId,
    () => scheduleLocalJob(jobId, kind),
  )
}

function removePendingJob(jobId: string, kind: BackgroundJobKind): void {
  scheduledJobs.delete(jobId)
  const queue = kind === "articleGeneration" ? pendingArticleJobs : pendingGeneralJobs
  for (let index = queue.length - 1; index >= 0; index -= 1) {
    if (queue[index] === jobId) queue.splice(index, 1)
  }
}

type JobAccount = ContentJobAccount & { kind: BackgroundJobKind }
type JobCharge = {
  id: string
  requestId: string
  definition: ReturnType<typeof resolveBackgroundTask>
  creditCost: number
  inputDigest?: string
}

function subscriptionForJob(args: JobAccount) {
  return Object.hasOwn(contentJobActors, args.kind) ? getContentPremiumSubscription(args) : null
}

function newJobId(args: JobAccount, requestId: string, premium: PremiumSubscription | null) {
  return premium
    ? jobIdFromRequest("bgjob", premium.scope.ownerUserId, JSON.stringify([args.kind, args.clientId, requestId]))
    : `bgjob_${randomUUID().replace(/-/g, "")}`
}

function jobInputDigest(args: JobAccount, payload: unknown, premium: boolean) {
  return jobPayloadHash(premium && args.teamId && args.kind === "knowledgeImport"
    ? { actorUserId: args.ownerUserId, teamId: args.teamId, payload }
    : payload)
}

function reusedJob(job: StoredBackgroundJob, args: JobAccount & { payload: unknown }): CreateBackgroundJobResult {
  if (job.clientId !== args.clientId || job.teamId !== args.teamId ||
    (job.workspaceOwnerUserId || job.ownerUserId) !== (args.workspaceOwnerUserId || args.ownerUserId) ||
    (job.inputDigest && job.inputDigest !== jobInputDigest(args, args.payload, "premium" in job.reservation))) {
    return { ok: false, response: Response.json({ error: "该请求编号已用于其他品牌或任务内容" }, { status: 409 }) }
  }
  return { ok: true, job: toPublicJob(job), reused: true }
}

async function reserveJobCharges(
  args: JobAccount, items: JobCharge[], premium: PremiumSubscription | null, batchId?: string,
): Promise<
  | { ok: true; reservations: JobReservation[]; rollback: (jobs: StoredBackgroundJob[]) => Promise<void> }
  | { ok: false; response: Response }
> {
  if (premium) {
    try {
      const refs = await reservePremiumContentJobs(premium, items.map(item => ({
        kind: args.kind, requestId: item.requestId, featureKey: item.definition.featureKey, inputDigest: item.inputDigest!,
      })))
      return {
        ok: true, reservations: refs.map(ref => ({ premium: ref })),
        rollback: async jobs => {
          for (const [index, job] of jobs.entries()) {
            // A sibling may already have been dispatched. Cancel via its real
            // state so a completed result settles and a queued job cannot run.
            if (!await cancelBackgroundJob(job.id, job.ownerUserId)) await releasePremiumOperation(refs[index])
          }
        },
      }
    } catch (error) {
      if (!(error instanceof PremiumStoreError)) throw error
      return { ok: false, response: Response.json({ error: error.message, code: error.code }, { status: error.status }) }
    }
  }
  const first = items[0]
  const billingUserId = args.billingUserId || args.ownerUserId
  const source = batchId ? "api:article-generation-batches" : "api:background-jobs"
  const metadata = {
    kind: args.kind, clientId: args.clientId, actorUserId: args.ownerUserId, billingUserId,
    workspaceOwnerUserId: args.workspaceOwnerUserId || args.ownerUserId, teamId: args.teamId,
  }
  const guard = await reserveCreditsForUser(billingUserId, items.reduce((sum, item) => sum + item.creditCost, 0), {
    source, sourceId: batchId || first.id, featureKey: first.definition.featureKey,
    description: batchId ? `${first.definition.label} × ${items.length}` : first.definition.label,
    metadata: batchId ? { ...metadata, batchId, units: items.length }
      : { ...metadata, requestId: first.requestId, units: first.definition.units },
  })
  if (!guard.ok) return guard
  const original = guard.reservation
  let monthlyLeft = original.monthlyReserved || 0
  const reservations = batchId ? items.map((item, index) => {
    const amount = original.amount > 0 ? item.creditCost : 0
    const monthlyReserved = Math.min(amount, monthlyLeft)
    monthlyLeft -= monthlyReserved
    return {
      ...original, amount, monthlyReserved, permanentReserved: amount - monthlyReserved,
      ledgerContext: { source, sourceId: item.id, featureKey: item.definition.featureKey,
        description: item.definition.label, metadata: { ...metadata, batchId, position: index + 1, requestId: item.requestId } },
    }
  }) : [original]
  return { ok: true, reservations, rollback: () => refundReservedCredits(original) }
}

export async function createBackgroundJob(args: {
  kind: BackgroundJobKind
  clientId: string
  requestId: string
  payload: unknown
  ownerUserId: string
  billingUserId?: string
  runtimeUserId?: string
  workspaceOwnerUserId?: string
  teamId?: string
}): Promise<CreateBackgroundJobResult> {
  if (!/^[A-Za-z0-9_-]{16,160}$/.test(args.requestId)) {
    return {
      ok: false,
      response: Response.json({ error: "任务请求编号无效，请刷新后重试" }, { status: 400 }),
    }
  }

  if (Object.hasOwn(contentJobActors, args.kind) && record(args.payload).clientId && record(args.payload).clientId !== args.clientId) {
    return { ok: false, response: Response.json({ error: "提交资料品牌与任务品牌不符" }, { status: 409 }) }
  }
  const definition = resolveBackgroundTask(args.kind, args.payload)
  const key = requestKey(args.ownerUserId, args.kind, args.requestId)
  const existingPointer = await kv.get<string>(key)
  if (existingPointer) {
    const existing = existingPointer.startsWith("pending:")
      ? await waitForClaimedJob(args.ownerUserId, args.kind, args.requestId)
      : await getStoredJob(existingPointer)
    if (existing?.ownerUserId === args.ownerUserId) {
      return reusedJob(existing, args)
    }
  }

  const premium = await subscriptionForJob(args)
  let payload = args.payload
  if (args.kind === "keywordTitles") {
    const topic = record(payload).topic
    if (typeof topic !== "string" || !topic.trim() || topic.length > 160) {
      return { ok: false, response: Response.json({ error: "请填写 1–160 字的标题主题" }, { status: 400 }) }
    }
    // A delegated keyword-only seat has no authority to read the owner's private library.
    const ownLibrary = !args.teamId && (!args.workspaceOwnerUserId || args.workspaceOwnerUserId === args.ownerUserId)
    const snapshot = await getWorkspaceClientSections(args.workspaceOwnerUserId || args.ownerUserId, args.clientId, ownLibrary ? ["knowledgeBase"] : [])
    if (!snapshot) return { ok: false, response: Response.json({ error: "品牌不存在" }, { status: 404 }) }
    const core = snapshot.sections.core || {}
    const brandName = String(core.ourBrand || core.name || "")
    const knowledge = normalizeClientKnowledgeBase(snapshot.sections.knowledgeBase?.knowledgeBase, {
      subjectType: core.subjectType === "person" ? "person" : "brand", subjectName: brandName,
    })
    const assets = selectKnowledgeAssets({ knowledgeBase: knowledge, query: topic, limit: 4 })
    payload = { topic: topic.trim(), brandName, knowledgeContext: buildKnowledgeContext(assets, knowledge, { maxContextChars: 3000, maxAssetChars: 700 }) }
  }
  if (args.kind === "articleGeneration") {
    try {
      const input = record(payload)
      let knowledgeBase = input.knowledgeBase
      let audience = input.audience
      if (premium || input.audiencePersonaId) {
        const ownerId = premium?.scope.ownerUserId || args.workspaceOwnerUserId || args.ownerUserId
        const snapshot = await getWorkspaceClientSections(ownerId, args.clientId, ["knowledgeBase"])
        if (!snapshot) return { ok: false, response: Response.json({ error: "品牌已删除" }, { status: 404 }) }
        const core = snapshot.sections.core || {}
        knowledgeBase = snapshot.sections.knowledgeBase?.knowledgeBase
        if (input.audiencePersonaId) {
          const personas = normalizeAudiencePersonas(record(knowledgeBase).audiencePersonas)
          const persona = requireConfirmedAudiencePersona(personas, input.audiencePersonaId)
          if (persona) {
            audience = formatAudiencePersona(persona)
            knowledgeBase = { ...record(knowledgeBase), audiences: [persona.name] }
          }
        }
        payload = { ...input, clientId: args.clientId, clientName: core.name, brandName: core.ourBrand || core.name }
      }
      const selection = await prepareArticleModelSelection(input.modelProvider, input.model)
      payload = { ...record(payload), ...selection, audience,
        knowledgeBase: knowledgeBase ? withoutAudiencePersonas(record(knowledgeBase)) : undefined }
    } catch (error) {
      return { ok: false, response: Response.json({ error: safeError(error) }, { status: 400 }) }
    }
  }
  const payloadGzip = encodePayload(payload)

  const claim = `pending:${randomUUID()}`
  const claimed = await kv.set(key, claim, { nx: true, ex: IDEMPOTENCY_CLAIM_SECONDS })
  if (!claimed) {
    const existing = await waitForClaimedJob(args.ownerUserId, args.kind, args.requestId)
    if (existing) {
      return reusedJob(existing, args)
    }
    return {
      ok: false,
      response: Response.json({ error: "任务正在创建，系统会自动重试" }, { status: 409 }),
    }
  }

  const id = newJobId(args, args.requestId, premium)
  const creditCost = estimateFeatureCredits(definition.featureKey, definition.units)
  const billingUserId = args.billingUserId || args.ownerUserId
  const inputDigest = Object.hasOwn(contentJobActors, args.kind) ? jobInputDigest(args, args.payload, Boolean(premium)) : undefined
  const creditGuard = await reserveJobCharges(args, [{ id, requestId: args.requestId, definition, creditCost, inputDigest }], premium)
    .catch(async error => { await releaseJobRequestClaim({ key, token: claim }); throw error })
  if (!creditGuard.ok) {
    await releaseJobRequestClaim({ key, token: claim })
    return creditGuard
  }

  const now = nowIso()
  const job: StoredBackgroundJob = {
    id,
    kind: args.kind,
    clientId: args.clientId,
    requestId: args.requestId,
    status: "queued",
    progressPercent: 0,
    stage: "任务已进入后台队列",
    createdAt: now,
    updatedAt: now,
    ownerUserId: args.ownerUserId,
    billingUserId,
    runtimeUserId: args.runtimeUserId || billingUserId,
    workspaceOwnerUserId: args.workspaceOwnerUserId || args.ownerUserId,
    teamId: args.teamId,
    payloadGzip,
    endpoint: definition.endpoint,
    reservation: creditGuard.reservations[0],
    inputDigest,
    creditCost,
  }

  try {
    if ("premium" in job.reservation) {
      await handoffPremiumContentJob(job.reservation.premium, () => saveJob(job))
    } else {
      await saveJob(job)
      await kv.set(key, id, { ex: JOB_TTL_SECONDS })
    }
    await dispatchBackgroundJob(id, args.kind)
    return { ok: true, job: toPublicJob(job), reused: false }
  } catch (error) {
    await creditGuard.rollback([job])
    await releaseJobRequestClaim({ key, token: claim })
    throw error
  }
}

export async function createBackgroundJobsBatch(args: {
  kind: BackgroundJobKind
  clientId: string
  ownerUserId: string
  billingUserId?: string
  runtimeUserId?: string
  workspaceOwnerUserId?: string
  teamId?: string
  batchId: string
  items: Array<{ requestId: string; payload: unknown }>
}): Promise<CreateBackgroundJobsBatchResult> {
  const minimum = args.kind === "articleGeneration" ? 1 : 2
  if (args.items.length < minimum || args.items.length > 50) {
    return {
      ok: false,
      response: Response.json({ error: `批量生成数量必须在 ${minimum} 到 50 篇之间` }, { status: 400 }),
    }
  }

  const premium = await subscriptionForJob(args)
  const prepared = args.items.map(item => {
    if (!/^[A-Za-z0-9_-]{16,160}$/.test(item.requestId)) {
      throw new Error("批次任务请求编号无效，请刷新后重试")
    }
    const definition = resolveBackgroundTask(args.kind, item.payload)
    return {
      ...item,
      id: newJobId(args, item.requestId, premium),
      inputDigest: premium ? jobInputDigest(args, item.payload, true) : undefined,
      definition,
      payloadGzip: encodePayload(item.payload),
      creditCost: estimateFeatureCredits(definition.featureKey, definition.units),
    }
  })

  for (const item of prepared) {
    const pointer = await kv.get<string>(requestKey(args.ownerUserId, args.kind, item.requestId))
    if (pointer) {
      return {
        ok: false,
        response: Response.json({ error: "该批次任务已经创建，请刷新任务列表" }, { status: 409 }),
      }
    }
  }

  if (args.kind === "articleGeneration") {
    const selections = new Map<string, Awaited<ReturnType<typeof prepareArticleModelSelection>>>()
    try {
      for (const item of prepared) {
        const payload = record(item.payload)
        const selectionKey = JSON.stringify([payload.modelProvider, payload.model])
        let selection = selections.get(selectionKey)
        if (!selection) {
          selection = await prepareArticleModelSelection(payload.modelProvider, payload.model)
          selections.set(selectionKey, selection)
        }
        item.payloadGzip = encodePayload({ ...payload, ...selection })
      }
    } catch (error) {
      return { ok: false, response: Response.json({ error: safeError(error) }, { status: 400 }) }
    }
  }

  const billingUserId = args.billingUserId || args.ownerUserId
  const claim = `pending:${randomUUID()}`
  const claims: string[] = []
  const clearClaims = () => Promise.all(claims.map(key => releaseJobRequestClaim({ key, token: claim })))
  if (premium) {
    for (const item of prepared) {
      const key = requestKey(args.ownerUserId, args.kind, item.requestId)
      if (!await kv.set(key, claim, { nx: true, ex: IDEMPOTENCY_CLAIM_SECONDS })) {
        await clearClaims()
        return { ok: false, response: Response.json({ error: "该批次任务已经创建，请刷新任务列表" }, { status: 409 }) }
      }
      claims.push(key)
    }
  }
  const creditGuard = await reserveJobCharges(args, prepared, premium, args.batchId).catch(async error => {
    await clearClaims()
    throw error
  })
  if (!creditGuard.ok) {
    await clearClaims()
    return creditGuard
  }

  const now = nowIso()
  const storedJobs: StoredBackgroundJob[] = prepared.map((item, index) => {
    return {
      id: item.id,
      kind: args.kind,
      clientId: args.clientId,
      requestId: item.requestId,
      status: "queued",
      progressPercent: 0,
      stage: "任务已进入独立文章队列",
      createdAt: now,
      updatedAt: now,
      ownerUserId: args.ownerUserId,
      billingUserId,
      runtimeUserId: args.runtimeUserId || billingUserId,
      workspaceOwnerUserId: args.workspaceOwnerUserId || args.ownerUserId,
      teamId: args.teamId,
      payloadGzip: item.payloadGzip,
      endpoint: item.definition.endpoint,
      inputDigest: item.inputDigest,
      reservation: creditGuard.reservations[index],
      creditCost: item.creditCost,
    }
  })

  const savedKeys: string[] = []
  try {
    for (const job of storedJobs) {
      if ("premium" in job.reservation) await handoffPremiumContentJob(job.reservation.premium, () => saveJob(job))
      else await saveJob(job)
      savedKeys.push(jobKey(job.id))
    }
    for (const job of storedJobs) {
      if (premium) continue // The handoff persisted this pointer while holding the brand lock.
      const key = requestKey(args.ownerUserId, args.kind, job.requestId)
      const claimed = await kv.set(key, job.id, { nx: true, ex: JOB_TTL_SECONDS })
      if (!claimed) throw new Error("批次任务编号发生冲突，请刷新后重试")
      savedKeys.push(key)
    }
    await Promise.all(storedJobs.map(job => dispatchBackgroundJob(job.id, job.kind)))
    return { ok: true, jobs: storedJobs.map(toPublicJob) }
  } catch (error) {
    if (!premium) {
      for (const job of storedJobs) memoryJobs.delete(job.id)
      if (savedKeys.length > 0) await Promise.all(savedKeys.map(key => kv.del(key).catch(() => 0)))
    }
    await creditGuard.rollback(storedJobs)
    await clearClaims()
    throw error
  }
}

export async function createUnchargedBackgroundJob(args: {
  kind: BackgroundJobKind
  clientId: string
  requestId: string
  payload: unknown
  ownerUserId: string
  billingUserId?: string
  runtimeUserId?: string
  workspaceOwnerUserId?: string
  teamId?: string
  reason: string
}): Promise<BackgroundJobRecord> {
  if (!/^[A-Za-z0-9_-]{16,160}$/.test(args.requestId)) {
    throw new Error("任务请求编号无效，请刷新后重试")
  }
  const definition = resolveBackgroundTask(args.kind, args.payload)
  const key = requestKey(args.ownerUserId, args.kind, args.requestId)
  const existingPointer = await kv.get<string>(key)
  if (existingPointer && !existingPointer.startsWith("pending:")) {
    const existing = await getStoredJob(existingPointer)
    if (existing?.ownerUserId === args.ownerUserId) return toPublicJob(existing)
  }

  const id = `bgjob_${randomUUID().replace(/-/g, "")}`
  const now = nowIso()
  const billingUserId = args.billingUserId || args.ownerUserId
  const job: StoredBackgroundJob = {
    id,
    kind: args.kind,
    clientId: args.clientId,
    requestId: args.requestId,
    status: "queued",
    progressPercent: 0,
    stage: args.reason,
    createdAt: now,
    updatedAt: now,
    ownerUserId: args.ownerUserId,
    billingUserId,
    runtimeUserId: args.runtimeUserId || billingUserId,
    workspaceOwnerUserId: args.workspaceOwnerUserId || args.ownerUserId,
    teamId: args.teamId,
    payloadGzip: encodePayload(args.payload),
    endpoint: definition.endpoint,
    reservation: {
      userId: billingUserId,
      amount: 0,
      balanceAfterReserve: 0,
      ledgerContext: {
        featureKey: definition.featureKey,
        source: "api:article-generation-batches",
        sourceId: id,
        description: args.reason,
        metadata: {
          clientId: args.clientId,
          actorUserId: args.ownerUserId,
          billingUserId,
          workspaceOwnerUserId: args.workspaceOwnerUserId || args.ownerUserId,
          teamId: args.teamId,
        },
      },
    },
    creditCost: 0,
  }
  await saveJob(job)
  await kv.set(key, id, { ex: JOB_TTL_SECONDS })
  await dispatchBackgroundJob(id, args.kind)
  return toPublicJob(job)
}

export async function getBackgroundJob(
  id: string,
  ownerUserId: string,
): Promise<BackgroundJobRecord | null> {
  let job = await getStoredJob(id)
  if (!job || job.ownerUserId !== ownerUserId) return null
  if (premiumSettlementPending(job)) {
    await settleJobCredits(id, job.status === "succeeded")
    job = await getStoredJob(id) || job
  }
  const runningIsStale = job.status === "running"
    && Date.now() - new Date(job.updatedAt).getTime() > JOB_TIMEOUT_MS + 60_000
  if ((job.status === "queued" || runningIsStale) && !activeJobs.has(id)) {
    void dispatchBackgroundJob(id, job.kind)
  }
  if (job.status === "succeeded") await persistBackgroundJobInWorkspace(job, "succeeded")
  else if (job.status === "failed") await persistBackgroundJobInWorkspace(job, "failed")
  else if (job.status === "cancelled") await persistBackgroundJobInWorkspace(job, "cancelled")
  if (
    job.status === "succeeded"
    && createsDurableModuleOutput(job.kind)
    && !job.outputSavedAt
  ) {
    job = await persistSuccessfulOutputToJob(job)
  }
  return toPublicJob(job)
}

export async function getBackgroundJobByRequest(
  ownerUserId: string,
  kind: BackgroundJobKind,
  requestId: string,
): Promise<BackgroundJobRecord | null> {
  const pointer = await kv.get<string>(requestKey(ownerUserId, kind, requestId))
  if (!pointer || pointer.startsWith("pending:")) return null
  return getBackgroundJob(pointer, ownerUserId)
}

export async function resumePendingBackgroundJobs(): Promise<void> {
  await startPremiumContentReconciliation()
  let ids: string[] = []
  try {
    ids = await kv.smembers<string[]>(PENDING_SET_KEY)
  } catch (error) {
    console.warn("[background-jobs] pending queue recovery failed", safeError(error))
    return
  }

  for (const id of ids) {
    // Recover each item independently so one unreadable or undispatchable
    // record cannot leave every later pending job stranded.
    try {
      const job = await getStoredJob(id)
      if (!job || ["succeeded", "failed", "cancelled"].includes(job.status)) {
        if (job && premiumSettlementPending(job)) await settleJobCredits(id, job.status === "succeeded")
        await kv.srem(PENDING_SET_KEY, id)
        continue
      }
      await dispatchBackgroundJob(id, job.kind)
    } catch (error) {
      console.error("[background-jobs] failed to resume pending item", id, error instanceof Error ? error.message : error)
    }
  }
}

export async function runBackgroundJobFromWorker(
  id: string,
): Promise<TaskWorkerOutcome> {
  const job = await getStoredJob(id)
  if (!job || ["succeeded", "failed", "cancelled"].includes(job.status)) {
    if (job && premiumSettlementPending(job)) await settleJobCredits(id, job.status === "succeeded")
    if (job) await kv.srem(PENDING_SET_KEY, job.id)
    return {}
  }
  if (activeJobs.has(id)) return { requeue: true, delayMs: 1_000 }

  await runJob(id, job.kind)
  const latest = await getStoredJob(id)
  if (!latest || ["succeeded", "failed", "cancelled"].includes(latest.status)) {
    return {}
  }
  return { requeue: true, delayMs: latest.articleRetryAt
    ? Math.max(1, Date.parse(latest.articleRetryAt) - Date.now()) : 2_000 }
}

export async function cancelBackgroundJob(
  id: string,
  ownerUserId: string,
): Promise<BackgroundJobRecord | null> {
  const job = await getStoredJob(id)
  if (!job || job.ownerUserId !== ownerUserId) return null
  if (["succeeded", "failed", "cancelled"].includes(job.status)) {
    if (!job.creditsSettledAt) await settleJobCredits(id, job.status === "succeeded")
    return toPublicJob(await getStoredJob(id) || job)
  }
  if (job.result !== undefined) {
    const finishedAt = job.finishedAt || nowIso()
    const succeededForPersistence: StoredBackgroundJob = {
      ...job,
      status: "succeeded",
      progressPercent: 100,
      stage: "结果已保存",
      finishedAt,
      updatedAt: finishedAt,
    }
    await persistBackgroundJobInWorkspace(succeededForPersistence, "succeeded")
    const outputPatch = await persistSuccessfulOutput(succeededForPersistence)
    if (Object.keys(outputPatch).length > 0) await patchJob(id, outputPatch)
    await settleJobCredits(id, true)
    const succeeded = await patchJob(id, {
      status: "succeeded",
      progressPercent: 100,
      stage: "结果已保存",
      finishedAt,
    }) || job
    return toPublicJob(succeeded)
  }

  const cancelled = await patchJob(id, {
    status: "cancelled",
    stage: "任务已停止",
    error: "用户已停止任务",
    finishedAt: nowIso(),
  }) || job
  if (cancelled.status !== "cancelled") {
    await clearTaskCancellation("background", id)
    return toPublicJob(cancelled)
  }
  await signalTaskCancellation("background", id, ownerUserId)
  await persistBackgroundJobInWorkspace(cancelled, "cancelled")
  removePendingJob(id, job.kind)
  activeControllers.get(id)?.abort()
  await settleJobCredits(id, false)
  drainQueue()
  return toPublicJob(await getStoredJob(id) || cancelled)
}
