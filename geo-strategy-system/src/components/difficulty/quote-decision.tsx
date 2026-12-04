"use client"
import { memo, useMemo, type KeyboardEvent, type ReactNode } from "react"
import { ArrowDownToLine, ArrowLeft, Calculator, Plus, Save, SlidersHorizontal } from "lucide-react"
import {
  basisLabel,
  blankSheet,
  priceSheet,
  type PriceBasis,
  type Sheet,
} from "@/lib/difficulty/quote-presentation"
import { brandMark, quoteLineParts } from "@/lib/difficulty/quote-brief-html"
import { SHEET_CSS } from "@/lib/difficulty/quote-sheet-style"
import type { Draft } from "@/lib/difficulty/question-quote"
import type { QuoteSnapshot } from "@/lib/difficulty/question-quote-service"

// A price-basis change updates amounts, not the native disclosure nodes or their keyboard focus.
const Evidence = memo(function Evidence({ html }: { html: string }) {
  return <div className="qp-evidence" dangerouslySetInnerHTML={{ __html: html }} />
})
function closeDisclosure(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "Escape" || !(event.target instanceof Element)) return
  const panel = event.target.closest<HTMLDetailsElement>("details[open]")
  if (!panel || !event.currentTarget.contains(panel)) return
  event.preventDefault()
  event.stopPropagation()
  panel.open = false
  panel.querySelector<HTMLElement>(":scope > summary")?.focus()
}
const Rows = memo(function Rows({ sheet }: { sheet: Sheet }) {
  const lines = useMemo(() => quoteLineParts(sheet), [sheet])
  return (
    <div className="qp-list" onKeyDown={closeDisclosure}>
      {lines.length === 0 ? (
        <div className="qp-zero">暂无报价</div>
      ) : (
        <>
          <div className="qp-cap">
            <span>疑问句</span>
            <span>{basisLabel(sheet.basis)}</span>
          </div>
          {lines.map(({ key, summary, detail }) =>
            detail ? (
              <details className="qp-row" name="qp-question" key={key}>
                <summary dangerouslySetInnerHTML={{ __html: summary }} />
                <Evidence html={detail} />
              </details>
            ) : (
              <div className="qp-row" key={key}>
                <div className="qp-static" dangerouslySetInnerHTML={{ __html: summary }} />
              </div>
            ),
          )}
        </>
      )}
    </div>
  )
})
function switchWithKeys(event: KeyboardEvent<HTMLDivElement>) {
  if (
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    !(event.target instanceof HTMLButtonElement)
  )
    return
  const choices = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"))
  const at = choices.indexOf(event.target)
  if (at < 0 || choices.length < 2) return
  const last = choices.length - 1
  let next: number
  switch (event.key) {
    case "Home":
      next = 0
      break
    case "End":
      next = last
      break
    case "ArrowLeft":
      next = (at + last) % choices.length
      break
    case "ArrowRight":
      next = (at + 1) % choices.length
      break
    default:
      return
  }
  event.preventDefault()
  choices[next].focus()
  if (choices[next].getAttribute("aria-pressed") !== "true") choices[next].click()
}
export function PricePaper({
  sheet,
  draft = false,
  tools,
  children,
  busy = false,
}: {
  sheet: Sheet
  draft?: boolean
  tools?: ReactNode
  children?: ReactNode
  busy?: boolean
}) {
  const title = useMemo(() => ({ __html: brandMark(sheet, draft) }), [sheet, draft])
  return (
    <section className="qp-shell" aria-label="疑问句报价" aria-busy={busy}>
      <style>{SHEET_CSS}</style>
      <div className="qp-paper">
        <header className="qp-head">
          <div dangerouslySetInnerHTML={title} />
          {tools && <div className="qp-tools">{tools}</div>}
        </header>
        <Rows sheet={sheet} />
        {children}
      </div>
    </section>
  )
}
type Props = {
  brand: string
  draft: Draft
  snap: QuoteSnapshot | null
  saved: number
  old: boolean
  busy: boolean
  canEdit: boolean
  canExport: boolean
  basis: PriceBasis
  choose: (b: PriceBasis) => void
  url: string
  manage: (t: "list" | "add") => void
  calculate: (save: boolean) => void
  latest: () => void
  error: string
}
export default function QuoteDecision(p: Props) {
  const sheet = useMemo(
    () => (p.snap ? priceSheet(p.snap, p.basis) : blankSheet(p.brand, p.basis)),
    [p.snap, p.basis, p.brand],
  )
  const adjust = p.canEdit && !p.old && !p.busy,
    empty = !sheet.rows.length,
    hasDraft = !!p.draft.rows.length
  const showBasis =
    !!p.snap &&
    p.snap.result.sales?.lines.some(
      (l) =>
        l.soloLow !== null &&
        l.bundleLow !== null &&
        (l.soloLow !== l.bundleLow || l.soloHigh !== l.bundleHigh),
    ) &&
    !empty
  return (
    <PricePaper
      sheet={sheet}
      draft={!!p.snap && !p.saved}
      busy={p.busy}
      tools={
        <>
          {showBasis && (
            <div
              className="qp-switch"
              role="group"
              aria-label="报价方式"
              data-basis={p.basis}
              onKeyDown={switchWithKeys}
            >
              {(["solo", "bundle"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  disabled={p.busy}
                  aria-pressed={k === p.basis}
                  onClick={() => p.choose(k)}
                >
                  {k === "solo" ? "单题价" : "组合内单价"}
                </button>
              ))}
            </div>
          )}
          {p.saved > 0 && p.snap && p.canExport && !empty && (
            <a
              className="qp-command"
              aria-label="下载报价单"
              href={p.url + "&action=export&format=brief&download=1&version=" + p.saved + "&basis=" + p.basis}
              download
            >
              <ArrowDownToLine size={15} />
              下载
            </a>
          )}
          {p.canEdit && (
            <button className="qp-command" type="button" disabled={p.busy} onClick={() => p.manage("list")}>
              <SlidersHorizontal size={15} />
              管理
            </button>
          )}
        </>
      }
    >
      {p.error && (
        <p role="alert" className="qp-alert">
          {p.error}
        </p>
      )}
      {(p.old || (adjust && (!p.saved || empty))) && (
        <div className="qp-actions">
          {p.old ? (
            <button className="qp-command" type="button" onClick={p.latest}>
              <ArrowLeft size={15} />
              返回最新版
            </button>
          ) : !hasDraft ? (
            <button className="qp-command qp-strong" onClick={() => p.manage("add")}>
              <Plus size={16} />
              添加疑问句
            </button>
          ) : p.saved && empty ? (
            <button className="qp-command" onClick={() => p.manage("list")}>
              核对评分依据
            </button>
          ) : (
            <button className="qp-command qp-strong" onClick={() => p.calculate(!!p.snap)}>
              {p.snap ? <Save size={15} /> : <Calculator size={15} />} {p.snap ? "保存报价" : "计算报价"}
            </button>
          )}
        </div>
      )}
    </PricePaper>
  )
}
