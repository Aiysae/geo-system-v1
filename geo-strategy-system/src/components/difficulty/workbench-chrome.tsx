"use client"

import { useId, useRef, type ReactNode } from "react"
import {
  ChevronDown,
  Circle,
  CircleCheck,
  CircleDashed,
  CircleMinus,
  FileClock,
  ShieldX,
} from "lucide-react"

type Choice<K extends string> = { key: K; label: string; icon?: ReactNode; disabled?: boolean }
/** Native tab stops + roving keyboard navigation. Panels may stay mounted to retain drafts. */
export function WorkTabs<K extends string>({
  value,
  choices,
  change,
  label,
  base,
  small = false,
}: {
  value: K
  choices: Choice<K>[]
  change: (v: K) => void
  label: string
  base: string
  small?: boolean
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([])
  return (
    <div role="tablist" aria-label={label} className={small ? "dq-tabs dq-tabs-small" : "dq-tabs"}>
      {choices.map(({ key, label: caption, icon, disabled }, i) => (
        <button
          key={key}
          type="button"
          role="tab"
          id={base + "-tab-" + key}
          aria-controls={base + "-panel-" + key}
          aria-selected={value === key}
          tabIndex={value === key ? 0 : -1}
          ref={(el) => {
            refs.current[i] = el
          }}
          disabled={disabled}
          onClick={() => change(key)}
          onKeyDown={(e) => {
            const nums = choices.map((opt, j) => (opt.disabled ? -1 : j)).filter((j) => j !== -1)
            const j = nums.indexOf(i)
            const next =
              e.key === "ArrowRight"
                ? nums[(j + 1) % nums.length]
                : e.key === "ArrowLeft"
                  ? nums[(j - 1 + nums.length) % nums.length]
                  : e.key === "Home"
                    ? nums[0]
                    : e.key === "End"
                      ? nums.at(-1)
                      : undefined
            if (next === undefined) return
            e.preventDefault()
            change(choices[next].key)
            refs.current[next]?.focus()
          }}
        >
          {icon}
          {caption}
        </button>
      ))}
    </div>
  )
}
export function Fold({
  title,
  note,
  children,
  open = false,
}: {
  title: string
  note?: string
  children: ReactNode
  open?: boolean
}) {
  return (
    <details className="dq-fold" open={open || undefined}>
      <summary>
        <span>{title}</span>
        {note && <small>{note}</small>}
        <ChevronDown size={15} aria-hidden="true" />
      </summary>
      <div className="dq-fold-body">{children}</div>
    </details>
  )
}
export function PriceStatus({ text }: { text: string }) {
  const item = (
    {
      正式执行: ["formal", CircleCheck],
      试点预算: ["pilot", FileClock],
      待补件: ["needs", CircleDashed],
      不承接: ["stop", ShieldX],
      未纳入: ["muted", CircleMinus],
    } as const
  )[text as "正式执行" | "试点预算" | "待补件" | "不承接" | "未纳入"] || ["muted", Circle]
  const [tone, Icon] = item
  return (
    <span className={"dq-status dq-status-" + tone}>
      <Icon size={13} aria-hidden="true" />
      {text}
    </span>
  )
}
export function usePanelIds(prefix: string) {
  return prefix + "-" + useId().replace(/:/g, "")
}
