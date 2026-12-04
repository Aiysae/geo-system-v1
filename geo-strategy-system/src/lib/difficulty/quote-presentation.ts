import { ANCHORS, AXES, AXIS_LABELS, BUILD_WEIGHTS, QUOTE_VERSION, type Axis } from "./question-quote"
import type { QuoteSnapshot } from "./question-quote-service"

export type PriceBasis = "solo" | "bundle"
export const priceBasis = (v: unknown): PriceBasis => (v === "bundle" ? "bundle" : "solo")
export const basisLabel = (b: PriceBasis) => (b === "bundle" ? "组合内单价" : "单题价")
export const yuan = (n: number) => "¥" + n.toLocaleString("zh-CN")
export const priceRange = (a: number | null | undefined, b: number | null | undefined) =>
  a == null || b == null ? "未报价" : a === b ? yuan(a) : yuan(a) + " – " + yuan(b)
export type FactorKey = Axis | "G"
export const criteria: Record<FactorKey, { title: string; weight: number; anchors: readonly string[] }> = {
  R: { title: AXIS_LABELS.R, weight: BUILD_WEIGHTS.R, anchors: ANCHORS.R },
  I: { title: AXIS_LABELS.I, weight: BUILD_WEIGHTS.I, anchors: ANCHORS.I },
  E: { title: AXIS_LABELS.E, weight: BUILD_WEIGHTS.E, anchors: ANCHORS.E },
  C: { title: AXIS_LABELS.C, weight: BUILD_WEIGHTS.C, anchors: ANCHORS.C },
  G: {
    title: "目标差距",
    weight: BUILD_WEIGHTS.G,
    anchors: [
      "已达到目标",
      "提及差≤15个百分点，或差1位",
      "提及差>15至35个百分点，或差2–3位",
      "提及差>35至60个百分点，或差4–6位",
      "提及差>60个百分点、差7位以上或未入列",
    ],
  },
}
export type SheetLine = {
  question: string
  low: number
  high: number
  pilot: boolean
  score: number | null
  axes: { key: FactorKey; grade: number }[]
  retest: boolean
  hours: number | null
  samples: number | null
}
export type Sheet = {
  brand: string
  basis: PriceBasis
  historic: boolean
  estimate: boolean
  rows: SheetLine[]
}
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0
const grade = (n: unknown): n is number => finite(n) && n <= 4 && Number.isInteger(n)
export const cnDay = (at = new Date()) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at)
export const blankSheet = (brand: string, basis: PriceBasis = "solo"): Sheet => ({
  brand,
  basis,
  historic: false,
  estimate: false,
  rows: [],
})
/** Whitelist projection for the operator, released customer view, offline HTML and price CSV.
 * Internal inputs, targets, row ids and arbitrary notes never leave this boundary. */
export function priceSheet(s: QuoteSnapshot, basis: PriceBasis = "solo", today = cnDay()): Sheet {
  const out = blankSheet(s.subject, basis)
  out.historic = !!s.validUntil && s.validUntil < today
  out.estimate = !s.draft.rates.confirmed
  if (s.result.version !== QUOTE_VERSION || !s.result.sales) return out
  const a = new Map(s.result.sales.lines.map((l) => [l.id, l])),
    b = new Map(s.result.lines.map((l) => [l.id, l]))
  for (const r of s.draft.rows) {
    const sale = a.get(r.id),
      l = b.get(r.id)
    if (!r.included || !sale || !l || (sale.tier !== "正式执行" && sale.tier !== "试点预算")) continue
    const low = basis === "solo" ? sale.soloLow : sale.bundleLow,
      high = basis === "solo" ? sale.soloHigh : sale.bundleHigh
    if (!finite(low) || !finite(high) || high < low) continue
    const score = finite(l.score) && l.score <= 100 ? l.score : null,
      retest = l.state === "只复测" && l.gap === 0 && score === 0
    const axes: SheetLine["axes"] = []
    if (score !== null && !retest)
      for (const key of [...AXES, "G"] as const) {
        const value = key === "G" ? l.gap : key === "C" ? l.market?.grade : r.axes[key].grade
        if (grade(value)) axes.push({ key, grade: value })
      }
    out.rows.push({
      question: r.question,
      low,
      high,
      pilot: sale.tier === "试点预算",
      score,
      axes,
      retest,
      hours: sale.tier === "试点预算" && finite(sale.hours) ? sale.hours : null,
      samples: sale.tier === "试点预算" && finite(sale.samples) ? sale.samples : null,
    })
  }
  return out
}
