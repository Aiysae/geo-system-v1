"use client"

import { useCallback, useEffect, useState, type ReactNode } from "react"
import { ArrowRight, Check, Loader2, RotateCcw, Square, Undo2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { apiFetch, readApiJson } from "@/lib/api-fetch"
import { MODEL_LABELS } from "@/lib/model-labels"
import { ModelIdentity } from "@/components/model-identity"
import { recommendationRateLabel } from "./recommendation-details"
import type {
  ModelKey,
  PenetrationJobRecord,
  PenetrationModelRerunSnapshot,
  PenetrationModelStats,
  PenetrationResult,
} from "@/types"

interface Props {
  jobId: string
  canExecute: boolean
  onPenetration: (penetration: PenetrationResult, undoFrom?: string) => void
  onClear: (jobId: string) => void
  /** Scope covered by this re-run, and whether it is still running. */
  onStatus?: (jobId: string, models: ModelKey[], running: boolean, question?: string) => void
}

const POLL_MS = 3_000

function isRunning(job: PenetrationJobRecord): boolean {
  // The comparison is written just after sampling ends.
  return job.status === "queued" || job.status === "running" || job.modelRerun?.decision === "running"
}

type DecisionResponse = { job?: PenetrationJobRecord; penetration?: PenetrationResult; error?: string }

function rate(value: number | undefined): string {
  return value === undefined ? "—" : `${Math.round(value * 1000) / 10}%`
}

function share(count: number, total: number): string {
  return total > 0 ? `${count}/${total}` : "—"
}

function topDomain(stats: PenetrationModelStats | undefined): string {
  const top = stats?.topDomains[0]
  if (!top || !stats?.sourceCount) return "—"
  return `${top.domain} ${Math.round((top.count / stats.sourceCount) * 100)}%`
}

function Row({ label, before, after, emphasis = false }: {
  label: ReactNode
  before: string
  after: string
  emphasis?: boolean
}) {
  const changed = before !== after
  return (
    <tr className="border-t border-slate-100">
      <td className="py-1.5 pr-3 text-slate-500">{label}</td>
      <td className="px-2 py-1.5 text-right tabular-nums text-slate-600">{before}</td>
      <td className="px-1 py-1.5 text-center text-slate-300"><ArrowRight className="inline h-3 w-3" /></td>
      <td className={`px-2 py-1.5 text-right tabular-nums ${changed ? "font-semibold text-[#0958d9]" : "text-slate-600"} ${emphasis ? "text-sm" : ""}`}>
        {after}
      </td>
    </tr>
  )
}

function ComparisonTable({ before, after }: {
  before?: PenetrationModelRerunSnapshot
  after?: PenetrationModelRerunSnapshot
}) {
  if (before?.question || after?.question) {
    const bq = before?.question
    const aq = after?.question
    const models = Array.from(new Set([...(bq?.perModel || []), ...(aq?.perModel || [])].map(item => item.model)))
    return (
      <div className="grid gap-4 lg:grid-cols-2">
        <table className="w-full text-sm">
          <thead><tr className="text-slate-600"><th className="text-left font-medium">本题指标</th><th className="text-right font-medium">原结果</th><th /><th className="text-right font-medium">重测结果</th></tr></thead>
          <tbody>
            <Row label="本题我方提及率" before={rate(bq?.ourRate)} after={rate(aq?.ourRate)} emphasis />
            {bq?.recommendation || aq?.recommendation ? <Row label="本题我方推荐率" before={recommendationRateLabel(bq?.recommendation)} after={recommendationRateLabel(aq?.recommendation)} /> : null}
            <Row label="本题我方排名" before={bq?.ourRanking ? `第 ${bq.ourRanking}` : "未上榜"} after={aq?.ourRanking ? `第 ${aq.ourRanking}` : "未上榜"} />
            <Row label="本题回答数" before={String(bq?.answers ?? 0)} after={String(aq?.answers ?? 0)} />
            <Row label="总体提及率" before={rate(before?.overallRate)} after={rate(after?.overallRate)} />
            {before?.recommendation || after?.recommendation ? <Row label="总体推荐率" before={recommendationRateLabel(before?.recommendation)} after={recommendationRateLabel(after?.recommendation)} /> : null}
            <Row label="本题提及前三名" before={bq?.brands.slice(0, 3).map(item => item.brand).join("、") || "—"} after={aq?.brands.slice(0, 3).map(item => item.brand).join("、") || "—"} />
          </tbody>
        </table>
        <table className="w-full text-sm">
          <thead><tr className="text-slate-600"><th className="text-left font-medium">模型提及我方 / 回答数</th><th className="text-right font-medium">原结果</th><th /><th className="text-right font-medium">重测结果</th></tr></thead>
          <tbody>{models.map(model => {
            const b = bq?.perModel.find(item => item.model === model)
            const a = aq?.perModel.find(item => item.model === model)
            return <Row key={model} label={<ModelIdentity model={model} />} before={share(b?.mentions ?? 0, b?.total ?? 0)} after={share(a?.mentions ?? 0, a?.total ?? 0)} />
          })}</tbody>
        </table>
      </div>
    )
  }
  const b = before?.model
  const a = after?.model
  const brands = Array.from(new Set([
    ...(b?.topBrands || []).map(item => item.brand),
    ...(a?.topBrands || []).map(item => item.brand),
  ])).slice(0, 6)
  const brandRate = (stats: PenetrationModelStats | undefined, brand: string) => (
    stats?.topBrands.find(item => item.brand === brand)?.rate
  )
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-slate-400">
            <th className="py-1 text-left font-medium">指标</th>
            <th className="px-2 py-1 text-right font-medium">原结果</th>
            <th />
            <th className="px-2 py-1 text-right font-medium">重测结果</th>
          </tr>
        </thead>
        <tbody>
          <Row label="总体提及率" before={rate(before?.overallRate)} after={rate(after?.overallRate)} emphasis />
          {before?.recommendation || after?.recommendation ? <Row label="总体推荐率" before={recommendationRateLabel(before?.recommendation)} after={recommendationRateLabel(after?.recommendation)} /> : null}
          <Row label="我方行业排名" before={before?.ourRanking ? `第 ${before.ourRanking}` : "未上榜"} after={after?.ourRanking ? `第 ${after.ourRanking}` : "未上榜"} />
          <Row label="该模型我方提及率" before={rate(b?.ourRate)} after={rate(a?.ourRate)} emphasis />
          {b?.recommendation || a?.recommendation ? <Row label="该模型我方推荐率" before={recommendationRateLabel(b?.recommendation)} after={recommendationRateLabel(a?.recommendation)} /> : null}
          <Row label="回答数" before={String(b?.answers ?? "—")} after={String(a?.answers ?? "—")} />
          <Row label="未提及任何品牌" before={share(b?.noBrandAnswers ?? 0, b?.recognisedAnswers ?? 0)} after={share(a?.noBrandAnswers ?? 0, a?.recognisedAnswers ?? 0)} />
          <Row label="品牌识别失败" before={String(b?.extractionFailed ?? "—")} after={String(a?.extractionFailed ?? "—")} />
          <Row label="模型判断无需联网" before={String(b?.searchDeclined ?? "—")} after={String(a?.searchDeclined ?? "—")} />
          <Row label="平均来源" before={b ? b.avgSources.toFixed(1) : "—"} after={a ? a.avgSources.toFixed(1) : "—"} />
          <Row label="占比最高的来源" before={topDomain(b)} after={topDomain(a)} />
        </tbody>
      </table>
      {brands.length > 0 && (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-slate-400">
              <th className="py-1 text-left font-medium">头部品牌（该模型提及率）</th>
              <th className="px-2 py-1 text-right font-medium">原结果</th>
              <th />
              <th className="px-2 py-1 text-right font-medium">重测结果</th>
            </tr>
          </thead>
          <tbody>
            {brands.map(brand => (
              <Row key={brand} label={brand} before={rate(brandRate(b, brand))} after={rate(brandRate(a, brand))} />
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

/**
 * After a single-model re-run: the comparison awaiting a decision, or, once
 * written into the report, a way to undo it.
 */
export default function ModelRerunReview({ jobId, canExecute, onPenetration, onClear, onStatus }: Props) {
  const [job, setJob] = useState<PenetrationJobRecord | null>(null)
  const [pending, setPending] = useState<"apply" | "discard" | "undo" | "stop" | null>(null)
  const [error, setError] = useState("")

  // Follows the re-run while it samples, then shows what came of it.
  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined
    const load = async () => {
      try {
        const response = await apiFetch(`/api/penetration/jobs/${jobId}`, { cache: "no-store", signal: controller.signal })
        const data = await readApiJson<PenetrationJobRecord & { error?: string }>(response, "重测任务查询")
        if (controller.signal.aborted) return
        if (response.status === 404) {
          onClear(jobId)
          return
        }
        if (!response.ok) throw new Error(data.error || "重测任务查询失败")
        setJob(data)
        setError("")
        const running = isRunning(data)
        if (data.modelRerun) onStatus?.(jobId, data.modelRerun.models || [data.modelRerun.model], running, data.modelRerun.question)
        const decision = data.modelRerun?.decision
        if (decision === "discarded" || decision === "undone") {
          onClear(jobId)
          return
        }
        // Also catches a fast completion before the first poll. The parent
        // accepts only newer versions, since parallel polls may arrive late.
        if (!running && decision === "applied" && data.result) onPenetration(data.result)
        if (running) timer = window.setTimeout(load, POLL_MS)
      } catch (caught) {
        if (controller.signal.aborted || (caught instanceof DOMException && caught.name === "AbortError")) return
        setError(caught instanceof Error ? caught.message : "重测任务查询失败")
        timer = window.setTimeout(load, POLL_MS * 2)
      }
    }
    void load()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [jobId, onClear, onPenetration, onStatus])

  const stop = useCallback(async () => {
    if (!window.confirm("确认停止这次重新检测吗？原结果保持不变。")) return
    setPending("stop")
    try {
      await apiFetch(`/api/penetration/jobs/${jobId}`, { method: "PATCH", cache: "no-store" })
    } finally {
      setPending(null)
    }
  }, [jobId])

  const appliedVersion = job?.result?.generatedAt
  const decide = useCallback(async (action: "apply" | "discard" | "undo") => {
    if (action === "undo" && !window.confirm("确认撤销这次重测，恢复成覆盖前的检测结果吗？")) return
    setPending(action)
    setError("")
    try {
      const response = await apiFetch(`/api/penetration/jobs/${jobId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action }),
      })
      const data = await readApiJson<DecisionResponse>(response, "重测结果处理")
      if (!response.ok) throw new Error(data.error || "操作失败，请稍后重试")
      if (data.job) setJob(data.job)
      if (data.penetration) onPenetration(data.penetration, action === "undo" ? appliedVersion : undefined)
      if (action !== "apply") onClear(jobId)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "操作失败，请稍后重试")
    } finally {
      setPending(null)
    }
  }, [jobId, appliedVersion, onClear, onPenetration])

  const state = job?.modelRerun
  if (!state) return null
  const label = MODEL_LABELS[state.model]
  const identity = state.question
    ? <span className="inline-block max-w-[min(60vw,480px)] truncate align-bottom" title={state.question}>疑问句：{state.question}</span>
    : <ModelIdentity model={state.model} label={label} />

  if (isRunning(job)) {
    const percent = job.totalSlots > 0 ? Math.round((job.completedSlots / job.totalSlots) * 100) : 0
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#91CAFF] bg-[#F5FAFF] px-3 py-2 text-xs text-[#003EB3]">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {identity} 正在重新检测 {job.completedSlots}/{job.totalSlots}（{percent}%）
          <span className="font-normal text-slate-500">
            {state.mode === "compare" ? "· 完成后先对比，你确认后才替换" : "· 完成后直接替换原结果"}
          </span>
        </span>
        {canExecute && job.status !== "queued" ? (
          <button
            type="button"
            disabled={pending !== null}
            onClick={() => void stop()}
            className="inline-flex items-center gap-1 text-slate-500 hover:text-rose-600 disabled:opacity-50"
          >
            <Square className="h-3 w-3" />
            {pending === "stop" ? "正在停止…" : "停止"}
          </button>
        ) : null}
        {error ? <p className="w-full text-rose-600">{error}</p> : null}
      </div>
    )
  }

  if (state.decision === "pending") {
    return (
      <div className="rounded-lg border border-[#91CAFF] bg-[#F5FAFF] p-4">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-1.5 text-sm font-semibold text-[#003EB3]">
              <RotateCcw className="h-4 w-4" />
              {identity} 重新检测完成，请确认是否采用
            </div>
            <p className="mt-1 text-xs leading-5 text-slate-600">
              共重测 {state.questionCount} 个问题{state.question ? ` × ${state.models?.length || 1} 个模型` : ""} × {state.samplesPerQuestion} 次。下面是替换前后的对比，原结果在你采用前保持不变。
              {job.status === "blocked" || job.skipped.length > 0 ? " 个别回答未完成，采用后保留对应的原回答。" : ""}
            </p>
          </div>
          {canExecute ? (
            <div className="flex gap-2">
              <Button type="button" variant="outline" disabled={pending !== null} onClick={() => void decide("discard")} className="gap-1.5">
                <X className="h-4 w-4" />
                {pending === "discard" ? "正在放弃…" : "放弃新结果"}
              </Button>
              <Button type="button" disabled={pending !== null} onClick={() => void decide("apply")} className="gap-1.5">
                <Check className="h-4 w-4" />
                {pending === "apply" ? "正在采用…" : "用新结果覆盖"}
              </Button>
            </div>
          ) : null}
        </div>
        <ComparisonTable before={state.before} after={state.after} />
        {error ? <p className="mt-2 text-xs text-rose-600">{error}</p> : null}
      </div>
    )
  }

  if (state.decision === "applied" && state.undoable) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2 text-xs text-emerald-800">
        <span>
          {identity} 已单独重新检测并替换原结果
          {state.question
            ? `：本题我方提及率 ${rate(state.before?.question?.ourRate)} → ${rate(state.after?.question?.ourRate)}`
            : state.after?.model ? `：该模型我方提及率 ${rate(state.before?.model?.ourRate)} → ${rate(state.after.model.ourRate)}` : ""}。
        </span>
        {canExecute ? (
          <button
            type="button"
            disabled={pending !== null}
            onClick={() => void decide("undo")}
            className="inline-flex items-center gap-1 font-medium text-emerald-900 underline-offset-2 hover:underline disabled:opacity-50"
          >
            <Undo2 className="h-3.5 w-3.5" />
            {pending === "undo" ? "正在撤销…" : "撤销，恢复原结果"}
          </button>
        ) : null}
        {error ? <p className="w-full text-rose-600">{error}</p> : null}
      </div>
    )
  }
  return null
}
