"use client"

import { useId } from "react"
import { Check } from "lucide-react"
import type { AudiencePersona } from "@/lib/audience-personas"
import { PersonaPortrait } from "./persona-portrait"

export function AudiencePersonaPicker({ personas, value, onChange, disabled = false }: {
  personas?: readonly AudiencePersona[]
  value?: string
  onChange: (id: string) => void
  disabled?: boolean
}) {
  const group = useId()
  const confirmed = personas?.filter(persona => persona.status === "confirmed") ?? []

  if (!confirmed.length) return <p className="text-xs leading-5 text-slate-500">可在企业资料的「客群画像」中确认受众，再到这里选用。</p>

  return <fieldset disabled={disabled} className="min-w-0">
    <legend className="mb-2 text-sm font-medium text-slate-800">本次创作面向的客群</legend>
    <label className="mb-2 inline-flex items-center gap-2 text-xs text-slate-600">
      <input type="radio" name={group} checked={!confirmed.some(persona => persona.id === value)} onChange={() => onChange("")} className="accent-blue-600" />
      不指定客群画像
    </label>
    <div className="grid max-h-64 grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-2 overflow-y-auto p-1">
      {confirmed.map(persona => {
        const selected = value === persona.id
        return <label key={persona.id} className={`relative flex min-w-0 items-center gap-2 rounded-xl border p-2 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-blue-600 ${disabled ? "opacity-60" : "cursor-pointer"} ${selected ? "border-blue-500 bg-blue-50" : "border-slate-200 bg-white hover:border-blue-300"}`}>
          <input type="radio" name={group} value={persona.id} checked={selected} onChange={() => onChange(persona.id)} className="sr-only" />
          <PersonaPortrait avatar={persona.avatar} portraitDataUrl={persona.portraitDataUrl} size={52} />
          <span className="min-w-0 flex-1 break-words text-sm font-medium text-slate-800">{persona.name}</span>
          {selected && <Check aria-hidden="true" className="size-4 shrink-0 text-blue-600" />}
        </label>
      })}
    </div>
  </fieldset>
}
