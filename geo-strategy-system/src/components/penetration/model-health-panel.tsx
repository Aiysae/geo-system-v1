"use client"

import { useMemo, useState } from "react"
import { AlertTriangle, CheckCircle2, RotateCcw } from "lucide-react"
import {
  buildPenetrationModelStats,
  detectPenetrationModelAnomalies,
} from "@/lib/penetration/model-diagnostics"
import { ModelIdentity } from "@/components/model-identity"
import ModelRerunDialog from "./model-rerun-dialog"
import type {
  AnalysisSubjectType,
  ModelKey,
  PenetrationModelRerunMode,
  PenetrationResult,
} from "@/types"

export interface ModelRerunRequest {
  model: ModelKey
  questions: string[]
  samplesPerQuestion: number
  mode: PenetrationModelRerunMode
}

interface Props {
  result: PenetrationResult
  subjectType: AnalysisSubjectType
  canRerun: boolean
  /** A whole detection run is going; no re-run starts meanwhile. */
  busy: boolean
  /** Models with a re-run going; the others can start theirs. */
  rerunningModels?: ReadonlySet<ModelKey>
  defaultSamples: number
  onRerun: (request: ModelRerunRequest) => void
}

function rate(value: number): string {
  return `${Math.round(value * 1000) / 10}%`
}

function shortDate(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" })
}

/**
 * One row per model: our rate, how much it answered, and whether its data
 * looks off. A model that looks off can be re-run on its own.
 */
export default function ModelHealthPanel({
  result,
  subjectType,
  canRerun,
  busy,
  rerunningModels,
  defaultSamples,
  onRerun,
}: Props) {
  const [rerunModel, setRerunModel] = useState<ModelKey | null>(null)
  const stats = useMemo(() => buildPenetrationModelStats(result), [result])
  const anomalies = useMemo(
    () => detectPenetrationModelAnomalies(stats, { subjectType }),
    [stats, subjectType],
  )
  const questions = useMemo(() => Array.from(new Set(
    Object.values(result.byModel).flatMap(items => (items || []).map(item => item.question.trim()).filter(Boolean)),
  )), [result.byModel])
  const lastRerun = useMemo(() => {
    const latest = new Map<ModelKey, string>()
    for (const record of result.modelReruns || []) {
      if (!record.question) latest.set(record.model, record.rerunAt)
    }
    return latest
  }, [result.modelReruns])
  if (stats.length === 0) return null
  const flagged = new Set(anomalies.map(item => item.model))

  return (
    <div className="geo-data-panel min-w-0 rounded-lg p-4">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <div className="text-lg font-semibold text-slate-900">模型数据体检</div>
        <div className={`text-xs ${flagged.size ? "text-amber-700" : "text-emerald-700"}`}>
          {flagged.size ? `${flagged.size} 个模型的数据需要留意` : "各模型数据未发现明显异常"}
        </div>
      </div>
      <p className="mb-3 text-xs leading-5 text-slate-500">
        数据看起来不正常的模型，可以单独重新检测，几个模型可以同时重测；重测完先对比，确认后再替换原结果。
      </p>
      <div className="min-w-0 overflow-x-auto">
        <table className="admin-responsive-table w-full min-w-[620px] text-sm">
          <thead>
            <tr className="text-left text-slate-500">
              <th className="py-2 pr-3 font-medium">模型</th>
              <th className="px-2 py-2 text-right font-medium">我方提及率</th>
              <th className="px-2 py-2 text-right font-medium">回答</th>
              <th className="px-2 py-2 text-right font-medium">平均来源</th>
              <th className="px-2 py-2 font-medium">数据状态</th>
              <th className="py-2 pl-2 text-right font-medium">操作</th>
            </tr>
          </thead>
          <tbody>
            {stats.map(item => {
              const issues = anomalies.filter(anomaly => anomaly.model === item.model)
              const rerunAt = lastRerun.get(item.model)
              const rerunning = rerunningModels?.has(item.model) === true
              return (
                <tr key={item.model} className="border-t border-slate-100 align-top">
                  <td data-label="模型" className="py-2 pr-3">
                    <ModelIdentity model={item.model} className="font-medium text-slate-700" />
                    {rerunAt ? (
                      <div className="mt-0.5 text-xs text-slate-600">{shortDate(rerunAt)} 已单独重测</div>
                    ) : null}
                  </td>
                  <td data-label="我方提及率" className="px-2 py-2 text-right tabular-nums text-slate-800">
                    {item.answers ? rate(item.ourRate) : "—"}
                    <div className="text-xs text-slate-600">{item.answers ? `${item.ourMentions}/${item.answers}` : "无有效回答"}</div>
                  </td>
                  <td data-label="有效回答" className="px-2 py-2 text-right tabular-nums text-slate-600">{item.answers}</td>
                  <td data-label="平均来源" className="px-2 py-2 text-right tabular-nums text-slate-600">{item.avgSources.toFixed(1)}</td>
                  <td data-label="数据状态" className="px-2 py-2">
                    {issues.length ? (
                      <div className="flex flex-wrap gap-1">
                        {issues.map(issue => (
                          <span
                            key={issue.code}
                            title={issue.detail}
                            className="inline-flex items-center gap-1 rounded bg-amber-50 px-1.5 py-0.5 text-xs text-amber-800 ring-1 ring-amber-200"
                          >
                            <AlertTriangle className="h-3 w-3" />
                            {issue.title}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs text-emerald-700">
                        <CheckCircle2 className="h-3 w-3" />
                        正常
                      </span>
                    )}
                    {issues.length ? (
                      <div className="mt-1 text-xs leading-4 text-slate-500">{issues[0].detail}</div>
                    ) : null}
                  </td>
                  <td data-label="操作" className="py-2 pl-2 text-right">
                    {canRerun ? (
                      <button
                        type="button"
                        disabled={busy || rerunning}
                        title={rerunning ? "这个模型正在重新检测" : undefined}
                        onClick={() => setRerunModel(item.model)}
                        className={`inline-flex min-h-11 items-center gap-1 rounded-md px-2 py-1 text-sm font-medium ring-1 transition disabled:cursor-not-allowed disabled:opacity-50 ${
                          issues.length
                            ? "bg-[#1677FF] text-white ring-[#1677FF] hover:bg-[#0958d9]"
                            : "bg-white text-slate-600 ring-slate-200 hover:bg-slate-50"
                        }`}
                      >
                        <RotateCcw className={`h-3 w-3 ${rerunning ? "animate-spin" : ""}`} />
                        {rerunning ? "重测中" : "重新检测"}
                      </button>
                    ) : null}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {rerunModel ? (
        <ModelRerunDialog
          model={rerunModel}
          questionCount={questions.length}
          defaultSamples={defaultSamples}
          onClose={() => setRerunModel(null)}
          onConfirm={({ samplesPerQuestion, mode }) => {
            setRerunModel(null)
            onRerun({ model: rerunModel, questions, samplesPerQuestion, mode })
          }}
        />
      ) : null}
    </div>
  )
}
