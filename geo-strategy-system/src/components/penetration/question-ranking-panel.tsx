"use client"

import { Fragment, useMemo, useState } from "react"
import { ArrowDown, ArrowUp, ChevronDown, MessageSquare, RotateCcw } from "lucide-react"
import { ModelIdentity } from "@/components/model-identity"
import styles from "./question-ranking-panel.module.css"
import { MODEL_LABELS } from "@/lib/model-labels"
import { questionIdentityKey } from "@/lib/penetration/sample-design"
import type { AnalysisSubjectType, PenetrationQuestionBrand, PenetrationQuestionStat } from "@/types"
import RecommendationMetric, { type RecommendationReportContext } from "./recommendation-details"

interface Props {
  id?: string
  stats: PenetrationQuestionStat[]
  subjectType: AnalysisSubjectType
  /** Shows this question's raw answers; omitted where there are none to show. */
  onViewAnswers?: (question: string) => void
  /** Leaves a name out of every ranking as not a competitor; omitted on read-only views. */
  onExcludeSubject?: (name: string) => void
  onRerun?: (question: string) => void
  rerunDisabled?: boolean
  rerunningQuestions?: ReadonlySet<string>
  recommendation?: RecommendationReportContext
}

type SortKey = "asked" | "rate" | "rank"

const TOP_BRANDS = 5

function rate(value: number): string {
  return `${Math.round(value * 100)}%`
}

function rankLabel(rank: number | null, brands: PenetrationQuestionBrand[]): string {
  if (rank === null) return "未上榜"
  const tied = brands.filter(brand => brand.rank === rank).length > 1
  return `第 ${rank} 名${tied ? "（并列）" : ""}`
}

/** 0 models: not covered; 1: partly; 2 or more: covered. */
function coverage(stat: PenetrationQuestionStat): { label: string; className: string } {
  const models = stat.perModel.filter(item => item.mentions > 0).length
  if (stat.answers === 0) return { label: "无有效回答", className: "bg-slate-100 text-slate-700 ring-slate-200" }
  if (models === 0) return { label: "零提及", className: "bg-rose-50 text-rose-700 ring-rose-200" }
  if (models === 1) return { label: "部分覆盖", className: "bg-amber-50 text-amber-700 ring-amber-200" }
  return { label: "已覆盖", className: "bg-emerald-50 text-emerald-700 ring-emerald-200" }
}

function SortHeader({ label, sort, className = "", sortKey, ascending, onSort }: {
  label: string
  sort: SortKey
  className?: string
  sortKey: SortKey
  ascending: boolean
  onSort: (key: SortKey) => void
}) {
  const active = sortKey === sort
  return (
    <th className={`py-2 font-medium ${className}`}>
      <button type="button" onClick={() => onSort(sort)} className={`inline-flex items-center gap-0.5 ${active ? "text-slate-800" : "hover:text-slate-700"}`}>
        {label}
        {active ? (ascending ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />) : null}
      </button>
    </th>
  )
}

function BrandChip({ brand }: { brand: PenetrationQuestionBrand }) {
  return (
    <span
      className={`inline-flex max-w-[180px] items-center gap-1 rounded px-1.5 py-0.5 text-xs ring-1 ${
        brand.isTarget ? "bg-[#1677FF]/10 font-semibold text-[#0958d9] ring-[#91CAFF]" : "bg-white text-slate-600 ring-slate-200"
      }`}
      title={`${brand.brand} · ${rate(brand.penetrationRate)}`}
    >
      <span className="shrink-0 tabular-nums text-slate-600">{brand.rank}</span>
      <span className="truncate">{brand.brand}</span>
      <span className="shrink-0 tabular-nums">{rate(brand.penetrationRate)}</span>
    </span>
  )
}

function QuestionDetail({
  stat,
  subjectType,
  onViewAnswers,
  onExcludeSubject,
}: {
  stat: PenetrationQuestionStat
  subjectType: AnalysisSubjectType
  onViewAnswers?: (question: string) => void
  onExcludeSubject?: (name: string) => void
}) {
  if (stat.answers === 0) return <p className="p-3 text-sm text-slate-600">这道题暂无有效回答，暂不计算提及率与排名。</p>
  const ours = stat.brands.find(brand => brand.isTarget)
  const models = stat.perModel.map(item => item.model)
  const subject = subjectType === "person" ? "人物" : "品牌"
  return (
    <div className="space-y-3 bg-slate-50/70 px-3 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
          <span>我方提及率 <b className="text-slate-900">{rate(stat.ourRate)}</b>（{stat.ourMentions}/{stat.answers} 条回答）</span>
          <span>我方排名 <b className="text-slate-900">{rankLabel(stat.ourRanking, stat.brands)}</b> / {stat.brandCount} 个{subject}</span>
        </div>
        {onViewAnswers ? (
          <button
            type="button"
            onClick={() => onViewAnswers(stat.question)}
            className="inline-flex items-center gap-1 min-h-11 text-sm font-medium text-[#0958d9] hover:underline"
          >
            <MessageSquare className="h-3.5 w-3.5" />
            查看这一题的原始回答
          </button>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {stat.perModel.map(item => (
          <span
            key={item.model}
            className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs ring-1 ${
              item.mentions > 0 ? "bg-emerald-50 text-emerald-800 ring-emerald-200" : "bg-white text-slate-600 ring-slate-200"
            }`}
          >
            <ModelIdentity model={item.model} />
            {item.mentions}/{item.total}
          </span>
        ))}
      </div>
      <div className="min-w-0 overflow-x-auto rounded-md border border-slate-200 bg-white">
        <table className={`${styles.detailTable} w-full text-sm`}>
          <thead>
            <tr className="bg-slate-50 text-left text-slate-500">
              <th className="px-2 py-1.5 font-medium">排名</th>
              <th className="px-2 py-1.5 font-medium">{subject}</th>
              <th className="px-2 py-1.5 text-right font-medium">本题提及率</th>
              <th className="px-2 py-1.5 text-right font-medium">提及次数</th>
              <th className="px-2 py-1.5 font-medium">各模型提及</th>
              {onExcludeSubject ? <th className="px-2 py-1.5" /> : null}
            </tr>
          </thead>
          <tbody>
            {stat.brands.map(brand => (
              <tr
                key={`${brand.rank}-${brand.brand}`}
                className={`border-t border-slate-100 ${brand.isTarget ? "bg-[#1677FF]/5 font-semibold text-[#0958d9]" : "text-slate-700"}`}
              >
                <td data-label="排名" className="px-2 py-1.5 tabular-nums">{brand.rank}</td>
                <td className="px-2 py-1.5">{brand.brand}{brand.isTarget ? "（我方）" : ""}</td>
                <td data-label="本题提及率" className="px-2 py-1.5 text-right tabular-nums">{rate(brand.penetrationRate)}</td>
                <td data-label="提及次数" className="px-2 py-1.5 text-right tabular-nums">{brand.count}</td>
                <td data-label="各模型提及" className="px-2 py-1.5 text-xs text-slate-500">
                  <div className="flex flex-wrap gap-2">
                    {brand.perModel && models.some(model => brand.perModel?.[model]) ? models.filter(model => brand.perModel?.[model]).map(model =>
                      <span key={model} className="inline-flex items-center gap-1"><ModelIdentity model={model} /> × {brand.perModel?.[model]}</span>
                    ) : "—"}
                  </div>
                </td>
                {onExcludeSubject ? (
                  <td className="whitespace-nowrap px-2 py-1.5 text-right">
                    {brand.isTarget ? null : (
                      <button
                        type="button"
                        onClick={() => onExcludeSubject(brand.brand)}
                        title="政府平台、行业机构等不是竞品的名称，从所有排行中去掉"
                        className="text-xs font-normal text-slate-600 hover:text-rose-600"
                      >
                        不算竞品
                      </button>
                    )}
                  </td>
                ) : null}
              </tr>
            ))}
            {!ours ? (
              <tr className="border-t border-slate-100 bg-rose-50/60 font-semibold text-rose-700">
                <td className="px-2 py-1.5">—</td>
                <td className="px-2 py-1.5">我方</td>
                <td className="px-2 py-1.5 text-right tabular-nums">0%</td>
                <td className="px-2 py-1.5 text-right tabular-nums">0</td>
                <td className="px-2 py-1.5 text-xs">这一题没有模型提到我方</td>
                {onExcludeSubject ? <td /> : null}
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <p className="text-xs leading-4 text-slate-600">
        本题共 {stat.answers} 条回答，一条回答约占 {rate(1 / Math.max(1, stat.answers))}，相差一两条时不必过度解读。提及次数相同的{subject}并列同一名次。
      </p>
    </div>
  )
}

/**
 * Each question on its own: our rate and rank, the five leaders, and on
 * click the full ranking for that question. The overall rate pools every
 * question, so a strong one can hide those where we never come up.
 */
export default function QuestionRankingPanel({ id, stats, subjectType, onViewAnswers, onExcludeSubject, onRerun, rerunDisabled, rerunningQuestions, recommendation }: Props) {
  const [sortKey, setSortKey] = useState<SortKey>("rate")
  const [ascending, setAscending] = useState(true)
  const [openQuestion, setOpenQuestion] = useState<string | null>(null)

  const rows = useMemo(() => {
    const indexed = stats.map((stat, index) => ({ stat, index }))
    const value = ({ stat, index }: { stat: PenetrationQuestionStat; index: number }) => (
      sortKey === "asked" ? index
        : sortKey === "rate" ? stat.ourRate
          : stat.ourRanking ?? Number.POSITIVE_INFINITY
    )
    return indexed
      .sort((a, b) => (value(a) - value(b)) * (ascending ? 1 : -1) || a.index - b.index)
      .map(item => item.stat)
  }, [stats, sortKey, ascending])

  if (stats.length === 0) return null
  const unanswered = stats.filter(stat => stat.answers === 0).length
  const covered = stats.filter(stat => stat.ourMentions > 0).length
  const steady = stats.filter(stat => stat.perModel.filter(item => item.mentions > 0).length >= 3).length

  // A new column sorts ascending: the lowest rate, the best rank, the first asked.
  function sortBy(key: SortKey) {
    if (key === sortKey) setAscending(value => !value)
    else {
      setSortKey(key)
      setAscending(true)
    }
  }
  const header = { sortKey, ascending, onSort: sortBy }

  return (
    <section id={id} tabIndex={-1} aria-label="单题提及率与排名" className={`geo-data-panel min-w-0 scroll-mt-4 rounded-lg p-4 ${styles.panel}`}>
      <h3 className="text-lg font-semibold text-slate-900">单题提及率与排名</h3>
      <p className="mt-1 text-sm leading-6 text-slate-600">
        有效回答覆盖 {stats.length - unanswered} 个问题，{covered} 个提到我方，<b className="text-slate-900">{stats.length - unanswered - covered} 个零提及</b>。
        {unanswered > 0 && <span>另有 {unanswered} 个问题暂无有效回答。</span>}
        {steady > 0 && <span>{steady} 个问题在至少 3 个模型中被提及。</span>}
      </p>
      <div className={styles.mobileSort}>
        <label>排序 <select value={sortKey} onChange={event => { setSortKey(event.target.value as SortKey); setAscending(true) }}>
          <option value="asked">提问顺序</option><option value="rate">我方提及率</option><option value="rank">我方排名</option>
        </select></label>
        <button type="button" onClick={() => setAscending(value => !value)}>{ascending ? <ArrowUp /> : <ArrowDown />}{ascending ? "升序" : "降序"}</button>
      </div>
      <div className="mt-3 min-w-0">
        <table className={`${styles.table} w-full text-sm`}>
          <thead>
            <tr className="text-left text-slate-500">
              <SortHeader {...header} label="问题" sort="asked" className="pr-3" />
              <SortHeader {...header} label="我方提及率" sort="rate" className="px-2 text-right" />
              <SortHeader {...header} label="我方排名" sort="rank" className="px-2" />
              <th className="px-2 py-2 font-medium">提到我方的模型</th>
              <th className="px-2 py-2 font-medium">本题前 {TOP_BRANDS} 名</th>
              <th className="py-2 pl-2 font-medium">状态</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(stat => {
              const open = openQuestion === stat.question
              const status = coverage(stat)
              const hitModels = stat.perModel.filter(item => item.mentions > 0)
              const rerunning = rerunningQuestions?.has(questionIdentityKey(stat.question)) === true
              return (
                <Fragment key={stat.question}>
                  <tr
                    className={`cursor-pointer border-t border-slate-100 align-top transition hover:bg-slate-50 ${open ? "bg-slate-50" : ""}`}
                    onClick={() => setOpenQuestion(open ? null : stat.question)}
                  >
                    <td className="py-2 pr-3 text-slate-800">
                      <button type="button" aria-expanded={open} className="inline-flex items-start gap-1 text-left focus-visible:outline-2 focus-visible:outline-[#1677FF]">
                        <ChevronDown className={`mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-600 transition-transform ${open ? "rotate-180" : ""}`} />
                        <span className="max-w-[260px]">{stat.question}</span>
                      </button>
                      {onRerun ? (
                        <button
                          type="button"
                          aria-label={`重新检测：${stat.question}`}
                          disabled={rerunDisabled || rerunning}
                          aria-busy={rerunning}
                          onClick={event => { event.stopPropagation(); onRerun(stat.question) }}
                          className="no-print ml-2 inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-1 text-xs text-[#0958d9] transition hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-[#1677FF] disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <RotateCcw className={`h-3 w-3 ${rerunning ? "animate-spin" : ""}`} aria-hidden="true" />
                          {rerunning ? "正在重检" : "重新检测"}
                        </button>
                      ) : null}
                    </td>
                    <td data-label="提及率" className={`px-2 py-2 text-right text-base font-semibold tabular-nums ${stat.answers && !stat.ourMentions ? "text-rose-700" : "text-slate-900"}`}>
                      {stat.answers ? rate(stat.ourRate) : "—"}
                      <div className="text-xs font-normal text-slate-600">{stat.answers ? `${stat.ourMentions}/${stat.answers} 条有效回答` : "无有效回答"}</div>
                      {recommendation ? <div onClick={event => event.stopPropagation()}><RecommendationMetric {...recommendation} question={stat.question} /></div> : null}
                    </td>
                    <td data-label="我方排名" className="px-2 py-2 text-slate-700">
                      {stat.answers ? rankLabel(stat.ourRanking, stat.brands) : "—"}
                      <div className="text-xs text-slate-600">共 {stat.brandCount} 个</div>
                    </td>
                    <td data-label="提及模型" className="px-2 py-2">
                      {hitModels.length ? (
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1" title={hitModels.map(item => `${MODEL_LABELS[item.model]} ${item.mentions}/${item.total}`).join("、")}>
                          {hitModels.map(item => <ModelIdentity key={item.model} model={item.model} className="text-xs" />)}
                          <span className="text-xs text-slate-500">{hitModels.length}/{stat.perModel.length}</span>
                        </span>
                      ) : (
                        <span className="text-xs text-slate-600">{stat.answers ? `0/${stat.perModel.length} 个模型提及` : "—"}</span>
                      )}
                    </td>
                    <td className={`px-2 py-2 ${styles.leaders}`}>
                      <div className="flex max-w-[360px] flex-wrap gap-1">
                        {stat.brands.slice(0, TOP_BRANDS).map(brand => <BrandChip key={`${brand.rank}-${brand.brand}`} brand={brand} />)}
                      </div>
                    </td>
                    <td className="py-2 pl-2">
                      <span className={`inline-flex whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium ring-1 ${status.className}`}>
                        {status.label}
                      </span>
                    </td>
                  </tr>
                  {open ? (
                    <tr className={styles.detail}>
                      <td colSpan={6} className="pb-2">
                        <QuestionDetail stat={stat} subjectType={subjectType} onViewAnswers={onViewAnswers} onExcludeSubject={onExcludeSubject} />
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}
