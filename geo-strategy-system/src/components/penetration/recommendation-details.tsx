"use client"

import { useEffect, useId, useRef, useState } from "react"
import { ChevronRight, Loader2, X } from "lucide-react"
import { ModelIdentity } from "@/components/model-identity"
import { apiFetch, readApiJson } from "@/lib/api-fetch"
import { MODEL_LABELS } from "@/lib/model-labels"
import { rankRecommendedBrands, summarizeRecommendations } from "@/lib/penetration/recommendation-summary"
import { questionIdentityKey } from "@/lib/penetration/sample-design"
import type { ModelKey, PenetrationByModel, PenetrationItem, PenetrationRecommendationReport, PenetrationRecommendationSample } from "@/types"

export interface RecommendationReportContext {
  report: PenetrationRecommendationReport
  byModel: PenetrationByModel
  historyId?: string
  showRawAnswers?: boolean
}

type RecommendationSummary = Pick<PenetrationRecommendationReport, "total" | "pending" | "rate">

export function recommendationRateLabel(summary?: RecommendationSummary): string {
  if (!summary) return "未记录"
  if (summary.pending > 0) return "待核"
  return summary.rate === null ? "—" : `${Math.round(summary.rate * 1000) / 10}%`
}

export function RecommendationLeaderboard({ samples, expandable = false }: {
  samples: PenetrationRecommendationSample[]
  expandable?: boolean
}) {
  const [showAll, setShowAll] = useState(false)
  const summary = summarizeRecommendations(samples)
  const brands = rankRecommendedBrands(samples)
  const leaders = brands.filter(brand => brand.rank <= 10)
  const extra = brands.length - leaders.length
  const expanded = expandable && showAll && extra > 0
  const shown = expanded ? brands : leaders
  const heading = expanded ? "全部品牌推荐率排名" : "品牌推荐率前十"

  return <section aria-label={expandable ? "推荐品牌榜" : heading} className="min-w-0 overflow-hidden rounded-lg border border-slate-200 bg-white">
    <header className="border-b border-slate-200 px-3 py-2.5 sm:px-4">
      <h3 className="text-base font-semibold text-slate-900">{heading}</h3>
      <p className="mt-1 text-xs text-slate-600">
        共 {summary.total} 条有效回答，每条取正文最先提到的三个不同品牌。按入围次数排名，次数相同并列。
        {summary.pending > 0 ? `还有 ${summary.pending} 条待判定，当前为暂定排名。` : null}
      </p>
    </header>
    {shown.length > 0 ? <table className="w-full text-left text-xs sm:text-sm">
      <thead className="bg-slate-50 text-slate-600"><tr>
        <th scope="col" className="whitespace-nowrap px-3 py-2">排名</th>
        <th scope="col" className="px-2 py-2">品牌</th>
        <th scope="col" className="whitespace-nowrap px-2 py-2 text-right">进入前三</th>
        <th scope="col" className="whitespace-nowrap px-3 py-2 text-right">推荐率</th>
      </tr></thead>
      <tbody>{shown.map((brand, index) => {
        const tied = brands[index - 1]?.rank === brand.rank || brands[index + 1]?.rank === brand.rank
        return <tr key={brand.brand} className={`border-t border-slate-100 ${brand.isTarget ? "bg-blue-50/60 text-[#0958d9]" : ""}`}>
          <td className="whitespace-nowrap px-3 py-2 tabular-nums">{brand.rank}{tied && <span className="ml-1 text-xs">并列</span>}</td>
          <th scope="row" className="break-words px-2 py-2 font-medium">{brand.brand}{brand.isTarget ? "（我方）" : ""}</th>
          <td className="px-2 py-2 text-right tabular-nums">{brand.count}/{summary.total}</td>
          <td className="px-3 py-2 text-right tabular-nums">{recommendationRateLabel({ ...summary, rate: brand.rate })}</td>
        </tr>
      })}</tbody>
    </table> : <p className="px-3 py-4 text-sm text-slate-500">
      {summary.total ? "当前范围还没有已确认进入前三的品牌。" : "当前范围暂无有效回答。"}
    </p>}
    {expandable && extra > 0 ? <button type="button" aria-expanded={expanded} onClick={() => setShowAll(!expanded)} className="min-h-10 w-full border-t border-slate-100 px-3 text-xs text-slate-600 hover:bg-slate-50">
      {expanded ? "收起其余品牌" : `展开其余 ${extra} 个品牌`}
    </button> : null}
  </section>
}

/** A secondary reading next to the mention rate, with the same evidence view everywhere. */
export default function RecommendationMetric({ report, byModel, historyId, showRawAnswers = true, model, question, showCounts = false, className = "" }: RecommendationReportContext & {
  model?: ModelKey
  question?: string
  showCounts?: boolean
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const summary = model || question
    ? summarizeRecommendations(report.samples.filter(sample => (!model || sample.model === model) && (!question || questionIdentityKey(sample.question) === questionIdentityKey(question))))
    : report
  return <>
    <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)} className={`inline-flex min-h-9 max-w-full flex-wrap items-center gap-x-1 gap-y-0.5 text-left text-xs font-normal text-slate-600 hover:text-[#0958d9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1677FF] ${className}`}>
      <span>推荐率</span><b className="font-semibold tabular-nums">{recommendationRateLabel(summary)}</b>
      {showCounts ? <span className="tabular-nums text-slate-500" title="我方进入前三的回答数 / 全部有效回答数">（{summary.pending > 0 ? "已确认 " : ""}{summary.hits}/{summary.total}）</span> : null}
      <span className="text-slate-500">· 查看明细</span><ChevronRight className="h-3 w-3" aria-hidden="true" />
    </button>
    {open ? <RecommendationDialog report={report} byModel={byModel} historyId={historyId} showRawAnswers={showRawAnswers} initialModel={model} initialQuestion={question} onClose={() => setOpen(false)} /> : null}
  </>
}

function sampleStatus(sample: PenetrationRecommendationSample): string {
  if (sample.status === "pending") return "待判定"
  if (sample.status === "failed") return "判定待重试"
  if (sample.status === "uncertain") return "品牌顺序待核"
  if (isTopThree(sample.targetRank)) return `我方进入前三 · 第 ${sample.targetRank} 位`
  if (sample.targetRank !== null && sample.targetRank > 3) return `我方第 ${sample.targetRank} 位 · 未进前三`
  return sample.top3.length ? "我方未进入前三" : "正文未出现品牌"
}

function isTopThree(rank: number | null): boolean {
  return rank !== null && rank >= 1 && rank <= 3
}

function RecommendationDialog({ report, byModel, historyId, showRawAnswers = true, initialModel, initialQuestion, onClose }: RecommendationReportContext & {
  initialModel?: ModelKey
  initialQuestion?: string
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [model, setModel] = useState<ModelKey | "all">(initialModel || "all")
  const [question, setQuestion] = useState(initialQuestion ? questionIdentityKey(initialQuestion) : "")
  const [answerFilter, setAnswerFilter] = useState<"all" | "hit" | "after3">("all")
  const [loadedAnswers, setLoadedAnswers] = useState<PenetrationByModel>({})
  const [loading, setLoading] = useState<Partial<Record<ModelKey, boolean>>>({})
  const [errors, setErrors] = useState<Partial<Record<ModelKey, string>>>({})
  const inFlight = useRef(new Set<ModelKey>())
  const models = Array.from(new Set(report.samples.map(sample => sample.model)))
  const questions = new Map<string, string>()
  for (const sample of report.samples) {
    const key = questionIdentityKey(sample.question)
    if (!questions.has(key)) questions.set(key, sample.question.trim())
  }
  const samples = report.samples.filter(sample => (model === "all" || sample.model === model) && (!question || questionIdentityKey(sample.question) === question))
  const summary = summarizeRecommendations(samples)
  // Answer shortcuts narrow evidence only; the selected platform/question keeps its denominator.
  const shownSamples = samples.filter(sample => answerFilter === "all" || (sample.status === "succeeded" && (answerFilter === "hit" ? isTopThree(sample.targetRank) : sample.targetRank !== null && sample.targetRank > 3)))

  useEffect(() => {
    const dialog = dialogRef.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])

  async function loadAnswers(selectedModel: ModelKey) {
    if (!showRawAnswers || !historyId || byModel[selectedModel] || loadedAnswers[selectedModel] || inFlight.current.has(selectedModel)) return
    inFlight.current.add(selectedModel)
    setLoading(current => ({ ...current, [selectedModel]: true }))
    setErrors(current => ({ ...current, [selectedModel]: undefined }))
    try {
      const params = new URLSearchParams({ view: "answers", model: selectedModel })
      const response = await apiFetch(`/api/penetration/history/${historyId}?${params}`, { cache: "no-store" })
      const data = await readApiJson<{ items?: PenetrationItem[]; error?: string }>(response, "原始联网回答")
      if (!response.ok || !Array.isArray(data.items)) throw new Error(data.error || "读取原始回答失败")
      setLoadedAnswers(current => ({ ...current, [selectedModel]: data.items }))
    } catch (error) {
      setErrors(current => ({ ...current, [selectedModel]: error instanceof Error ? error.message : "读取原始回答失败" }))
    } finally {
      inFlight.current.delete(selectedModel)
      setLoading(current => ({ ...current, [selectedModel]: false }))
    }
  }

  return <dialog ref={dialogRef} aria-labelledby={titleId} onClose={event => { if (!event.currentTarget.open) onClose() }} className="m-auto max-h-[90dvh] w-[calc(100%_-_1.5rem)] max-w-5xl overflow-y-auto overscroll-contain rounded-xl border border-slate-200 bg-white p-0 text-slate-800 shadow-2xl backdrop:bg-slate-950/40">
    <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3 sm:px-5">
      <h3 id={titleId} className="text-base font-semibold">推荐率明细</h3>
      <button type="button" onClick={onClose} aria-label="关闭推荐率明细" className="inline-flex h-10 w-10 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100"><X className="h-5 w-5" /></button>
    </div>
    <div className="space-y-4 p-4 sm:p-5">
      <p className="text-xs leading-5 text-slate-600">按回答正文里不同品牌首次出现的顺序取前三。推荐率 = 我方进入前三的回答数 / 全部有效回答数；正文没有品牌的回答也计入分母，有待核回答时先显示已确认次数。</p>
      <div className="grid gap-3 sm:grid-cols-[minmax(140px,1fr)_minmax(0,3fr)]">
        <label className="min-w-0 text-xs font-medium text-slate-600">平台
          <select aria-label="平台" value={model} onChange={event => setModel(event.target.value as ModelKey | "all")} className="mt-1 block min-h-10 w-full rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-800">
            <option value="all">全部平台</option>{models.map(item => <option key={item} value={item}>{MODEL_LABELS[item]}</option>)}
          </select>
        </label>
        <label className="min-w-0 text-xs font-medium text-slate-600">问题
          <select aria-label="问题" value={question} onChange={event => setQuestion(event.target.value)} className="mt-1 block min-h-10 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-800">
            <option value="">全部问题</option>{Array.from(questions, ([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
      </div>
      <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2 rounded-lg bg-slate-50 px-3 py-3 text-sm" aria-live="polite">
        <span>推荐率 <strong className="ml-1 tabular-nums">{recommendationRateLabel(summary)}</strong></span>
        <span className="text-slate-600">已确认我方进入前三 <b className="tabular-nums">{summary.hits}/{summary.total}</b> 条</span>
        {summary.pending > 0 ? <span className="text-amber-700">{summary.pending} 条待核</span> : <span className="text-slate-500">{summary.total} 条已核</span>}
      </div>
      <RecommendationLeaderboard key={JSON.stringify([model, question])} samples={samples} expandable />
      <section aria-label="逐条推荐依据" className="space-y-2">
        <h4 className="text-sm font-semibold">逐条推荐依据 <span className="font-normal text-slate-500">· {shownSamples.length} 条回答</span></h4>
        <div className="flex flex-wrap gap-1.5 text-xs">
          {([{ value: "all", label: "全部回答" }, { value: "hit", label: "我方进入前三" }, { value: "after3", label: "我方第 4 位及以后" }] as const).map(filter => <button key={filter.value} type="button" aria-pressed={answerFilter === filter.value} onClick={() => setAnswerFilter(filter.value)} className={`min-h-9 rounded-md border px-2.5 ${answerFilter === filter.value ? "border-blue-200 bg-blue-50 text-[#0958d9]" : "border-slate-200 text-slate-600 hover:bg-slate-50"}`}>{filter.label}</button>)}
        </div>
        {answerFilter !== "all" ? <p className="text-xs text-slate-500">仅筛选下方回答，上方推荐率与榜单仍按当前平台、问题的全部有效回答计算。</p> : null}
        {!shownSamples.length ? <p className="rounded-lg border border-dashed border-slate-200 px-3 py-4 text-sm text-slate-500">当前筛选没有对应回答</p> : null}
        {shownSamples.map(sample => {
          const item = byModel[sample.model]?.[sample.itemIndex] || loadedAnswers[sample.model]?.[sample.itemIndex]
          return <details key={`${sample.model}-${sample.itemIndex}`} className="rounded-lg border border-slate-200" onToggle={event => { if (event.currentTarget.open) void loadAnswers(sample.model) }}>
            <summary className="cursor-pointer px-3 py-3 text-sm">
              <span className="ml-1 inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 align-middle"><ModelIdentity model={sample.model} /><span className="text-xs text-slate-500">回答 {sample.itemIndex + 1}</span><span className={`text-xs ${sample.status !== "succeeded" ? "text-amber-700" : isTopThree(sample.targetRank) ? "text-[#0958d9]" : "text-slate-500"}`}>{sampleStatus(sample)}</span></span>
              <span className="mt-1 block break-words pl-5 leading-6">{sample.question}</span>
            </summary>
            <div className="space-y-3 border-t border-slate-100 px-3 py-3">
              {sample.status === "succeeded" && sample.top3.length ? <ol className="space-y-2">{sample.top3.map((candidate, index) => <li key={`${candidate.brand}-${index}`} className={`rounded-md px-3 py-2 ${candidate.isTarget ? "bg-blue-50" : "bg-slate-50"}`}>
                <p className="text-sm font-medium">{index + 1}. {candidate.brand}{candidate.isTarget ? "（我方）" : ""}</p>
                {showRawAnswers && candidate.evidence ? <blockquote className="mt-1 whitespace-pre-wrap break-words border-l-2 border-slate-300 pl-2 text-xs leading-6 text-slate-600">{candidate.evidence}</blockquote> : null}
              </li>)}</ol> : <p className="text-xs leading-5 text-slate-500">{sample.status === "succeeded" ? "本条回答正文未出现品牌。" : "本条品牌顺序尚待核实，暂不计入已确认入围次数。"}</p>}
              {showRawAnswers ? <div className="rounded-md border border-slate-200 p-3">
                <h5 className="mb-2 text-xs font-semibold text-slate-600">原始回答</h5>
                {item?.answer ? <p className="whitespace-pre-wrap break-words text-sm leading-7 text-slate-700">{item.answer}</p> : loading[sample.model] ? <p className="flex items-center gap-1 text-xs text-slate-500"><Loader2 className="h-3.5 w-3.5 animate-spin" />正在读取原始回答</p> : errors[sample.model] ? <div className="text-xs text-rose-700">{errors[sample.model]}<button type="button" onClick={() => void loadAnswers(sample.model)} className="ml-2 underline">重试</button></div> : <p className="text-xs text-slate-500">本条原始回答未保存</p>}
              </div> : <p className="text-xs text-slate-500">当前报告仅开放数据概览，原句与原始回答未开放。</p>}
            </div>
          </details>
        })}
      </section>
    </div>
  </dialog>
}
