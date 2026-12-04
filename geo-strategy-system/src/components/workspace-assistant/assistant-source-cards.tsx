"use client"

import { ChevronDown } from "lucide-react"
import { PersonaPortrait } from "@/components/knowledge/persona-portrait"
import type { AssistantConversation } from "@/lib/workspace-assistant/types"

export default function SourceCards({ message }: { message: AssistantConversation["messages"][number] }) {
  return <>
    {!!message.materials?.length && <ol aria-label="资料条目" className="mt-3 space-y-2">
      {message.materials.map((material, index) => <li key={material.id}>
        <details className="group rounded-xl border border-slate-200 bg-white text-sm text-slate-900">
          <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-3 py-2 font-medium [&::-webkit-details-marker]:hidden">
            <span className="shrink-0 text-xs tabular-nums text-slate-500">{index + 1}.</span>
            <span className="min-w-0 flex-1 break-words">{material.title}</span>
            {!material.selectable && <span className="shrink-0 text-xs text-amber-800">待核对</span>}
            <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-400 group-open:rotate-180" />
          </summary>
          <div className="space-y-2 px-3 pb-3 text-xs leading-5 text-slate-600"><p className="whitespace-pre-wrap break-words">{material.content}</p>
            {material.source && <p className="break-words">来源 · {material.source}</p>}</div>
        </details>
      </li>)}
    </ol>}
    {!!message.personas?.length && <ol aria-label="客群画像卡" className="mt-3 space-y-2">
      {message.personas.map((persona, index) => <li key={persona.id} className="rounded-xl border border-blue-100 bg-white px-3 py-3">
        <div className="flex items-start gap-3">
          <PersonaPortrait avatar={persona.avatar} portraitDataUrl={persona.portraitDataUrl} size={84} />
          <div className="min-w-0 flex-1">
            <div className="mb-1 text-xs text-slate-500">画像 {index + 1}{persona.status === "confirmed" ? " · 已确认" : persona.status === "draft" ? " · 已存草稿" : ""}</div>
            <h3 className="break-words text-sm font-semibold text-slate-900">{persona.name}</h3>
            {persona.context && <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-5 text-slate-600">{persona.context}</p>}
          </div>
        </div>
        <dl className="mt-2 space-y-1 text-xs leading-5">
          {([["核心需求", persona.needs], ["决策标准", persona.criteria], ["画像依据", persona.source]] as const).map(([name, value]) => value ?
            <div key={name} className="grid grid-cols-[4em_minmax(0,1fr)] gap-2"><dt className="text-slate-500">{name}</dt><dd className="whitespace-pre-wrap break-words text-slate-800">{value}</dd></div> : null)}
        </dl>
      </li>)}
    </ol>}
  </>
}
