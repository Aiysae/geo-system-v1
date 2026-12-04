import * as React from "react"
import { cn } from "@/lib/utils"

type FieldProps = React.HTMLAttributes<HTMLDivElement> & {
  label: React.ReactNode
  htmlFor?: string
  required?: boolean
  help?: React.ReactNode
  error?: React.ReactNode
  aside?: React.ReactNode
}

function Field({
  label,
  htmlFor,
  required,
  help,
  error,
  aside,
  className,
  children,
  ...props
}: FieldProps) {
  return (
    <div className={cn("min-w-0", className)} {...props}>
      <label htmlFor={htmlFor} className="geo-field-label">
        <span>
          {label}
          {required ? <span className="ml-1 text-[#E5485A]">*</span> : null}
        </span>
        {aside ? <span className="font-normal text-[#7E91A7]">{aside}</span> : null}
      </label>
      {children}
      {error ? (
        <p className="mt-1.5 text-[11px] leading-5 text-[#D9363E]">{error}</p>
      ) : help ? (
        <p className="geo-field-help">{help}</p>
      ) : null}
    </div>
  )
}

export { Field }
