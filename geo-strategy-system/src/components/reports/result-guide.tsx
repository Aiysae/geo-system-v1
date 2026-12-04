import type { ReactNode } from "react"

interface ResultGuideProps {
  title: string
  summary: string
  nextSteps: string[]
  status: string
  note?: string
  facts?: Array<{ label: string; value: ReactNode }>
}

/** A reading guide only: data, actions and access checks stay in the owning module. */
export default function ResultGuide({ title, summary, nextSteps, status, note, facts = [] }: ResultGuideProps) {
  return (
    <section aria-label={title} className="min-w-0 border-b border-slate-200 bg-white px-4 py-4 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-slate-900">{title}</h2>
        <span className="rounded-md bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">{status}</span>
      </div>
      <p className="mt-3 max-w-[70ch] break-words text-sm leading-6 text-slate-800">{summary}</p>
      {facts.length > 0 && <dl className="mt-4 flex flex-wrap gap-x-8 gap-y-3">
        {facts.map(fact => <div key={fact.label} className="min-w-0">
          <dt className="text-xs leading-5 text-slate-600">{fact.label}</dt>
          <dd className="mt-1 break-words text-sm font-semibold tabular-nums text-slate-900">{fact.value}</dd>
        </div>)}
      </dl>}
      {note && <p className="mt-3 max-w-[75ch] text-xs leading-5 text-slate-600">{note}</p>}
      {nextSteps.some(step => step.trim()) && <details className="mt-3 text-sm text-slate-700">
        <summary className="min-h-9 cursor-pointer py-2 font-medium text-[#0958D9]">查看行动建议</summary>
        <ul className="mt-1 max-w-[75ch] list-disc space-y-2 pl-5 leading-6">
          {nextSteps.filter(step => step.trim()).map((step, index) => <li key={`${index}-${step}`} className="break-words">{step}</li>)}
        </ul>
      </details>}
    </section>
  )
}
