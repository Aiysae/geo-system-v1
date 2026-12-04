"use client"

import { useState } from "react"
import { BrandContentCost } from "@/components/credits/brand-content-cost"
import { useResumableBackgroundJob } from "@/hooks/use-resumable-background-job"
import { createBackgroundRequestId } from "@/lib/background-job-client"
import type { BackgroundJobRef } from "@/types"
import type { KeywordTitleSet } from "@/types/geo-strategy"

type Props = {
  clientId: string
  jobRef?: BackgroundJobRef
  result?: KeywordTitleSet
  onChange: (ref?: BackgroundJobRef, result?: KeywordTitleSet) => void
}

export function StandaloneTitles({ clientId, jobRef, result, onChange }: Props) {
  const [topic, setTopic] = useState(result?.topic || "")
  const [error, setError] = useState("")
  const job = useResumableBackgroundJob<KeywordTitleSet>({
    clientId, kind: "keywordTitles", jobRef, payload: { topic },
    onAccepted: accepted => onChange({ ...jobRef!, jobId: accepted.id }),
    onSucceeded: finished => onChange(undefined, finished.result),
    onFailed: message => { setError(message); onChange() },
  })
  return <details className="mb-4 rounded-lg border border-slate-200 bg-white p-4" open={jobRef ? true : undefined}>
    <summary className="cursor-pointer font-semibold text-slate-800">独立生成文章标题</summary>
    <form className="mt-3 space-y-3" onSubmit={event => {
      event.preventDefault()
      if (!topic.trim() || jobRef) return
      setError("")
      onChange({ requestId: createBackgroundRequestId("titles"), payload: { topic: topic.trim() } })
    }}>
      <label className="block text-sm text-slate-700">文章主题或用户问题
        <input className="mt-1 w-full rounded border p-2" required maxLength={160} value={topic}
          placeholder="例如：采购方应怎样核对随箱校准记录？" onChange={event => setTopic(event.target.value)} />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={Boolean(jobRef) || !topic.trim()} className="rounded bg-blue-700 px-3 py-2 text-sm text-white disabled:opacity-50">
          {jobRef ? "正在生成…" : "生成 5 个候选标题"}
        </button>
        <BrandContentCost clientId={clientId} featureKey="keywordStrategyGenerate" />
      </div>
      <p className="text-xs text-slate-500">每次按关键词策略单价结算，可结合当前品牌知识库单独生成标题。</p>
      {(error || job.connectionNotice) && <p role="status" className="text-sm text-amber-800">{error || job.connectionNotice}</p>}
    </form>
    {result && <div className="mt-4 text-sm"><p className="font-medium">{result.topic}</p>
      <ol className="mt-2 list-decimal space-y-1 pl-5">{result.titles.map(title => <li key={title}>{title}</li>)}</ol>
    </div>}
  </details>
}
