"use client"

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { ChevronDown, ChevronLeft, ChevronRight, MessageSquare, Globe2, CheckCircle2, RefreshCw, Pencil, Search, X } from "lucide-react"
import { ModuleBadge } from "@/components/ui/module-icon"
import BatchInputPanel from "./batch-input-panel"
import PenetrationResultSummary from "./result-summary"
import PenetrationDonut from "./penetration-donut"
import IndustryShareChart from "./industry-share-chart"
import BrandRankingCard from "./brand-ranking-card"
import ModelRateTrend from "./model-rate-trend"
import PenetrationSampleQualityPanel from "./sample-quality-panel"
import PenetrationAutomationPanel from "./automation-panel"
import BrandModelMatrix from "./brand-model-matrix"
import ModelHealthPanel, { type ModelRerunRequest } from "./model-health-panel"
import ModelRerunReview from "./model-rerun-review"
import ModelRerunDialog from "./model-rerun-dialog"
import ShareLinkPanel from "./share-link-panel"
import QuestionRankingPanel from "./question-ranking-panel"
import ExcludedSubjectsPanel from "./excluded-subjects-panel"
import { useGlobalExcludedSubjects } from "@/hooks/use-global-excluded-subjects"
import BrandShareOfVoice from "@/components/dashboard/brand-share-of-voice"
import KeywordCompetition from "@/components/dashboard/keyword-competition"
import { ModelIdentity } from "@/components/model-identity"
import { InlineMobileAnswer, matchingIndex } from "./mobile-answer-view"
import { detectedSearchLabel, MODEL_LABELS } from "@/lib/model-labels"
import { apiFetch, readApiJson } from "@/lib/api-fetch"
import { createBackgroundRequestId, createIdempotentApiJob } from "@/lib/background-job-client"
import { aggregatePenetration } from "@/lib/score-utils"
import { questionIdentityKey } from "@/lib/penetration/sample-design"
import { getClientSubjectType } from "@/lib/analysis-subject"
import { isSameSubject } from "@/lib/subject-canonicalization"
import {
  computeBrandVoice,
  computeKeywordCompetition,
} from "@/lib/dashboard-aggregations"
import type {
  AnalysisSubjectType,
  Client,
  ModelKey,
  PenetrationItem,
  PenetrationJobRecord,
  PenetrationModelProgress,
  PenetrationPromptPurity,
  PenetrationQuestionIntentHint,
  PenetrationUserLocation,
  PenetrationRetryableSlot,
  PenetrationResult,
  PenetrationSource,
  PenetrationSearchMode,
  SourceDomainCount,
} from "@/types"

interface Props {
  client: Client
  onChangeClient: (patch: Partial<Client>) => void
  identityReadOnly?: boolean
  questionReadOnly?: boolean
  canExecute?: boolean
  canManageAutomation?: boolean
  teamId?: string
}

type PenetrationRunParams = {
  questions: string[]
  models: ModelKey[]
  brandAliases: string[]
  competitors: string[]
  questionIntents: PenetrationQuestionIntentHint[]
  userLocation?: PenetrationUserLocation
  samplesPerQuestion?: number
  operation?: "replace" | "append" | "model_rerun"
  rerunMode?: ModelRerunRequest["mode"]
  retestSampleId?: string
  slotSelection?: Array<{
    model: ModelKey
    questionIndex: number
  }>
}

type QuestionRerunRequest = Omit<ModelRerunRequest, "model" | "questions"> & {
  question: string
  models: ModelKey[]
}

type RunningRerun = { models: ModelKey[]; question?: string }

export default function PenetrationModule({
  client,
  onChangeClient,
  identityReadOnly = false,
  questionReadOnly = false,
  canExecute = true,
  canManageAutomation = true,
  teamId,
}: Props) {
  const questionListId = useId()
  const subjectType = getClientSubjectType(client)
  const [loading, setLoading] = useState(Boolean(client.penetrationJobId))
  const [error, setError] = useState<string | null>(null)
  const [skipped, setSkipped] = useState<string[]>([])
  const [modelErrors, setModelErrors] = useState<Partial<Record<ModelKey, string>>>({})
  const [modelProgress, setModelProgress] = useState<Partial<Record<ModelKey, PenetrationModelProgress>>>({})
  const [progressLabel, setProgressLabel] = useState("")
  const [completionNotice, setCompletionNotice] = useState("")
  const [reanalyzingBrands, setReanalyzingBrands] = useState(false)
  const [retestingSampleId, setRetestingSampleId] = useState<string | null>(null)
  const [retryableSlots, setRetryableSlots] = useState<PenetrationRetryableSlot[]>([])
  // Scoped re-runs, several side by side. The server keeps the list on
  // the client; these cover the moments before the page hears of it.
  const [startedReruns, setStartedReruns] = useState<string[]>([])
  const [hiddenReruns, setHiddenReruns] = useState<string[]>([])
  const [runningReruns, setRunningReruns] = useState<Partial<Record<string, RunningRerun>>>({})
  const publishedResultAtRef = useRef(client.penetration?.generatedAt || "")
  const detectionConfigId = useId()
  const detectionConfigRef = useRef<HTMLDetailsElement>(null)
  const questionEntryRef = useRef<HTMLDivElement>(null)

  function openQuestionEntry() {
    if ((!canExecute && questionReadOnly) || !detectionConfigRef.current) return
    detectionConfigRef.current.open = true
    questionEntryRef.current?.scrollIntoView({
      block: "start",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    })
    questionEntryRef.current?.focus({ preventScroll: true })
  }

  useEffect(() => {
    if (!completionNotice) return
    const timer = window.setTimeout(() => setCompletionNotice(""), 8_000)
    return () => window.clearTimeout(timer)
  }, [completionNotice])

  useEffect(() => {
    const jobId = client.penetrationJobId
    if (!jobId) return

    const controller = new AbortController()
    let stopped = false
    let failedPolls = 0

    async function poll() {
      while (!stopped) {
        try {
          const res = await apiFetch(`/api/penetration/jobs/${jobId}`, {
            cache: "no-store",
            signal: controller.signal,
          })
          const job = await readApiJson<PenetrationJobRecord & { error?: string }>(
            res,
            "疑问句检测任务查询",
          )
          if (!res.ok) throw new Error(job.error || `任务查询失败 (${res.status})`)
          if (stopped) return

          failedPolls = 0
          // A re-run started before re-runs ran side by side holds this
          // marker; its own panel follows it, and the page stays free.
          const isRerun = job.operation === "model_rerun" || job.operation === "question_rerun"
          if (isRerun && (job.status === "queued" || job.status === "running")) {
            setLoading(false)
            setProgressLabel("")
            setStartedReruns(current => current.includes(job.id) ? current : [...current, job.id])
            return
          }
          setError(null)
          setLoading(job.status === "queued" || job.status === "running")
          setSkipped(job.skipped || [])
          setModelErrors(job.modelErrors || {})
          setModelProgress(job.modelProgress || {})
          setProgressLabel(formatPenetrationJobProgress(job))

          if (job.result && (isRerun
            ? !publishedResultAtRef.current || Date.parse(job.result.generatedAt) > Date.parse(publishedResultAtRef.current)
            : job.result.generatedAt !== publishedResultAtRef.current)) {
            publishedResultAtRef.current = job.result.generatedAt
            onChangeClient({ penetration: job.result })
          }

          // A single-model re-run either replaced the answers or awaits a decision;
          // the review panel takes it from here.
          if (isRerun && ["succeeded", "blocked", "failed", "cancelled"].includes(job.status)) {
            const decision = job.modelRerun?.decision
            const label = job.modelRerun?.question ? "本题" : job.modelRerun ? MODEL_LABELS[job.modelRerun.model] : "模型"
            onChangeClient({
              penetrationJobId: undefined,
            })
            if (decision === "pending" || decision === "applied") {
              setStartedReruns(current => current.includes(job.id) ? current : [...current, job.id])
            }
            setLoading(false)
            setProgressLabel("")
            setRetryableSlots([])
            if (decision === "applied") {
              setCompletionNotice(`${label} 重新检测完成，已替换原结果，7 天内可以撤销。`)
            } else if (decision === "pending") {
              setCompletionNotice(`${label} 重新检测完成，请在上方对比后决定是否采用。`)
            } else {
              setError(job.error || `${label} 重新检测没有得到可用的回答，原结果保持不变。`)
            }
            return
          }

          if (job.status === "succeeded") {
            setRetryableSlots([])
            const completedQuestions = new Set(
              Object.values(job.result?.byModel || {}).flatMap(items =>
                (items || []).map(item => item.question.trim()).filter(Boolean),
              ),
            ).size
            const completedModels = Object.values(job.result?.byModel || {})
              .filter(items => Boolean(items?.length)).length
            onChangeClient({
              ...(job.result ? { penetration: job.result } : {}),
              penetrationJobId: undefined,
            })
            setLoading(false)
            setRetestingSampleId(null)
            setProgressLabel("")
            const historyNotice = job.historySavedAt
              ? "已保存到检测历史。"
              : "检测记录正在保存。"
            const extractionNotice = job.result?.extraction
              && job.result.extraction.status !== "complete"
              ? `品牌榜已整理 ${job.result.extraction.succeeded}/${job.result.extraction.total} 条回答，可在结果页继续重新整理。`
              : ""
            setCompletionNotice(
              job.operation === "append"
                ? job.totalSlots > 1
                  ? `未完成项补采完成：${job.completedSlots}/${job.totalSlots} 项结果已追加，原回答仍然保留。${historyNotice}${extractionNotice}`
                  : `本题重新检测完成，新的联网回答已追加，原回答仍然保留。${historyNotice}${extractionNotice}`
                : completedQuestions && completedModels
                ? `疑问句检测完成：共 ${job.totalSlots} 项结果，覆盖 ${completedQuestions} 个问题和 ${completedModels} 个模型。${historyNotice}${extractionNotice}`
                : `疑问句检测完成：${job.completedSlots} 项结果已更新。${historyNotice}${extractionNotice}`,
            )
            return
          }
          if (job.status === "failed") {
            setRetryableSlots(job.retryableSlots || [])
            onChangeClient({ penetrationJobId: undefined })
            setError(job.error || "疑问句检测未完成，请稍后重试。")
            setCompletionNotice(
              job.historySavedAt
                ? "本次检测记录已保存到历史。"
                : "本次检测记录正在保存。",
            )
            setLoading(false)
            setRetestingSampleId(null)
            setProgressLabel("")
            return
          }
          if (job.status === "blocked") {
            setRetryableSlots(job.retryableSlots || [])
            onChangeClient({
              ...(job.result ? { penetration: job.result } : {}),
              penetrationJobId: undefined,
            })
            setError(job.error || "部分模型暂未返回完整结果，可以稍后重新检测。")
            setCompletionNotice(
              job.historySavedAt
                ? "已完成的结果已保存到检测历史。"
                : "已完成的结果正在保存。",
            )
            setLoading(false)
            setRetestingSampleId(null)
            setProgressLabel("")
            return
          }
          if (job.status === "cancelled") {
            setRetryableSlots(job.retryableSlots || [])
            onChangeClient({
              ...(job.result ? { penetration: job.result } : {}),
              penetrationJobId: undefined,
            })
            setError(job.result ? "检测已停止，已保留当前完成结果。" : "检测已停止。")
            setCompletionNotice(
              job.historySavedAt
                ? "停止前已完成的结果已保存到检测历史。"
                : "停止前已完成的结果正在保存。",
            )
            setLoading(false)
            setRetestingSampleId(null)
            setProgressLabel("")
            return
          }
        } catch {
          if (stopped || controller.signal.aborted) return
          failedPolls += 1
          if (failedPolls >= 3) {
            setError("检测仍在继续，进度暂时未更新，系统会自动重试。")
          }
        }

        await new Promise(resolve => window.setTimeout(resolve, failedPolls >= 3 ? 6000 : 2000))
      }
    }

    void poll()
    return () => {
      stopped = true
      controller.abort()
    }
  }, [client.penetrationJobId, onChangeClient])

  async function handleRun(params: PenetrationRunParams) {
    if (!canExecute) return
    const previousRetryableSlots = retryableSlots
    setLoading(true)
    setRetestingSampleId(params.retestSampleId || null)
    setError(null)
    setSkipped([])
    setModelErrors({})
    setModelProgress({})
    setRetryableSlots([])
    setProgressLabel(
      params.operation === "append"
        ? "正在重新检测本题..."
        : "正在开始检测...",
    )
    try {
      const requestId = createBackgroundRequestId("penetration")
      const job = await createIdempotentApiJob<PenetrationJobRecord & { error?: string }>({
        endpoint: "/api/penetration/jobs",
        requestId,
        label: "疑问句检测任务创建",
        payload: {
          clientId: client.id,
          subjectType,
          personProfile: client.personProfile,
          ourBrand: client.ourBrand,
          brandAliases: params.brandAliases,
          industry: client.industry,
          questions: params.questions,
          questionIntents: params.questionIntents,
          competitors: params.competitors,
          models: params.models,
          slotSelection: params.slotSelection,
          operation: params.operation || "replace",
          rerunMode: params.rerunMode,
          userLocation: params.userLocation ?? client.penetrationUserLocation,
          // Re-testing one answer adds one sample; other runs repeat as set.
          samplesPerQuestion: params.retestSampleId
            ? 1
            : params.samplesPerQuestion ?? client.penetrationSamplesPerQuestion,
        },
        onRetry: () => {
          setProgressLabel("网络暂时中断，正在确认检测是否已开始...")
          setError("正在确认刚才的提交，请不要重复点击。")
        },
      })
      if (!job.id) throw new Error("检测未能开始，请稍后重试。")

      setError(null)
      setSkipped(job.skipped || [])
      setProgressLabel(`检测进度 0/${job.totalSlots}`)
      onChangeClient(identityReadOnly
        ? { penetrationJobId: job.id }
        : {
            brandAliases: params.brandAliases,
            competitors: params.competitors,
            penetrationJobId: job.id,
          })
    } catch (e) {
      if (params.slotSelection?.length) setRetryableSlots(previousRetryableSlots)
      setError(e instanceof Error ? e.message : "未知错误")
      setLoading(false)
      setRetestingSampleId(null)
      setProgressLabel("")
    }
  }

  function handleRetest(model: ModelKey, item: PenetrationItem, sampleKey: string) {
    if (loading || !canExecute) return
    void handleRun({
      questions: [item.question],
      models: [model],
      brandAliases: client.brandAliases ?? [],
      competitors: client.competitors,
      questionIntents: (client.penetration?.questionIntents || [])
        .filter(hint => hint.question === item.question),
      operation: "append",
      retestSampleId: sampleKey,
    })
  }

  // A re-run runs beside the others and leaves the page free; it has its own
  // progress and comparison panel.
  async function handleModelRerun(request: ModelRerunRequest | QuestionRerunRequest) {
    const question = "question" in request ? request.question : undefined
    const models = "model" in request ? [request.model] : request.models
    const questions = "questions" in request ? request.questions : [request.question]
    const conflicting = Object.values(runningReruns).some(rerun => rerun && (
      question
        ? !rerun.question || questionIdentityKey(rerun.question) === questionIdentityKey(question)
        : Boolean(rerun.question) || models.some(model => rerun.models.includes(model))
    ))
    if (loading || !canExecute || conflicting) return
    const startingKey = `starting:${question ? `question:${questionIdentityKey(question)}` : models[0]}`
    const scope = { models, question }
    setError(null)
    setRunningReruns(current => ({ ...current, [startingKey]: scope }))
    try {
      const job = await createIdempotentApiJob<PenetrationJobRecord & { error?: string }>({
        endpoint: "/api/penetration/jobs",
        requestId: createBackgroundRequestId("penetration"),
        label: question ? "单句重新检测任务创建" : "单模型重新检测任务创建",
        payload: {
          clientId: client.id,
          subjectType,
          personProfile: client.personProfile,
          ourBrand: client.ourBrand,
          brandAliases: client.brandAliases ?? [],
          industry: client.industry,
          questions,
          questionIntents: (client.penetration?.questionIntents || [])
            .filter(hint => questions.includes(hint.question)),
          competitors: client.competitors,
          models,
          operation: question ? "question_rerun" : "model_rerun",
          rerunMode: request.mode,
          userLocation: client.penetrationUserLocation,
          samplesPerQuestion: request.samplesPerQuestion,
        },
      })
      if (!job.id) throw new Error("重新检测未能开始，请稍后重试。")
      setStartedReruns(current => current.includes(job.id) ? current : [...current, job.id])
      setRunningReruns(current => ({ ...current, [job.id]: scope }))
    } catch (e) {
      setError(e instanceof Error ? e.message : "重新检测未能开始，请稍后重试。")
    } finally {
      setRunningReruns(current => {
        const next = { ...current }
        delete next[startingKey]
        return next
      })
    }
  }

  const rerunJobIds = useMemo(() => Array.from(new Set([
    ...(client.penetrationRerunJobId ? [client.penetrationRerunJobId] : []),
    ...(client.penetrationRerunJobIds || []),
    ...startedReruns,
  ])).filter(id => !hiddenReruns.includes(id)), [
    client.penetrationRerunJobId,
    client.penetrationRerunJobIds,
    startedReruns,
    hiddenReruns,
  ])
  const clearRerunReview = useCallback((jobId: string) => {
    setHiddenReruns(current => current.includes(jobId) ? current : [...current, jobId])
    setRunningReruns(current => {
      const next = { ...current }
      delete next[jobId]
      return next
    })
  }, [])
  const trackRerun = useCallback((jobId: string, models: ModelKey[], running: boolean, question?: string) => {
    setRunningReruns(current => {
      if (running ? current[jobId]?.models.join() === models.join() && current[jobId]?.question === question : !current[jobId]) return current
      const next = { ...current }
      if (running) next[jobId] = { models, question }
      else delete next[jobId]
      return next
    })
  }, [])
  const busyRerunModels = useMemo(() => new Set(Object.values(runningReruns).flatMap(rerun => rerun?.models || [])), [runningReruns])
  const busyRerunQuestions = useMemo(() => new Set(Object.values(runningReruns)
    .flatMap(rerun => rerun?.question ? [questionIdentityKey(rerun.question)] : [])), [runningReruns])
  const modelRerunActive = Object.values(runningReruns).some(rerun => rerun && !rerun.question)
  const applyRerunPenetration = useCallback((penetration: PenetrationResult, undoFrom?: string) => {
    // Parallel jobs can be polled out of order. Undo deliberately restores an
    // earlier version; an older completion must never replace a newer report.
    const publishedAt = Date.parse(publishedResultAtRef.current)
    if (undoFrom
      ? publishedAt > Date.parse(undoFrom)
      : Date.parse(penetration.generatedAt) <= publishedAt) return
    publishedResultAtRef.current = penetration.generatedAt
    onChangeClient({ penetration })
  }, [onChangeClient])

  function handleRetryIncomplete() {
    if (loading || retryableSlots.length === 0 || !canExecute) return
    const originalIndexes = Array.from(
      new Set(retryableSlots.map(slot => slot.questionIndex)),
    ).sort((left, right) => left - right)
    const questionIndexMap = new Map(
      originalIndexes.map((questionIndex, newIndex) => [questionIndex, newIndex]),
    )
    const questionByIndex = new Map(
      retryableSlots.map(slot => [slot.questionIndex, slot.question]),
    )
    const questions = originalIndexes.map(index => questionByIndex.get(index) || "")
    const models = Array.from(new Set(retryableSlots.map(slot => slot.model)))
    const slotSelection = retryableSlots.map(slot => ({
      model: slot.model,
      questionIndex: questionIndexMap.get(slot.questionIndex)!,
    }))

    void handleRun({
      questions,
      models,
      brandAliases: client.brandAliases ?? [],
      competitors: client.competitors,
      questionIntents: (client.questionIntentHints || [])
        .filter(hint => questions.includes(hint.question)),
      operation: "append",
      slotSelection,
    })
  }

  async function handleStop() {
    const jobId = client.penetrationJobId
    if (!jobId) return
    setProgressLabel("正在停止检测...")
    try {
      await apiFetch(`/api/penetration/jobs/${jobId}`, {
        method: "PATCH",
        cache: "no-store",
      })
    } finally {
      onChangeClient({ penetrationJobId: undefined })
      setLoading(false)
      setRetestingSampleId(null)
      setProgressLabel("")
      setError(client.penetration ? "检测已停止，已保留当前完成结果。" : "检测已停止。")
    }
  }

  async function handleReanalyzeBrands() {
    if (loading || reanalyzingBrands || !canExecute) return
    setReanalyzingBrands(true)
    setError(null)
    try {
      const response = await apiFetch("/api/penetration/reanalyze", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientId: client.id }),
      })
      const payload = await readApiJson<{
        result?: PenetrationResult
        error?: string
      }>(response, "品牌榜重新整理")
      if (!response.ok || !payload.result) {
        throw new Error(payload.error || "品牌榜重新整理失败")
      }
      publishedResultAtRef.current = payload.result.generatedAt
      onChangeClient({ penetration: payload.result })
      setCompletionNotice("品牌与同行实体已根据原始联网回答重新整理，图表已更新。")
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "品牌榜重新整理失败")
    } finally {
      setReanalyzingBrands(false)
    }
  }

  // Names that are not competitors: the admin's list and this client's own.
  const globalExcluded = useGlobalExcludedSubjects()
  const clientExcluded = useMemo(() => client.excludedSubjects ?? [], [client.excludedSubjects])
  const excludedSubjects = useMemo(() => [...globalExcluded, ...clientExcluded], [globalExcluded, clientExcluded])
  const [exclusionPending, setExclusionPending] = useState<string | null>(null)
  const [exclusionError, setExclusionError] = useState("")

  // The server saves the list and the rankings worked out with it; the page
  // then echoes the list, which changes nothing there.
  const changeExclusion = useCallback(async (name: string, restore: boolean) => {
    setExclusionPending(name)
    setExclusionError("")
    try {
      const response = await apiFetch("/api/penetration/excluded-subjects/client", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientId: client.id, teamId, ...(restore ? { remove: name } : { add: name }) }),
      })
      const data = await readApiJson<{ excludedSubjects?: string[]; error?: string }>(response, "排除名单保存")
      if (!response.ok) throw new Error(data.error || "排除名单保存失败")
      onChangeClient({ excludedSubjects: data.excludedSubjects?.length ? data.excludedSubjects : undefined })
    } catch (caught) {
      setExclusionError(caught instanceof Error ? caught.message : "排除名单保存失败")
    } finally {
      setExclusionPending(null)
    }
  }, [client.id, teamId, onChangeClient])

  // 旧报告也在展示时按最新规则重算，避免历史 hitOur=false 把简称命中显示成 0%。
  const pen = useMemo(() => {
    if (!client.penetration) return undefined
    // Overview access keeps the server's figures but omits raw answers.
    if (Object.keys(client.penetration.byModel).length === 0) return client.penetration
    return {
      ...client.penetration,
      aggregated: aggregatePenetration(
        client.penetration.byModel,
        client.ourBrand,
        client.brandAliases ?? [],
        client.competitors,
        subjectType,
        {
          plannedSlots: client.penetration.aggregated.plannedSlots,
          modelCount: Object.keys(client.penetration.byModel).length,
          excludedSubjects,
        },
      ),
    }
  }, [
    excludedSubjects,
    client.penetration,
    client.ourBrand,
    client.brandAliases,
    client.competitors,
    subjectType,
  ])
  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-center sm:justify-between">
        <CardTitle className="flex items-center gap-3 text-sm text-slate-800 sm:text-base">
          <ModuleBadge module="penetration" />
          <span className="geo-module-title min-w-0 text-base sm:text-lg">
            {subjectType === "person" ? "个人 IP 可见度与同行情报" : "AI 疑问句检测"}
          </span>
        </CardTitle>
        {canExecute || !questionReadOnly ? (
          <Button type="button" className="w-full shrink-0 sm:w-auto" aria-controls={detectionConfigId} onClick={openQuestionEntry}>
            <Pencil aria-hidden="true" />
            {questionReadOnly ? "发起检测" : canExecute ? "填写疑问句 / 发起检测" : "填写疑问句"}
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-5">
        {rerunJobIds.map(jobId => (
          <ModelRerunReview
            key={jobId}
            jobId={jobId}
            canExecute={canExecute}
            onPenetration={applyRerunPenetration}
            onClear={clearRerunReview}
            onStatus={trackRerun}
          />
        ))}
        {pen ? <PenetrationResultSummary result={pen} questionListId={questionListId} showRawAnswers={Object.keys(pen.byModel).length > 0} /> : null}
        <details key={client.id} id={detectionConfigId} ref={detectionConfigRef} open={!pen || loading || Boolean(error) || retryableSlots.length > 0} className="no-print min-w-0 rounded-lg border border-slate-200 bg-slate-50 p-4 sm:p-5">
          <summary className="cursor-pointer text-sm font-semibold text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#1677FF]">检测配置与任务状态</summary>
          <div className="pt-4">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/70 pb-3">
            <div>
              <div className="text-sm font-semibold text-slate-900">检测配置</div>
              <div className="mt-0.5 text-[11px] text-slate-500">填写检测范围，完成后将在下方展示结果和来源</div>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <PenetrationAutomationPanel
                key={client.id}
                client={client}
                canExecute={canExecute}
                canManage={canManageAutomation}
                teamId={teamId}
              />
              <div className="rounded-md bg-[#001D66] px-2.5 py-1 text-[10px] font-semibold text-cyan-100">
                可审计联网 · 纯净盲测
              </div>
            </div>
          </div>
            <BatchInputPanel
              key={client.id}
              client={client}
              onChangeClient={onChangeClient}
              onRun={handleRun}
              onStop={handleStop}
              loading={loading}
              error={error}
              skipped={skipped}
              modelErrors={modelErrors}
              modelProgress={modelProgress}
              progressLabel={progressLabel}
              identityReadOnly={identityReadOnly}
              questionReadOnly={questionReadOnly}
              canExecute={canExecute}
              questionEntryRef={questionEntryRef}
            />
            {!loading && retryableSlots.length > 0 ? (
              <div className="mt-3 flex flex-col gap-3 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="text-xs font-semibold text-amber-900">
                    仍有 {retryableSlots.length} 项联网回答未完成
                  </div>
                  <div className="mt-0.5 text-[11px] text-amber-700">
                    已完成结果会继续保留，仅重新检测这些未完成项。
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleRetryIncomplete}
                  disabled={!canExecute}
                  className="inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-md bg-amber-600 px-3 text-xs font-semibold text-white transition hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  仅重新检测未完成项
                </button>
              </div>
            ) : null}
          </div>
        </details>

        <div className="min-w-0 space-y-4">
            {!pen ? (
                <div className="geo-empty-state min-h-[180px]">
                <div>
                  <div className="text-sm text-slate-500 mb-1">尚未生成检测结果</div>
                  <div className="text-xs text-slate-400">
                    展开检测配置，确认问题和模型后开始检测；完成后会自动保存结果
                  </div>
                </div>
              </div>
            ) : (
              <>
              {canExecute ? (
                <ShareLinkPanel clientId={client.id} teamId={teamId} reportGeneratedAt={pen.generatedAt} />
              ) : null}
              <PenetrationResultsBody
                questionListId={questionListId}
                pen={pen}
                ourBrand={client.ourBrand}
                brandAliases={client.brandAliases ?? []}
                competitors={client.competitors}
                subjectType={subjectType}
                actions={{
                  canExecute,
                  loading,
                  reanalyzingBrands,
                  onReanalyzeBrands: handleReanalyzeBrands,
                  exclusions: {
                    clientExcluded,
                    globalExcluded,
                    pending: exclusionPending,
                    error: exclusionError,
                    onExclude: name => void changeExclusion(name, false),
                    onRestore: name => void changeExclusion(name, true),
                  },
                  rerunningModels: busyRerunModels,
                  rerunningQuestions: busyRerunQuestions,
                  modelRerunActive,
                  defaultSamples: client.penetrationSamplesPerQuestion ?? 1,
                  onRerun: request => void handleModelRerun(request),
                  onQuestionRerun: request => void handleModelRerun(request),
                  onRetest: handleRetest,
                  retestingSampleId,
                }}
              />
              </>
            )}
        </div>
      </CardContent>

      {completionNotice ? createPortal(
        <div
          className="no-print fixed bottom-6 right-6 z-[110] max-w-sm rounded-lg border border-emerald-300/70 bg-emerald-600 px-4 py-3 text-sm leading-relaxed text-white shadow-2xl shadow-emerald-300/40 animate-fade-in-up"
          role="status"
          aria-live="polite"
        >
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="flex-1">{completionNotice}</div>
            <button
              type="button"
              onClick={() => setCompletionNotice("")}
              className="-mr-1 shrink-0 rounded p-0.5 text-white/80 transition hover:bg-white/10 hover:text-white"
              aria-label="关闭完成提示"
              title="关闭"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>,
        document.body,
      ) : null}
    </Card>
  )
}

export interface PenetrationResultsActions {
  canExecute: boolean
  loading: boolean
  reanalyzingBrands: boolean
  onReanalyzeBrands: () => void
  rerunningModels: ReadonlySet<ModelKey>
  rerunningQuestions: ReadonlySet<string>
  modelRerunActive: boolean
  defaultSamples: number
  onRerun: (request: ModelRerunRequest) => void
  onQuestionRerun: (request: QuestionRerunRequest) => void
  onRetest: (model: ModelKey, item: PenetrationItem, sampleKey: string) => void
  retestingSampleId: string | null
  exclusions: {
    clientExcluded: string[]
    globalExcluded: string[]
    pending: string | null
    error: string
    onExclude: (name: string) => void
    onRestore: (name: string) => void
  }
}

/**
 * The detection results: rates, rankings, per-model data and every raw
 * answer. Without actions it is read-only, as on a shared link.
 */
export function PenetrationResultsBody({
  questionListId,
  pen,
  ourBrand,
  brandAliases,
  competitors,
  subjectType,
  actions,
}: {
  questionListId?: string
  pen: PenetrationResult
  ourBrand: string
  brandAliases: string[]
  competitors: string[]
  subjectType: AnalysisSubjectType
  actions?: PenetrationResultsActions
}) {
  const topIndustryShare = pen.aggregated.industryShare.slice(0, 10)
  const loading = actions?.loading ?? false
  // A question picked in the per-question panel narrows the raw answers to it.
  const [answerQuestion, setAnswerQuestion] = useState<string | null>(null)
  const [rerunQuestion, setRerunQuestion] = useState<string | null>(null)
  const rerunModels = Object.keys(pen.byModel).filter(model => pen.byModel[model as ModelKey]?.length) as ModelKey[]
  const answersRef = useRef<HTMLDivElement>(null)
  const viewAnswers = useCallback((question: string) => {
    setAnswerQuestion(question)
    window.requestAnimationFrame(() => answersRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }))
  }, [])
  return (
    <>
      {pen.extraction?.status !== "complete" ? (
        <div className="no-print flex flex-col gap-3 rounded-lg border border-amber-200 bg-amber-50/80 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="text-xs font-semibold text-amber-950">
              {pen.extraction
                ? `品牌榜已完成 ${pen.extraction.succeeded}/${pen.extraction.total} 条回答整理`
                : "这份报告尚未记录品牌榜完整性"}
            </div>
            <div className="mt-1 text-[11px] leading-5 text-amber-800">
              {pen.extraction?.status === "pending"
                ? "原始联网回答已经保留，品牌与同行名单仍在整理；未完成项暂不进入排行榜。"
                : "未完整识别的回答暂不进入排行榜，避免把客户品牌单独展示成失真的完整结果。"}
            </div>
          </div>
          {actions && !loading ? (
            <button
              type="button"
              onClick={actions.onReanalyzeBrands}
              disabled={actions.reanalyzingBrands || !actions.canExecute}
              className="inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-md bg-amber-600 px-3 text-xs font-semibold text-white transition hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${actions.reanalyzingBrands ? "animate-spin" : ""}`} />
              {actions.reanalyzingBrands ? "正在重新整理" : "重新整理品牌榜"}
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <div className="geo-data-panel min-w-0 rounded-lg p-4">
          <div className="geo-section-kicker mb-1">
            {subjectType === "person" ? "个人 IP 被提及率" : "品牌被提及率"}
          </div>
          <PenetrationDonut
            rate={pen.aggregated.penetrationRate}
            mentions={pen.aggregated.ourMentions}
            totalSlots={pen.aggregated.totalSlots}
          />
        </div>
        <div className="geo-data-panel min-w-0 rounded-lg p-4">
          <BrandRankingCard
            ranking={pen.aggregated.ourRanking}
            totalBrands={pen.aggregated.industryShare.length}
            perModelRate={pen.aggregated.perModelRate}
            topCompetitors={pen.aggregated.topCompetitors}
            subjectType={subjectType}
          />
        </div>
      </div>

      {pen.aggregated.questionStats?.length ? (
        <QuestionRankingPanel
          id={questionListId}
          stats={pen.aggregated.questionStats}
          subjectType={subjectType}
          onViewAnswers={viewAnswers}
          onExcludeSubject={actions?.exclusions.onExclude}
          onRerun={actions?.canExecute ? setRerunQuestion : undefined}
          rerunDisabled={loading || actions?.modelRerunActive || rerunModels.length === 0}
          rerunningQuestions={actions?.rerunningQuestions}
          recommendation={pen.aggregated.recommendation ? { report: pen.aggregated.recommendation, byModel: pen.byModel, showRawAnswers: Object.keys(pen.byModel).length > 0 } : undefined}
        />
      ) : null}

      {rerunQuestion && actions?.canExecute && rerunModels.length > 0 ? (
        <ModelRerunDialog
          model={rerunModels[0]}
          question={rerunQuestion}
          models={rerunModels}
          questionCount={1}
          defaultSamples={actions.defaultSamples}
          onClose={() => setRerunQuestion(null)}
          onConfirm={input => {
            actions.onQuestionRerun({ question: rerunQuestion, models: rerunModels, ...input })
            setRerunQuestion(null)
          }}
        />
      ) : null}

      <PenetrationSampleQualityPanel aggregated={pen.aggregated} />

      {/* The data check and re-runs are for whoever runs the detection. */}
      {actions ? (
        <ModelHealthPanel
          result={pen}
          subjectType={subjectType}
          canRerun={actions.canExecute}
          busy={loading || Boolean(actions.rerunningQuestions.size)}
          rerunningModels={actions.rerunningModels}
          defaultSamples={actions.defaultSamples}
          onRerun={actions.onRerun}
        />
      ) : null}

      <div className="grid min-w-0 gap-4 xl:grid-cols-2">
        <div className="geo-data-panel flex min-h-[340px] min-w-0 flex-col overflow-hidden rounded-lg p-4">
          <div className="geo-section-kicker mb-3 shrink-0">
            {subjectType === "person" ? "同行人物可见度" : "全品牌提及率"} Top {topIndustryShare.length}
          </div>
          <div className="min-h-0 flex-1">
            <IndustryShareChart
              compact
              items={topIndustryShare}
              ourBrand={ourBrand}
              totalSlots={pen.aggregated.totalSlots}
              subjectType={subjectType}
            />
          </div>
        </div>

        {pen.aggregated.perModelRate.length > 0 && (
          <div className="geo-data-panel flex min-h-[340px] min-w-0 flex-col overflow-hidden rounded-lg p-4">
            <div className="mb-3 flex shrink-0 items-center justify-between gap-3">
              <div className="geo-section-kicker">
                各模型被提及率对比
              </div>
              <div className="inline-flex shrink-0 items-center gap-1.5 text-[10px] text-amber-600">
                <span className="inline-block w-3 border-t-2 border-dashed border-amber-400"></span>
                整体均值
              </div>
            </div>
            <div className="min-h-0 flex-1">
              <ModelRateTrend
                compact
                perModelRate={pen.aggregated.perModelRate}
                overallRate={pen.aggregated.penetrationRate}
              />
            </div>
          </div>
        )}

        {subjectType === "person" && (pen.aggregated.institutionShare?.length || 0) > 0 ? (
          <div className="geo-data-panel flex min-h-[340px] min-w-0 flex-col overflow-hidden rounded-lg p-4">
            <div className="geo-section-kicker mb-3 shrink-0">
              关联机构提及 Top {Math.min(10, pen.aggregated.institutionShare?.length || 0)}
            </div>
            <div className="min-h-0 flex-1">
              <IndustryShareChart
                compact
                items={(pen.aggregated.institutionShare || []).slice(0, 10)}
                ourBrand=""
                totalSlots={pen.aggregated.totalSlots}
                subjectType="person"
                entityLabel="关联机构"
                highlightTarget={false}
              />
            </div>
          </div>
        ) : null}
      </div>

      {subjectType !== "person" && pen.aggregated.industryShare.some(item => item.perModel) ? (
        <div className="geo-data-panel min-w-0 rounded-lg p-4">
          <div className="mb-1 geo-section-kicker">头部品牌分模型提及率</div>
          <p className="mb-3 text-[11px] leading-5 text-slate-500">
            同一品牌在不同模型上的提及率可能相差数倍，与外部检测工具对比时请按模型逐一对照。
          </p>
          <BrandModelMatrix items={pen.aggregated.industryShare} ourBrand={ourBrand} />
        </div>
      ) : null}

      {actions && subjectType !== "person" ? (
        <ExcludedSubjectsPanel
          ranking={pen.aggregated.industryShare.filter(item => !isSameSubject(item.brand, ourBrand, subjectType))}
          excludedShare={pen.aggregated.excludedShare ?? []}
          clientExcluded={actions.exclusions.clientExcluded}
          globalExcluded={actions.exclusions.globalExcluded}
          pending={actions.exclusions.pending}
          error={actions.exclusions.error}
          onExclude={actions.exclusions.onExclude}
          onRestore={actions.exclusions.onRestore}
        />
      ) : null}

      <BrandAndKeywordPanels
        penetration={pen}
        ourBrand={ourBrand}
        brandAliases={brandAliases}
        competitors={competitors}
        subjectType={subjectType}
      />

      <div ref={answersRef} className="scroll-mt-4">
      <RawAnswersPanel
        focusQuestion={answerQuestion}
        onClearFocus={() => setAnswerQuestion(null)}
        byModel={pen.byModel}
        ourBrand={ourBrand}
        brandAliases={brandAliases}
        onRetest={actions?.onRetest}
        retestingSampleId={actions?.retestingSampleId ?? null}
        retestDisabled={loading || !actions?.canExecute}
        subjectType={subjectType}
      />
      </div>

      <div className="text-[11px] text-slate-400 text-right">
        生成于 {new Date(pen.generatedAt).toLocaleString("zh-CN")}
      </div>
    </>
  )
}

function formatPenetrationJobProgress(job: PenetrationJobRecord): string {
  if (job.queuePosition) {
    const position = `排队第 ${job.queuePosition} 位`
    return job.completedSlots > 0
      ? `已完成 ${job.completedSlots}/${job.totalSlots} · ${position}`
      : `检测已提交 · ${position}`
  }
  if (job.status === "queued") {
    return "检测已提交，正在排队..."
  }
  const base = `已完成 ${job.completedSlots}/${job.totalSlots}`
  if ((job.activeSlots || 0) > 0) {
    const waiting = job.waitingSlots || 0
    return `${base} · ${job.activeSlots} 项正在并行联网${
      waiting > 0 ? ` · ${waiting} 项等待补采` : ""
    }`
  }
  if ((job.queuedSlots || 0) > 0 && job.schedulerVersion === "v3") {
    return `${base} · 正在等待空闲检测通道`
  }
  if (job.phase === "preflight") {
    return "检测已提交，正在分配检测通道..."
  }
  if (job.phase !== "retrying") return `${base} · 正在联网检测`

  const retrying = job.retryingSlots || 0
  if (!job.nextRetryAt) return `${base} · 正在补全 ${retrying} 项结果`
  const waitSeconds = Math.max(0, Math.ceil((Date.parse(job.nextRetryAt) - Date.now()) / 1000))
  const waitLabel = waitSeconds >= 60
    ? `${Math.ceil(waitSeconds / 60)} 分钟内`
    : `${Math.max(1, waitSeconds)} 秒内`
  return `${base} · ${retrying} 项待补全，${waitLabel}继续`
}

function RawAnswersPanel({
  focusQuestion,
  onClearFocus,
  byModel,
  ourBrand,
  brandAliases,
  onRetest,
  retestingSampleId,
  retestDisabled,
  subjectType,
}: {
  byModel: PenetrationResult["byModel"]
  ourBrand: string
  brandAliases: string[]
  /** Shows only this question's answers, opened. */
  focusQuestion?: string | null
  onClearFocus?: () => void
  /** Omitted on a read-only view, which hides the per-answer re-test. */
  onRetest?: (model: ModelKey, item: PenetrationItem, sampleKey: string) => void
  retestingSampleId: string | null
  retestDisabled: boolean
  subjectType: AnalysisSubjectType
}) {
  const models = (Object.keys(byModel) as ModelKey[]).filter(m => byModel[m]?.length)
  const [openState, setOpen] = useState(false)
  const focus = focusQuestion?.trim() || ""
  const open = openState || Boolean(focus)
  const [activeModel, setActive] = useState<ModelKey | null>(models[0] ?? null)
  const currentModel = activeModel && models.includes(activeModel) ? activeModel : models[0] ?? null
  const targetSubjectNames = [ourBrand, ...brandAliases].map(name => name.trim()).filter(Boolean)
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [query, setQuery] = useState("")
  const [hitFilter, setHitFilter] = useState<"all" | "hit" | "miss">("all")
  const [sourcesOpen, setSourcesOpen] = useState(false)

  if (models.length === 0 || !currentModel) return null

  function isTargetSubject(subject: string): boolean {
    return targetSubjectNames.some(name => isSameSubject(subject, name, subjectType))
  }

  const items = byModel[currentModel] ?? []
  // While one question is picked, the source overview covers its answers only.
  const shownItems = focus ? items.filter(item => item.question.trim() === focus) : items
  const modelDomainStats = getModelDomainStats(shownItems)
  const topSource = modelDomainStats[0] ?? null
  const sourceTotal = modelDomainStats.reduce((sum, item) => sum + item.count, 0)
  const auditStats = getModelAuditStats(shownItems)
  const questionOccurrences = new Map<string, number>()
  const rows = items.map((item, index) => {
    const questionKey = item.question.trim()
    const ordinal = (questionOccurrences.get(questionKey) ?? 0) + 1
    questionOccurrences.set(questionKey, ordinal)
    return {
      item,
      index,
      ordinal,
      key: item.sampleId || `legacy_${currentModel}_${index}`,
      hit: typeof item.hitOur === "boolean"
        ? item.hitOur
        : ourBrand
          ? item.mentionedBrands.some(b => isTargetSubject(b))
          : false,
    }
  })
  // A question asked several times is one entry; its repeats are picked beside the answer.
  const groups: { question: string; number: number; rows: typeof rows; hits: number }[] = []
  for (const row of focus ? rows.filter(row => row.item.question.trim() === focus) : rows) {
    const question = row.item.question.trim()
    let group = groups.find(entry => entry.question === question)
    if (!group) {
      group = { question, number: groups.length + 1, rows: [], hits: 0 }
      groups.push(group)
    }
    group.rows.push(row)
    if (row.hit) group.hits++
  }
  const hitCount = groups.filter(group => group.hits > 0).length
  const keyword = query.trim().toLowerCase()
  const visibleGroups = groups.filter(group =>
    (!keyword || group.question.toLowerCase().includes(keyword))
    && (hitFilter === "all" || (hitFilter === "hit") === group.hits > 0),
  )
  const selectedPosition = Math.max(0, visibleGroups.findIndex(group => group.rows.some(row => row.index === selectedIndex)))
  const selectedGroup = visibleGroups[selectedPosition] ?? null
  const selected = selectedGroup
    ? selectedGroup.rows.find(row => row.index === selectedIndex) ?? selectedGroup.rows[0]
    : null

  // Another model opens on the same question, and the same repeat of it.
  function switchModel(next: ModelKey) {
    if (selected) {
      const nextIndex = matchingIndex(byModel[next] ?? [], selected.item.question.trim(), selected.ordinal - 1)
      setSelectedIndex(Math.max(0, nextIndex))
    }
    setActive(next)
  }

  const filters = [
    { key: "all" as const, label: "全部", count: groups.length },
    { key: "hit" as const, label: "命中", count: hitCount },
    { key: "miss" as const, label: "未命中", count: groups.length - hitCount },
  ]

  return (
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <button
        onClick={() => {
          if (open) onClearFocus?.()
          setOpen(!open)
        }}
        className="w-full flex items-center justify-between px-4 py-3 hover:bg-slate-50/70 transition group"
      >
        <div className="flex items-center gap-2.5">
          <span className="w-7 h-7 rounded-lg bg-gradient-to-br from-cyan-400 to-blue-500 flex items-center justify-center shadow-sm group-hover:scale-105 transition-transform">
            <MessageSquare className="h-3.5 w-3.5 text-white" />
          </span>
          <div className="text-left">
            <div className="text-sm font-medium text-slate-800">原始联网回答与来源</div>
            <div className="text-[11px] text-slate-500">
              按手机 App 界面查看各模型的完整回答，来源可点击打开
            </div>
          </div>
        </div>
        <ChevronDown
          className={`h-4 w-4 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div className="border-t border-slate-100">
          {focus ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-blue-100 bg-blue-50/60 px-4 py-2 text-xs text-[#003EB3]">
              <span className="min-w-0">只看这一题：<b>{focus}</b></span>
              <button type="button" onClick={() => onClearFocus?.()} className="shrink-0 text-[#1677FF] hover:underline">
                显示全部问题
              </button>
            </div>
          ) : null}
          <div className="flex flex-wrap gap-1.5 px-4 py-3 bg-slate-50/40 border-b border-slate-100">
            {models.map(m => (
              <button
                key={m}
                onClick={() => switchModel(m)}
                className={`text-xs px-3 py-1.5 rounded-lg transition font-medium ${
                  currentModel === m
                    ? "bg-[#1677FF] text-white shadow"
                    : "bg-white text-slate-600 border border-slate-200 hover:border-[#1677FF]"
                }`}
              >
                <span className="inline-flex items-center gap-1.5">
                  <ModelIdentity model={m} />
                  · {focus
                    ? (byModel[m] || []).filter(item => item.question.trim() === focus).length
                    : byModel[m]?.length ?? 0} 条
                </span>
              </button>
            ))}
          </div>
          <div className="bg-cyan-50/40 border-b border-cyan-100">
            <button
              type="button"
              onClick={() => setSourcesOpen(value => !value)}
              className="flex w-full items-center gap-2 px-4 py-2.5 text-left transition hover:bg-cyan-50/80"
              aria-expanded={sourcesOpen}
            >
              <span className="w-6 h-6 shrink-0 rounded-lg bg-white border border-cyan-100 flex items-center justify-center text-cyan-700">
                <Globe2 className="h-3.5 w-3.5" />
              </span>
              <span className="shrink-0 text-xs font-semibold text-slate-800">来源网站概览</span>
              <span className="min-w-0 flex-1 truncate text-[11px] text-slate-500">
                {topSource
                  ? `${modelDomainStats.length} 个网站 · 引用 ${sourceTotal} 次 · 最高频 ${topSource.domain}`
                  : "未返回可核验的来源网站"}
              </span>
              <span className="shrink-0 text-[11px] font-medium text-[#1677FF]">{sourcesOpen ? "收起" : "展开"}</span>
              <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-[#1677FF] transition-transform ${sourcesOpen ? "rotate-180" : ""}`} />
            </button>
            {sourcesOpen ? (
              <div className="px-4 pb-3">
                <div className="text-[11px] text-slate-500 leading-relaxed">
                  汇总 {MODEL_LABELS[currentModel]} {focus ? "这一题" : "本次"}回答引用的公开网页；未返回网址的回答会单独标记。
                </div>
                <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <AuditStatCard label="回答方式" value={auditStats.modeSummary} />
                  <AuditStatCard label="纯净出站已核验" value={`${auditStats.rawQuestionOnly}/${shownItems.length}`} />
                  <AuditStatCard label="可核验联网回答" value={`${auditStats.webVerified}/${shownItems.length}`} />
                </div>
                {modelDomainStats.length > 0 ? (
                  <div className="mt-3 grid max-h-[320px] grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                    {modelDomainStats.map(source => (
                      <div
                        key={source.domain}
                        className="bg-white border border-cyan-100 rounded-lg px-2.5 py-2 min-w-0"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-slate-700 truncate">
                            {source.domain}
                          </span>
                          <span className="text-[10px] font-semibold text-cyan-700 whitespace-nowrap">
                            {source.count} 次
                          </span>
                        </div>
                        <div className="mt-1 h-1.5 rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-cyan-500 to-blue-500"
                            style={{
                              width: `${Math.max(10, Math.round((source.count / sourceTotal) * 100))}%`,
                            }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="mt-3 text-[11px] text-slate-500 bg-white/70 border border-dashed border-cyan-100 rounded-lg px-3 py-2">
                    该模型本次未返回可核验的来源网站，可以重新检测本题。
                  </div>
                )}
              </div>
            ) : null}
          </div>
          <div className="grid gap-4 p-4 lg:grid-cols-[minmax(240px,300px)_minmax(0,1fr)]">
            <aside className="flex min-w-0 flex-col self-start rounded-xl border border-slate-200 bg-slate-50/60 lg:sticky lg:top-4">
              <div className="space-y-2 border-b border-slate-200 p-3">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    value={query}
                    onChange={event => setQuery(event.target.value)}
                    placeholder="搜索疑问句"
                    className="h-8 w-full rounded-lg border border-slate-200 bg-white pl-8 pr-7 text-xs text-slate-700 outline-none transition focus:border-[#1677FF]"
                  />
                  {query ? (
                    <button
                      type="button"
                      onClick={() => setQuery("")}
                      className="absolute right-1.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-slate-400 hover:text-slate-600"
                      aria-label="清空搜索"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                </div>
                <div className="flex gap-1">
                  {filters.map(filter => (
                    <button
                      key={filter.key}
                      type="button"
                      onClick={() => setHitFilter(filter.key)}
                      className={`flex-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition ${
                        hitFilter === filter.key
                          ? "bg-[#1677FF] text-white"
                          : "border border-slate-200 bg-white text-slate-600 hover:border-[#1677FF]"
                      }`}
                    >
                      <span className="text-[11px]">{filter.label} {filter.count}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="max-h-72 overflow-y-auto p-1.5 lg:max-h-[680px]">
                {visibleGroups.length === 0 ? (
                  <div className="px-3 py-6 text-center text-[11px] text-slate-400">没有符合条件的疑问句</div>
                ) : visibleGroups.map(group => {
                  const active = group === selectedGroup
                  return (
                    <button
                      key={group.question}
                      type="button"
                      onClick={() => setSelectedIndex(group.rows[0].index)}
                      className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition ${
                        active ? "bg-white shadow-sm ring-1 ring-[#1677FF]/40" : "hover:bg-white"
                      }`}
                    >
                      <span className="mt-0.5 shrink-0 font-mono text-[10px] text-slate-400">
                        Q{String(group.number).padStart(2, "0")}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={`line-clamp-2 text-xs leading-relaxed ${active ? "font-medium text-[#003EB3]" : "text-slate-700"}`}>
                          {group.question}
                        </span>
                        <span className="mt-1 flex flex-wrap items-center gap-1.5">
                          <HitBadge hit={group.hits > 0} />
                          {group.rows.length > 1 ? (
                            <span className="text-[10px] text-slate-400">
                              {group.hits > 0 ? `${group.hits}/${group.rows.length} 次命中` : `检测 ${group.rows.length} 次`}
                            </span>
                          ) : null}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
            </aside>
            {selectedGroup && selected ? (
              <section className="min-w-0">
                <div className="mb-3 flex items-start gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5">
                  <span className="mt-0.5 shrink-0 font-mono text-[10px] text-slate-400">
                    Q{String(selectedGroup.number).padStart(2, "0")}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="break-words text-sm font-medium leading-relaxed text-slate-800">
                      {selected.item.question}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      {selectedGroup.rows.length > 1 ? selectedGroup.rows.map(row => (
                        <button
                          key={row.key}
                          type="button"
                          onClick={() => setSelectedIndex(row.index)}
                          title={row.item.sampleId || "历史结果"}
                          className={`inline-flex h-6 items-center gap-1 rounded border px-1.5 text-[10px] font-medium transition ${
                            row === selected
                              ? "border-[#1677FF] bg-[#1677FF] text-white"
                              : "border-blue-100 bg-blue-50 text-blue-700 hover:border-[#1677FF]"
                          }`}
                        >
                          <span className="text-[10px]">
                            第 {row.ordinal} 次
                            {row.hit ? <span className={`ml-0.5 ${row === selected ? "text-white" : "text-emerald-600"}`}>✓</span> : null}
                          </span>
                        </button>
                      )) : (
                        <span
                          className="whitespace-nowrap rounded border border-blue-100 bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700"
                          title={selected.item.sampleId || "历史结果"}
                        >
                          第 1 次检测
                        </span>
                      )}
                      <HitBadge hit={selected.hit} />
                      {onRetest ? <button
                        type="button"
                        onClick={() => onRetest(currentModel, selected.item, selected.key)}
                        disabled={retestDisabled}
                        className="inline-flex h-6 shrink-0 items-center gap-1 rounded border border-blue-200 bg-white px-1.5 text-[10px] font-medium text-[#1677FF] transition hover:border-[#1677FF] hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50"
                        title={`使用${MODEL_LABELS[currentModel]}重新联网检测本题，并保留当前回答`}
                      >
                        <RefreshCw className={`h-3 w-3 ${retestingSampleId === selected.key ? "animate-spin" : ""}`} />
                        重新检测
                      </button> : null}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <span className="mr-1 text-[11px] text-slate-400">{selectedPosition + 1} / {visibleGroups.length}</span>
                    <button
                      type="button"
                      onClick={() => setSelectedIndex(visibleGroups[selectedPosition - 1].rows[0].index)}
                      disabled={selectedPosition <= 0}
                      className="flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-slate-600 transition hover:border-[#1677FF] disabled:opacity-40"
                      aria-label="上一题"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedIndex(visibleGroups[selectedPosition + 1].rows[0].index)}
                      disabled={selectedPosition >= visibleGroups.length - 1}
                      className="flex h-7 w-7 items-center justify-center rounded-md border border-slate-200 text-slate-600 transition hover:border-[#1677FF] disabled:opacity-40"
                      aria-label="下一题"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap items-start gap-4">
                  <InlineMobileAnswer
                    model={currentModel}
                    item={selected.item}
                    ourBrand={ourBrand}
                    brandAliases={brandAliases}
                  />
                  <AnswerDetails item={selected.item} subjectType={subjectType} isTargetSubject={isTargetSubject} />
                </div>
              </section>
            ) : (
              <section className="flex min-h-40 items-center justify-center rounded-xl border border-dashed border-slate-200 text-xs text-slate-400">
                左侧没有符合条件的疑问句，换个关键词或筛选条件试试。
              </section>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

const SEARCH_MODE_LABELS: Record<PenetrationSearchMode, string> = {
  native_web: "官方原生联网",
  provider_hosted_web: "托管模型联网",
  external_tool_web: "官方模型＋外部联网",
  local_tool_search: "联网补充",
  presearch_context: "联网补充",
  none: "未联网",
}

const PROMPT_PURITY_LABELS: Record<PenetrationPromptPurity, string> = {
  raw_question_only: "原问题直接提问",
  tool_augmented: "联网辅助提问",
  search_context_augmented: "结合公开网页提问",
  unknown: "未记录",
}

function getSearchModeLabel(mode?: PenetrationSearchMode): string {
  return mode ? SEARCH_MODE_LABELS[mode] : "未记录"
}

function getPromptPurityLabel(purity?: PenetrationPromptPurity): string {
  return purity ? PROMPT_PURITY_LABELS[purity] : "未记录"
}

function getModelAuditStats(items: PenetrationItem[]): {
  modeSummary: string
  rawQuestionOnly: number
  webVerified: number
} {
  const modeCounts = new Map<string, number>()
  let rawQuestionOnly = 0
  let webVerified = 0
  for (const item of items) {
    const mode = detectedSearchLabel(item) ?? getSearchModeLabel(item.searchMode)
    modeCounts.set(mode, (modeCounts.get(mode) ?? 0) + 1)
    if (
      item.promptPurity === "raw_question_only"
      && item.requestAuditVerified === true
    ) rawQuestionOnly++
    if (item.webVerified === true) webVerified++
  }
  const modeSummary =
    Array.from(modeCounts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([mode, count]) => `${mode} ${count}`)
      .join(" / ") || "无"

  return { modeSummary, rawQuestionOnly, webVerified }
}

function AuditStatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-cyan-100 bg-white/80 px-2.5 py-2">
      <div className="text-[10px] text-slate-400">{label}</div>
      <div className="mt-0.5 text-[11px] font-semibold text-slate-700">{value}</div>
    </div>
  )
}

function AnswerAuditBadges({ item }: { item: PenetrationItem }) {
  const sourceCount = item.sourceCount ?? item.searchSources?.length ?? 0
  const verified = item.webVerified === true
  const executionOnly = verified && item.webExecutionVerified === true && sourceCount === 0
  const requestAudit = item.requestAudits?.at(-1)
  const requestAuditTitle = requestAudit
    ? [
        `模型：${requestAudit.modelProvider} / ${requestAudit.model}`,
        ...(requestAudit.modelProvider === "baidu_qianfan" ? [] : [`搜索：${requestAudit.searchProvider}`]),
        `端点：${requestAudit.endpointHost}`,
        `消息角色：${requestAudit.messageRoles.join(", ") || "无"}`,
        `工具：${requestAudit.toolNames.join(", ") || "无"}`,
      ].join("\n")
    : "历史结果没有保存出站请求证明"
  return (
    <div className="flex flex-wrap gap-1.5">
      <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-100">
        {detectedSearchLabel(item) ?? getSearchModeLabel(item.searchMode)}
      </span>
      <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-50 text-slate-600 border border-slate-200">
        {getPromptPurityLabel(item.promptPurity)}
      </span>
      <span
        className={`text-[10px] px-1.5 py-0.5 rounded border ${
          item.requestAuditVerified === true
            ? "bg-cyan-50 text-cyan-700 border-cyan-100"
            : "bg-slate-50 text-slate-500 border-slate-200"
        }`}
        title={requestAuditTitle}
      >
        {item.requestAuditVerified === true ? "真实出站已核验" : "出站证明未记录"}
      </span>
      <span
        className={`text-[10px] px-1.5 py-0.5 rounded border ${
          verified
            ? "bg-emerald-50 text-emerald-700 border-emerald-100"
            : item.webSearchDeclined === true
              ? "bg-slate-50 text-slate-600 border-slate-200"
              : "bg-amber-50 text-amber-700 border-amber-100"
        }`}
        title={item.webFailureReason || item.webVerificationNote}
      >
        {verified
          ? executionOnly
            ? "联网已执行"
            : "联网已验证"
          : item.webSearchDeclined === true
            ? "模型判断无需联网"
            : "联网不可验证"} · 来源 {sourceCount}
      </span>

    </div>
  )
}

function summarizeSourcesByDomain(sources: PenetrationSource[]): SourceDomainCount[] {
  const counts = new Map<string, number>()
  for (const source of sources) {
    if (!source.domain) continue
    counts.set(source.domain, (counts.get(source.domain) ?? 0) + 1)
  }
  return Array.from(counts.entries())
    .map(([domain, count]) => ({ domain, count }))
    .sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain))
}

function getModelDomainStats(items: PenetrationItem[]): SourceDomainCount[] {
  const counts = new Map<string, number>()
  for (const item of items) {
    const domains =
      item.sourceDomains && item.sourceDomains.length > 0
        ? item.sourceDomains
        : summarizeSourcesByDomain(item.searchSources ?? [])
    for (const source of domains) {
      counts.set(source.domain, (counts.get(source.domain) ?? 0) + source.count)
    }
  }
  return Array.from(counts.entries())
    .map(([domain, count]) => ({ domain, count }))
    .sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain))
}

function HitBadge({ hit }: { hit: boolean }) {
  return hit ? (
    <span className="whitespace-nowrap rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
      ✓ 命中
    </span>
  ) : (
    <span className="whitespace-nowrap rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
      未命中
    </span>
  )
}

function DetailBlock({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 text-[10px] font-medium text-slate-400">{label}</div>
      {children}
    </div>
  )
}

/** What the detection recorded about one answer, beside its phone view. */
function AnswerDetails({
  item,
  subjectType,
  isTargetSubject,
}: {
  item: PenetrationItem
  subjectType: AnalysisSubjectType
  isTargetSubject: (subject: string) => boolean
}) {
  const searchQueries = Array.from(new Set((item.searchQueries ?? []).filter(Boolean)))
  const organizations = subjectType === "person"
    ? (item.mentionedEntities || []).filter(entity => entity.kind === "organization")
    : []

  return (
    <div className="min-w-[220px] flex-1 space-y-3 rounded-xl border border-slate-200 bg-white p-3 lg:mt-[38px]">
      {item.sampledAt ? (
        <DetailBlock label="检测时间">
          <div className="text-[11px] text-slate-600">{new Date(item.sampledAt).toLocaleString("zh-CN")}</div>
        </DetailBlock>
      ) : null}
      <DetailBlock label="联网情况">
        <AnswerAuditBadges item={item} />
        {item.webFailureReason ? (
          <div className="mt-1.5 rounded border border-amber-100 bg-amber-50 px-2 py-1 text-[10px] text-amber-700">
            本条回答未返回可核验来源，可以重新检测。
          </div>
        ) : null}
      </DetailBlock>
      {searchQueries.length > 0 ? (
        <DetailBlock label="搜索关键词">
          <div className="flex flex-wrap gap-1">
            {searchQueries.map(query => (
              <span key={query} className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] text-slate-600">
                {query}
              </span>
            ))}
          </div>
        </DetailBlock>
      ) : null}
      <DetailBlock label={subjectType === "person" ? "同行人物" : "识别品牌"}>
        {item.extraction && item.extraction.status !== "succeeded" ? (
          <div className="flex items-center gap-1 text-[10px] text-amber-700">
            <RefreshCw className={`h-3 w-3 ${item.extraction.status === "pending" ? "animate-spin" : ""}`} />
            {item.extraction.status === "pending" ? "品牌名单正在整理" : "本条品牌名单待重新整理"}
          </div>
        ) : item.mentionedBrands.length > 0 ? (
          <div className="flex flex-wrap gap-1">
            {item.mentionedBrands.map((brand, index) => (
              <span
                key={`${brand}-${index}`}
                className={`text-[10px] px-1.5 py-0.5 rounded ${
                  isTargetSubject(brand)
                    ? "bg-gradient-to-r from-amber-200 to-yellow-200 text-amber-900 font-semibold"
                    : "bg-slate-100 text-slate-600"
                }`}
              >
                {brand}
              </span>
            ))}
          </div>
        ) : (
          <div className="text-[10px] text-slate-400">没有识别到</div>
        )}
      </DetailBlock>
      {organizations.length > 0 ? (
        <DetailBlock label="关联机构">
          <div className="flex flex-wrap gap-1">
            {organizations.map(entity => (
              <span
                key={`${entity.kind}-${entity.name}`}
                className="rounded bg-cyan-50 px-1.5 py-0.5 text-[10px] text-cyan-800 ring-1 ring-cyan-100"
              >
                {entity.name}
              </span>
            ))}
          </div>
        </DetailBlock>
      ) : null}
    </div>
  )
}

function BrandAndKeywordPanels({
  penetration,
  ourBrand,
  brandAliases,
  competitors,
  subjectType,
}: {
  penetration: PenetrationResult
  ourBrand: string
  brandAliases: string[]
  competitors: string[]
  subjectType: "brand" | "person"
}) {
  const cacheKey = penetration.generatedAt
  const voice = useMemo(
    () => computeBrandVoice(
      penetration.byModel,
      ourBrand,
      brandAliases,
      competitors,
      subjectType,
    ),
    [penetration.byModel, ourBrand, brandAliases, competitors, subjectType],
  )
  const competition = useMemo(
    () => computeKeywordCompetition(
      penetration.byModel,
      ourBrand,
      brandAliases,
      competitors,
      subjectType,
    ),
    [penetration.byModel, ourBrand, brandAliases, competitors, subjectType],
  )

  return (
    <div className="min-w-0">
      <div className="grid min-w-0 gap-4 xl:grid-cols-2 xl:items-start">
        <section
          aria-label={subjectType === "person" ? "人物声量表" : "品牌声量表"}
          className="min-h-[360px] min-w-0 overflow-hidden xl:aspect-square xl:min-h-0"
        >
          <BrandShareOfVoice
            key={`voice-${cacheKey}`}
            compact
            items={voice}
            subjectType={subjectType}
            rateLabel="提及率"
          />
        </section>
        <section
          aria-label="关键词竞争热度"
          className="min-h-[360px] min-w-0 overflow-hidden xl:aspect-square xl:min-h-0"
        >
          <KeywordCompetition
            key={`competition-${cacheKey}`}
            compact
            items={competition}
            subjectType={subjectType}
          />
        </section>
      </div>
    </div>
  )
}
