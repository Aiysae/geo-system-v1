import "server-only"

import { createHash, randomUUID } from "crypto"
import { ADAPTERS } from "@/lib/llm"
import { excludedSubjectsFor } from "@/lib/penetration/excluded-subjects"
import { kv } from "@/lib/kv"
import { acquireJobRequest, jobIdFromRequest, jobPayloadHash, normalizeJobRequestId, releaseJobRequestClaim } from "@/lib/job-request-idempotency"
import {
  createPenetrationJob,
  getPenetrationJob,
  getPenetrationJobForRequest,
  rerunMarkerMutation,
  type PenetrationJobRequest,
} from "@/lib/penetration/jobs"
import { getPenetrationModelReadiness } from "@/lib/penetration/model-readiness"
import { normalizePenetrationQuestionIntentHints, questionIdentityKey } from "@/lib/penetration/sample-design"
import { estimateFeatureCredits, getFeaturePrice } from "@/lib/pricing"
import { getContentPremiumSubscription, reservePremiumContentJobs } from "@/lib/premium/content-billing"
import { releasePremiumOperation, type PremiumOperationRef } from "@/lib/premium/store"
import { hasTeamPermission } from "@/lib/team-permissions"
import { requireOperationAccess, type OperationAccessContext } from "@/lib/team-access"
import {
  normalizeAnalysisSubjectType,
  normalizePersonSubjectProfile,
} from "@/lib/analysis-subject"
import {
  refundReservedCreditsQuietly,
  reserveCreditsForUser,
  type CreditReservation,
} from "@/lib/with-credits"
import { listWorkspaceClients, mutateWorkspaceClientLatest } from "@/lib/workspace-store"
import type {
  AnalysisSubjectType,
  Client,
  ModelKey,
  PenetrationJobOperation,
  PenetrationJobRecord,
  PersonSubjectProfile,
} from "@/types"
import {
  expandPenetrationQuestionSamples,
  normalizePenetrationSamplesPerQuestion,
  normalizePenetrationUserLocation,
} from "@/lib/penetration/user-location"

export const MAX_PENETRATION_QUESTIONS = 600

const CLIENT_CREATION_LOCK_SECONDS = 180
const RECENT_RERUN_REVIEW_LIMIT = 10

export class PenetrationJobSubmissionError extends Error {
  readonly status: number
  readonly details?: Record<string, unknown>

  constructor(message: string, status = 400, code?: string, details?: Record<string, unknown>) {
    super(message)
    this.name = code || "PENETRATION_JOB_SUBMISSION_ERROR"
    this.status = status
    this.details = details
  }
}

export type PenetrationJobSubmissionInput = {
  actorUserId: string
  clientId: string
  teamId?: string
  requestId: string
  operation?: PenetrationJobOperation
  /** Scoped re-run: "overwrite" replaces the answers, "compare" waits for a decision. */
  rerunMode?: unknown
  questions?: unknown
  questionIntents?: unknown
  models?: unknown
  slotSelection?: unknown
  subjectType?: unknown
  personProfile?: unknown
  ourBrand?: unknown
  brandAliases?: unknown
  industry?: unknown
  competitors?: unknown
  userLocation?: unknown
  samplesPerQuestion?: unknown
  useSavedInputs?: boolean
  requireAllModelsReady?: boolean
  origin?: "manual" | "automation"
  automationScheduleId?: string
  automationExecutionId?: string
  automationTrigger?: "scheduled" | "manual"
}

export type PenetrationJobSubmissionResult = {
  reused?: boolean
  job: PenetrationJobRecord
  access: OperationAccessContext
  client: Client
  request: PenetrationJobRequest
  requestedModels: ModelKey[]
  activeModels: ModelKey[]
  skipped: string[]
  slotCount: number
  estimatedCredits: number
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map(item => String(item).trim()).filter(Boolean)
    : []
}

function uniqueModels(value: unknown): ModelKey[] {
  return Array.from(new Set(
    stringList(value).filter((model): model is ModelKey => model in ADAPTERS),
  ))
}

function clientLockKey(ownerUserId: string, clientId: string): string {
  const digest = createHash("sha256")
    .update(`${ownerUserId}\u0000${clientId}`)
    .digest("hex")
    .slice(0, 32)
  return `geo:penetration-client-create-lock:${digest}`
}

async function acquireClientLock(ownerUserId: string, clientId: string): Promise<{
  key: string
  token: string
}> {
  const key = clientLockKey(ownerUserId, clientId)
  const token = randomUUID()
  const acquired = await kv.set(key, token, { nx: true, ex: CLIENT_CREATION_LOCK_SECONDS })
  if (!acquired) {
    throw new PenetrationJobSubmissionError(
      "当前客户的检测任务正在创建，请稍后查看任务中心",
      409,
      "PENETRATION_CLIENT_BUSY",
    )
  }
  return { key, token }
}

async function releaseClientLock(lock: { key: string; token: string } | null): Promise<void> {
  if (!lock) return
  try {
    if (await kv.get<string>(lock.key) === lock.token) await kv.del(lock.key)
  } catch (error) {
    console.warn("[penetration-job-creation] failed to release client lock", error)
  }
}

async function creditError(response: Response): Promise<PenetrationJobSubmissionError> {
  let payload: Record<string, unknown> = {}
  try {
    payload = await response.clone().json() as Record<string, unknown>
  } catch {
    // Keep the status and a stable user-facing fallback when the response is not JSON.
  }
  const message = String(payload.error || "积分不足，自动检测本次未执行")
  const code = String(payload.code || (response.status === 403 ? "INSUFFICIENT_CREDITS" : "CREDIT_RESERVATION_FAILED"))
  return new PenetrationJobSubmissionError(message, response.status || 403, code, payload)
}

function parseSlotSelection(input: {
  raw: unknown
  questions: string[]
  requestedModels: ModelKey[]
  operation: PenetrationJobOperation
}): Array<{ model: ModelKey; questionIndex: number }> | undefined {
  if (!Array.isArray(input.raw)) return undefined
  if (input.operation !== "append") {
    throw new PenetrationJobSubmissionError(
      "未完成项重试必须追加到原报告，不能覆盖已有检测结果",
    )
  }
  const parsed = input.raw.map(value => {
    const entry = value && typeof value === "object"
      ? value as { model?: unknown; questionIndex?: unknown }
      : {}
    return {
      model: String(entry.model || "") as ModelKey,
      questionIndex: Number(entry.questionIndex),
    }
  })
  if (
    parsed.length === 0
    || parsed.some(slot => (
      !input.requestedModels.includes(slot.model)
      || !Number.isInteger(slot.questionIndex)
      || slot.questionIndex < 0
      || slot.questionIndex >= input.questions.length
    ))
  ) {
    throw new PenetrationJobSubmissionError("未完成检测项参数无效，请刷新后重试")
  }
  return parsed
}

async function clearWorkspaceJobMarker(input: {
  ownerUserId: string
  clientId: string
  jobId: string
}): Promise<void> {
  try {
    await mutateWorkspaceClientLatest({
      userId: input.ownerUserId,
      clientId: input.clientId,
      mutate: current => current.penetrationJobId === input.jobId
        || current.penetrationRerunJobIds?.includes(input.jobId)
        ? rerunMarkerMutation(current, input.jobId, false)
        : null,
    })
  } catch (error) {
    console.warn("[penetration-job-creation] failed to clear workspace marker", error)
  }
}

function activeJob(status: PenetrationJobRecord["status"]): boolean {
  return status === "queued" || status === "running"
}

export async function submitPenetrationJob(
  input: PenetrationJobSubmissionInput,
): Promise<PenetrationJobSubmissionResult> {
  const actorUserId = String(input.actorUserId || "").trim()
  const clientId = String(input.clientId || "").trim()
  if (!actorUserId) throw new PenetrationJobSubmissionError("用户身份缺失", 401)
  if (!clientId) {
    throw new PenetrationJobSubmissionError("客户标识缺失，请刷新页面后重试")
  }

  const access = await requireOperationAccess({
    userId: actorUserId,
    clientId,
    module: "penetration",
    action: "execute",
    teamId: String(input.teamId || "").trim() || undefined,
  })
  const requestId = normalizeJobRequestId(input.requestId)
  const jobId = jobIdFromRequest("pjob", actorUserId, requestId)
  const inputDigest = jobPayloadHash({ ...input, actorUserId, clientId, requestId })
  const acquired = await acquireJobRequest({ namespace: "penetration", ownerUserId: actorUserId, requestId,
    existingJobId: jobId,
    loadExisting: id => getPenetrationJobForRequest(id, actorUserId, clientId, access.teamId, inputDigest) })
  if (acquired.status === "pending") {
    throw new PenetrationJobSubmissionError("检测任务正在创建，系统会自动重试", 409)
  }
  if (acquired.status === "existing") {
    const existing = acquired.job
    const currentClient = (await listWorkspaceClients(access.dataOwnerUserId))
      .find(item => item.client.id === clientId)?.client
    if (!currentClient) {
      throw new PenetrationJobSubmissionError("当前客户不存在或已被删除，请刷新页面后重试", 404)
    }
    return {
      reused: true,
      job: existing,
      access,
      client: currentClient,
      request: {} as PenetrationJobRequest,
      requestedModels: [],
      activeModels: [],
      skipped: existing.skipped || [],
      slotCount: existing.totalSlots,
      estimatedCredits: estimateFeatureCredits("penetrationSlot", existing.totalSlots),
    }
  }

  let lock: { key: string; token: string } | null = null
  let reservation: CreditReservation | null = null
  let premiumReservation: PremiumOperationRef | undefined
  let markerSet = false
  try {
    lock = await acquireClientLock(access.dataOwnerUserId, clientId)
    const currentClient = (await listWorkspaceClients(access.dataOwnerUserId))
      .find(item => item.client.id === clientId)?.client
    if (!currentClient) {
      throw new PenetrationJobSubmissionError("当前客户不存在或已被删除，请刷新页面后重试", 404)
    }

    const operation: PenetrationJobOperation = input.operation === "append"
      ? "append"
      : input.operation === "model_rerun"
        ? "model_rerun"
        : input.operation === "question_rerun"
          ? "question_rerun"
          : "replace"
    const isRerun = operation === "model_rerun" || operation === "question_rerun"

    // Different questions (or different models) can be re-run side by side.
    // Whole-report runs and mixed model/question re-runs stay exclusive.
    const trackedJobIds = Array.from(new Set([currentClient.penetrationJobId, currentClient.penetrationRerunJobId, ...(currentClient.penetrationRerunJobIds || [])]))
      .filter((id): id is string => Boolean(id) && id !== jobId)
    const trackedJobs = (await Promise.all(
      trackedJobIds.map(id => getPenetrationJob(id, access.dataOwnerUserId)),
    )).filter((job): job is PenetrationJobRecord => Boolean(job))
    const runningJobs = trackedJobs.filter(job => activeJob(job.status) || job.modelRerun?.decision === "running")
    // Keep every running/pending re-run, but retain only the usual ten old
    // review cards. Expired records need no further polling on later visits.
    const retainedJobIds = new Set([
      ...trackedJobs.filter(job => activeJob(job.status) || ["running", "pending"].includes(job.modelRerun?.decision || "")),
      ...trackedJobs.filter(job => !activeJob(job.status) && !["running", "pending"].includes(job.modelRerun?.decision || "")).slice(-RECENT_RERUN_REVIEW_LIMIT),
    ].map(job => job.id))
    const obsoleteJobIds = new Set(trackedJobIds.filter(id => !retainedJobIds.has(id)))
    const conflictingJob = runningJobs.find(job => !isRerun || job.operation !== operation)
    if (conflictingJob) {
      throw new PenetrationJobSubmissionError(
        "当前客户有其他范围的检测任务在运行，请等它结束后再开始检测",
        409,
        "PENETRATION_CLIENT_BUSY",
        { jobId: conflictingJob.id },
      )
    }
    // A finished job's marker may be taken over.
    const replaceableWorkspaceJobId = currentClient.penetrationJobId
      && currentClient.penetrationJobId !== jobId
      ? currentClient.penetrationJobId
      : undefined
    if (isRerun && !currentClient.penetration) {
      throw new PenetrationJobSubmissionError("请先完成一次检测，再单独重新检测")
    }
    const useSaved = Boolean(input.useSavedInputs)
    const questions = useSaved ? stringList(currentClient.questions) : stringList(input.questions)
    const requestedModels = useSaved
      ? uniqueModels(currentClient.selectedModels)
      : uniqueModels(input.models)
    if (questions.length === 0) {
      throw new PenetrationJobSubmissionError(
        "请先保存至少一个疑问句",
        400,
        "PENETRATION_NO_SAVED_QUESTIONS",
      )
    }
    if (questions.length > MAX_PENETRATION_QUESTIONS) {
      throw new PenetrationJobSubmissionError(`单次最多检测 ${MAX_PENETRATION_QUESTIONS} 条疑问句`)
    }
    if (requestedModels.length === 0) {
      throw new PenetrationJobSubmissionError(
        "请先选择至少一个检测模型",
        400,
        "PENETRATION_NO_SAVED_MODELS",
      )
    }
    if (operation === "model_rerun" && requestedModels.length !== 1) {
      throw new PenetrationJobSubmissionError("单模型重新检测一次只能选择一个模型")
    }
    if (operation === "question_rerun") {
      if (questions.length !== 1) {
        throw new PenetrationJobSubmissionError("单句重新检测一次只能选择一个疑问句")
      }
      const originalQuestions = Object.values(currentClient.penetration?.byModel || {})
        .flatMap(items => (items || []).map(item => item.question.trim()))
      if (!originalQuestions.includes(questions[0])) {
        throw new PenetrationJobSubmissionError("请选择已有检测结果中的疑问句重新检测")
      }
    }
    const sameModelRerun = operation === "model_rerun"
      ? runningJobs.find(job => job.modelRerun?.model === requestedModels[0])
      : undefined
    if (sameModelRerun) {
      throw new PenetrationJobSubmissionError(
        `${ADAPTERS[requestedModels[0]].label} 正在重新检测，请等它结束`,
        409,
        "PENETRATION_CLIENT_BUSY",
        { jobId: sameModelRerun.id },
      )
    }
    const sameQuestionRerun = operation === "question_rerun"
      ? runningJobs.find(job => job.modelRerun?.question
        && questionIdentityKey(job.modelRerun.question) === questionIdentityKey(questions[0]))
      : undefined
    if (sameQuestionRerun) {
      throw new PenetrationJobSubmissionError(
        "这句疑问句正在重新检测，请勿重复提交；其他疑问句可以继续检测",
        409,
        "PENETRATION_CLIENT_BUSY",
        { jobId: sameQuestionRerun.id },
      )
    }

    const identityLocked = useSaved
      || access.mode === "client"
      || (access.mode === "team" && !hasTeamPermission(access.permissionKeys, "client", "edit"))
    const requestedSubjectType = normalizeAnalysisSubjectType(input.subjectType)
    const subjectType: AnalysisSubjectType = identityLocked
      ? normalizeAnalysisSubjectType(currentClient.subjectType)
      : requestedSubjectType
    const requestedPersonProfile = normalizePersonSubjectProfile(input.personProfile)
    const personProfile: PersonSubjectProfile = identityLocked
      ? normalizePersonSubjectProfile(currentClient.personProfile)
      : requestedPersonProfile
    const ourBrand = identityLocked
      ? currentClient.ourBrand.trim()
      : String(input.ourBrand || "").trim()
    if (!ourBrand) {
      throw new PenetrationJobSubmissionError(
        subjectType === "person" ? "请填写目标人物姓名" : "请填写我方品牌名",
      )
    }
    const brandAliases = identityLocked
      ? stringList(currentClient.brandAliases)
      : stringList(input.brandAliases)
    const competitors = identityLocked
      ? stringList(currentClient.competitors)
      : stringList(input.competitors)
    const industry = identityLocked
      ? String(currentClient.industry || "").trim()
      : String(input.industry || "").trim()
    const questionIntents = normalizePenetrationQuestionIntentHints(
      useSaved ? currentClient.questionIntentHints : input.questionIntents,
      questions,
    )
    // Saved client settings apply to scheduled runs and to submissions that
    // do not carry their own.
    const userLocation = normalizePenetrationUserLocation(
      useSaved || input.userLocation === undefined
        ? currentClient.penetrationUserLocation
        : input.userLocation,
    )
    const samplesPerQuestion = normalizePenetrationSamplesPerQuestion(
      useSaved || input.samplesPerQuestion === undefined
        ? currentClient.penetrationSamplesPerQuestion
        : input.samplesPerQuestion,
    )
    // Retries rebuild the same expansion, so their slot indexes still line up.
    const sampledQuestions = expandPenetrationQuestionSamples(questions, samplesPerQuestion)
    const parsedSlotSelection = parseSlotSelection({
      raw: input.slotSelection,
      questions: sampledQuestions,
      requestedModels,
      operation,
    })

    const readiness = await Promise.all(requestedModels.map(getPenetrationModelReadiness))
    let activeModels = readiness.filter(item => item.ready).map(item => item.model)
    const skipped = readiness
      .filter(item => !item.ready)
      .map(item => `${ADAPTERS[item.model].label}（${item.reason || "严格联网预检未通过"}）`)
    if (input.requireAllModelsReady && skipped.length > 0) {
      throw new PenetrationJobSubmissionError(
        `固定检测模型暂未全部就绪：${skipped.join("、")}`,
        503,
        "PENETRATION_CONFIGURED_MODELS_UNAVAILABLE",
        { skipped },
      )
    }
    if (isRerun && activeModels.length === 0) {
      throw new PenetrationJobSubmissionError(
        `${skipped.join("、")}，暂时无法重新检测`,
        400,
        "PENETRATION_NO_READY_MODELS",
        { skipped },
      )
    }
    if (activeModels.length === 0) {
      throw new PenetrationJobSubmissionError(
        `所选模型均未通过严格联网预检：${skipped.join("、")}`,
        400,
        "PENETRATION_NO_READY_MODELS",
        { skipped },
      )
    }
    const slotSelection = parsedSlotSelection
      ? Array.from(new Map(
          parsedSlotSelection
            .filter(slot => activeModels.includes(slot.model))
            .map(slot => [`${slot.model}:${slot.questionIndex}`, slot]),
        ).values())
      : undefined
    if (parsedSlotSelection && slotSelection?.length === 0) {
      throw new PenetrationJobSubmissionError(
        `未完成项所需模型均未通过严格联网预检：${skipped.join("、")}`,
      )
    }
    if (slotSelection) {
      const selectedModels = new Set(slotSelection.map(slot => slot.model))
      activeModels = activeModels.filter(model => selectedModels.has(model))
    }

    const request: PenetrationJobRequest = {
      clientId,
      clientName: currentClient.name,
      runId: requestId,
      operation,
      ...(isRerun
        ? { rerunMode: input.rerunMode === "overwrite" ? "overwrite" as const : "compare" as const }
        : {}),
      subjectType,
      personProfile: subjectType === "person" ? personProfile : undefined,
      ourBrand,
      brandAliases,
      industry,
      website: currentClient.website,
      questions: sampledQuestions,
      questionIntents,
      userLocation,
      samplesPerQuestion,
      competitors,
      excludedSubjects: await excludedSubjectsFor(currentClient),
      selectedModels: requestedModels,
      models: activeModels,
      slotSelection,
      origin: input.origin || "manual",
      automationScheduleId: input.automationScheduleId,
      automationExecutionId: input.automationExecutionId,
      automationTrigger: input.automationTrigger,
    }
    const slotCount = slotSelection?.length || sampledQuestions.length * activeModels.length
    const estimatedCredits = estimateFeatureCredits("penetrationSlot", slotCount)
    const subscription = await getContentPremiumSubscription({ ownerUserId: access.actorUserId, clientId,
      teamId: access.teamId, workspaceOwnerUserId: access.dataOwnerUserId, billingUserId: access.billingUserId })
    if (subscription) {
      const [ref] = await reservePremiumContentJobs(subscription, [{ requestId, inputDigest,
        kind: "penetration", featureKey: "penetrationSlot", units: slotCount }])
      premiumReservation = ref
    } else {
      const creditGuard = await reserveCreditsForUser(access.billingUserId, estimatedCredits, {
        featureKey: "penetrationSlot",
        source: input.origin === "automation"
          ? "automation:penetration"
          : "api:penetration:jobs",
        sourceId: jobId,
        description: getFeaturePrice("penetrationSlot").label,
        metadata: {
          clientId,
          modelCount: activeModels.length,
          questionCount: questions.length,
          samplesPerQuestion,
          slotCount,
          selectiveRetry: Boolean(slotSelection),
          subjectType,
          actorUserId: access.actorUserId,
          billingUserId: access.billingUserId,
          workspaceOwnerUserId: access.dataOwnerUserId,
          teamId: access.teamId,
          origin: request.origin,
          automationScheduleId: input.automationScheduleId,
          automationExecutionId: input.automationExecutionId,
        },
      })
      if (!creditGuard.ok) throw await creditError(creditGuard.response)
      reservation = creditGuard.reservation
    }

    const marked = await mutateWorkspaceClientLatest({
      userId: access.dataOwnerUserId,
      clientId,
      mutate: current => {
        // Re-runs are followed in their own list, beside a finished job's marker.
        if (isRerun) return rerunMarkerMutation({
          ...current,
          penetrationRerunJobIds: current.penetrationRerunJobIds?.filter(id => !obsoleteJobIds.has(id)),
        }, jobId, true)
        return current.penetrationJobId
          && current.penetrationJobId !== jobId
          && current.penetrationJobId !== replaceableWorkspaceJobId
          ? null
          : { patch: { penetrationJobId: jobId } }
      },
    })
    const markedJob = isRerun
      ? marked?.client.penetrationRerunJobIds?.includes(jobId)
      : marked?.client.penetrationJobId === jobId
    if (!marked || !markedJob) {
      throw new PenetrationJobSubmissionError(
        "当前客户已有检测任务在运行，可在任务中心查看进度",
        409,
        "PENETRATION_CLIENT_BUSY",
      )
    }
    markerSet = true

    const job = await createPenetrationJob({
      id: jobId,
      request,
      ownerUserId: access.actorUserId,
      workspaceOwnerUserId: access.dataOwnerUserId,
      teamId: access.teamId,
      reservation: reservation ?? undefined,
      premiumReservation,
      inputDigest,
      skipped,
      baseResult: operation === "append" || isRerun
        ? currentClient.penetration
        : undefined,
    })
    reservation = null
    premiumReservation = undefined
    return {
      job,
      access,
      client: currentClient,
      request,
      requestedModels,
      activeModels,
      skipped,
      slotCount,
      estimatedCredits,
    }
  } catch (error) {
    await refundReservedCreditsQuietly(reservation)
    if (premiumReservation) await releasePremiumOperation(premiumReservation)
    if (markerSet) {
      await clearWorkspaceJobMarker({
        ownerUserId: access.dataOwnerUserId,
        clientId,
        jobId,
      })
    }
    throw error
  } finally {
    await releaseClientLock(lock)
    await releaseJobRequestClaim(acquired.claim)
  }
}
