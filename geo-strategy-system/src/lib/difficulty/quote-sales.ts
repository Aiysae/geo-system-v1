import { inspectLocal, localIntent } from "./local-fit"
import type { Context, Draft, QuoteLine, Row } from "./question-quote"
import {
  rateGaps,
  defaultPilot,
  geographyGaps,
  localScopeGaps,
  cityConflict,
  needsCity,
  comparisonCheck,
  permitGaps,
  riskOf,
  serviceBasis,
  targetCity,
} from "./quote-gates"

export type SalesLine = {
  id: string
  tier: "不承接" | "待补件" | "未纳入" | "试点预算" | "正式执行"
  soloLow: number | null
  soloHigh: number | null
  bundleLow: number | null
  bundleHigh: number | null
  hours: number | null
  samples: number | null
  scope: string
  work: string[]
  missing: string[]
  comparison?: string
}
export type SalesQuote = {
  lines: SalesLine[]
  low: number | null
  high: number | null
  formalCount: number
  pilotCount: number
  shared: number
  sharedItems: { name: string; price: number; count: number }[]
  rounding: number
}
type Offered = { index: number; base: number; high: number; build: boolean; groups: string[] }

function todo(row: Row, d: Draft, c: Context, formal: QuoteLine) {
  const missing = [
    ...comparisonCheck(row, c, d).gaps,
    ...permitGaps(row, d, c, true),
    ...localScopeGaps(row, d, c),
    ...geographyGaps(row, d, c),
  ]
  if (row.qualification === "unknown" && !riskOf(row, d, c))
    missing.push("服务负责人：核实是否需要专项资质。")
  if (row.promotion === "unknown") missing.push("服务负责人：确认拟用渠道和内容授权。")
  if (row.fit === "unknown" || !row.proof) missing.push("销售／门店：提供同主体已审核的履约依据。")
  if (!c.baseline || c.baseline.id !== d.baselineId || c.baseline.reason || !c.baseline.stats[row.question])
    missing.push("检测：补该原问的可比基线。")
  missing.push(...rateGaps(d, c))
  if (formal.low === null && !missing.includes(formal.reason)) missing.push(formal.reason)
  return [...new Set(missing)]
}
// Preserve the rounded package total exactly; ties are stable by row id, not by insertion order.
function distribute(raw: number[], unit: number, ids: string[]) {
  const floors = raw.map((x) => Math.floor(x / unit)),
    total = Math.round(raw.reduce((a, b) => a + b, 0) / unit)
  const order = raw
    .map((x, i) => ({ i, rem: x / unit - floors[i] }))
    .sort((a, b) => b.rem - a.rem || ids[a.i].localeCompare(ids[b.i]))
  const remaining = total - floors.reduce((a, b) => a + b, 0)
  for (const { i } of order.slice(0, remaining)) floors[i]++
  return floors.map((x) => x * unit)
}
export function salesQuote(d: Draft, c: Context, formal: QuoteLine[]): SalesQuote {
  const inc: Offered[] = [],
    factor = 1 - d.rates.margin / 100,
    plan = d.pilot || defaultPilot()
  let formalCount = 0,
    pilotCount = 0
  const lines: SalesLine[] = d.rows.map((r, i) => {
    const l = formal[i],
      base: SalesLine = {
        id: r.id,
        comparison: comparisonCheck(r, c, d).summary,
        tier: "待补件",
        soloLow: null,
        soloHigh: null,
        bundleLow: null,
        bundleHigh: null,
        hours: null,
        samples: null,
        scope: "",
        work: [],
        missing: [],
      }
    if (l.state === "不承接" || l.state === "建议改题")
      return { ...base, tier: "不承接", missing: [l.reason] }
    if (!r.included) return { ...base, tier: "未纳入", missing: [l.reason] }
    if (l.low !== null && l.high !== null) {
      inc.push({ index: i, base: l.low, high: l.high, build: l.state === "建设＋复测", groups: r.groupIds })
      formalCount++
      return { ...base, tier: "正式执行", scope: l.goal, work: l.work, hours: l.hours, samples: l.samples }
    }
    base.missing = todo(r, d, c, l)
    // Do not convert risk, stopped/reworked questions or a locked prior review into a paid trial.
    if (
      (c.holds && Object.hasOwn(c.holds, r.question)) ||
      l.reason.startsWith("原题曾被拦截") ||
      permitGaps(r, d, c, true).length
    )
      return base
    if (l.market?.costIssues.length) {
      base.missing=[...new Set([...l.market.costIssues,...base.missing])]
      return base
    }
    if (inspectLocal(r, d, c).hard.length) return base
    const basis = serviceBasis(r, d, c)
    if (!basis) {
      base.missing.unshift("销售：补可追溯的同题服务依据（公开服务页或具名工单），不能仅凭问法估价。")
      return base
    }
    if (cityConflict(r.question, targetCity(r, d))) return base
    if (needsCity(r.question) && !targetCity(r, d)) {
      base.missing.unshift("销售：先明确试点城市。")
      return base
    }
    const goalMet =
      !!c.baseline &&
      !c.baseline.reason &&
      c.baseline.id === d.baselineId &&
      c.baseline.models.length === plan.models &&
      c.baseline.quota === plan.quota &&
      !geographyGaps(r, d, c).length &&
      c.baseline.stats[r.question]?.mentions > 0
    const expanded = localIntent(r.question).casual
    const extra = r.pilotExtraHours ?? (expanded ? 3 : 0)
    const hours = goalMet ? 0 : 9 + extra + (l.market?.reviewHours || 0),
      samples = plan.models * plan.quota * (plan.rounds + (goalMet ? 0 : 1))
    const price = (hours * d.rates.hour + samples * d.rates.sample + (hours ? r.external : 0)) / factor
    inc.push({ index: i, base: price, high: price, build: hours > 0, groups: r.groupIds })
    pilotCount++
    return {
      ...base,
      tier: "试点预算",
      hours,
      samples,
      scope:
        "4 周覆盖试点（非排名承诺） · " +
        (targetCity(r, d) || "不限定城市") +
        " · " +
        plan.models +
        " 个模型 × " +
        plan.quota +
        " 次，" +
        (goalMet ? "复用已覆盖基线" : "1 轮新基线") +
        "＋" +
        plan.rounds +
        " 轮复测",
      work: hours
        ? [
            /试穿/.test(r.question) ? "可试样机、尺码及接待核对 2h" : "服务场景与接待核对 2h",
            "原问材料 3h",
            "自有页更新／修订 2h",
            "复测判读 2h",
            ...(l.market?.reviewHours ? ["经工单核对的额外审校 " + l.market.reviewHours + "h"] : []),
            ...(extra ? ["补充场景及同城替代点核验 " + extra + "h"] : []),
          ]
        : ["基线已覆盖：只预算复测，不重复收建设或启动费。"],
    }
  })
  const sharedItems = [
    {
      name: "建一次主体与服务资料底稿，统一设置基线／定位",
      members: inc.filter((x) => x.build),
      amount: Math.round(d.rates.start / factor),
    },
    ...d.groups.map((g) => ({
      name: g.name,
      members: inc.filter((x) => x.build && x.groups.includes(g.id)),
      amount: Math.round(g.cost / factor),
    })),
  ].filter((g) => g.members.length)
  const shared = sharedItems.reduce((n, g) => n + g.amount, 0)
  const share = (x: Offered, alone: boolean) =>
    sharedItems.reduce(
      (n, g) => n + (g.members.includes(x) ? g.amount / (alone ? 1 : g.members.length) : 0),
      0,
    )
  const raw = inc.map((x) => x.base + share(x, false)),
    rawHigh = inc.map((x) => x.high + share(x, false)),
    ids = inc.map((x) => lines[x.index].id)
  const unit =
    inc.length && !formalCount && raw.every((v, i) => v >= 100 && lines[inc[i].index].hours !== 0) ? 100 : 1
  const low = distribute(raw, unit, ids)
  // Allocate the high-minus-low increment separately: a row can never get a narrower upper than lower.
  const delta = distribute(
    rawHigh.map((v, i) => v - raw[i]),
    unit,
    ids,
  )
  for (const [j, x] of inc.entries()) {
    const l = lines[x.index],
      solo = share(x, true)
    l.soloLow = Math.round((x.base + solo) / unit) * unit
    l.soloHigh = Math.round((x.high + solo) / unit) * unit
    l.bundleLow = low[j]
    l.bundleHigh = low[j] + delta[j]
  }
  return {
    lines,
    formalCount,
    pilotCount,
    shared,
    sharedItems: sharedItems.map((g) => ({ name: g.name, price: g.amount, count: g.members.length })),
    rounding: unit,
    low: inc.length ? low.reduce((a, b) => a + b, 0) : null,
    high: inc.length ? low.reduce((a, b, i) => a + b + delta[i], 0) : null,
  }
}
