import { ModelIdentity } from "@/components/model-identity"
import { useId } from "react"
import { PlatformIdentity } from "@/components/platform-identity"
import { Check } from "lucide-react"

export function CreationChoiceGroup<T extends string>({ label, options, value, onChange, kind = "platform" }: {
  label: string
  kind?: "platform" | "model"
  options: ReadonlyArray<{ value: T; label: string }>
  value: T
  onChange: (value: T) => void
}) {
  const name = useId()
  return <fieldset className="min-w-0">
    <legend className="mb-2 text-sm font-semibold text-slate-800">{label}</legend>
    <div className="flex flex-wrap gap-1.5">
      {options.map(option => <label key={option.value}
        className="relative inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700 transition-colors hover:border-blue-400 has-checked:border-blue-600 has-checked:bg-blue-50 has-checked:font-semibold has-checked:text-blue-800 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-blue-600 motion-reduce:transition-none">
        <input className="sr-only" type="radio" name={name} value={option.value} checked={value === option.value}
          onChange={() => onChange(option.value)} />
        {kind === "model" ? <ModelIdentity model={option.value} label={option.label} size="sm" />
          : <PlatformIdentity platform={option.value} label={option.label} />}
        {value === option.value && <Check aria-hidden="true" className="size-3.5 shrink-0" />}
      </label>)}
    </div>
  </fieldset>
}
