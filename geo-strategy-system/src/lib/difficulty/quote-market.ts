import { z } from "zod"
import { geographyGaps } from "./quote-gates"
import type { Baseline, Context, Draft, Row } from "./question-quote"

export const marketSchema = z
  .object({
    batchIds: z
      .array(z.string().trim().min(1).max(160))
      .max(3)
      .refine((v) => new Set(v).size === v.length, "竞争窗口不能重复"),
    inventoryRef: z.string().trim().max(160),
    costRef: z.string().trim().max(160),
    reviewHours: z.number().finite().min(0).max(120),
    calibration: z.enum(["off", "observe", "apply"]),
  })
  .strict()
export const blankMarket = (): z.infer<typeof marketSchema> => ({
  batchIds: [],
  inventoryRef: "",
  costRef: "",
  reviewHours: 0,
  calibration: "off",
})
export type PastCost = {
  isolationRefs?: string[]
  rev: number
  ticket: string
  baseline: string
  batches: string[]
  forecastHours: number
  hours: number
  netLow: number
  netHigh: number
  actual: number
  labor: number
  met: boolean
}
const median = (xs: number[]) => {
  const v = [...xs].sort((a, b) => a - b)
  return v.length ? (v[Math.floor((v.length - 1) / 2)] + v[Math.floor(v.length / 2)]) / 2 : 0
}
const fmt = (n: number) => Math.round(100 * n) / 100
export function calibrate(records: PastCost[], mode: "off" | "observe" | "apply", review: boolean) {
  const tickets = new Set<string>(),
    batches = new Set<string>(),
    rows: PastCost[] = []
  for (const v of [...records].sort((a, b) => b.rev - a.rev)) {
    const ticket = v.ticket.normalize("NFKC").replace(/\s/g, "").toLowerCase()
    const ids = [
      "batch:" + v.baseline,
      ...v.batches.map((id) => "batch:" + id),
      ...(v.isolationRefs || []).map((id) => "sample:" + id),
    ]
    if (
      !ticket ||
      tickets.has(ticket) ||
      !v.baseline ||
      !v.batches.length ||
      new Set(ids).size !== ids.length ||
      ids.some((k) => !k || batches.has(k)) ||
      !(
        v.forecastHours > 0 &&
        v.hours > 0 &&
        v.netLow > 0 &&
        v.netHigh >= v.netLow &&
        v.actual >= 0 &&
        v.labor >= 0
      )
    )
      continue
    tickets.add(ticket)
    ids.forEach((k) => batches.add(k))
    rows.push(v)
  }
  const n = rows.length,
    ratio = n ? fmt(median(rows.map((v) => v.hours / v.forecastHours))) : null
  const suggested = n >= 3 && ratio !== null ? Math.min(1.5, Math.max(0.75, ratio)) : null
  const factor = mode === "apply" && review && suggested !== null ? suggested : 1
  const hit = rows.filter((v) => v.actual >= v.netLow && v.actual <= v.netHigh).length,
    met = rows.filter((v) => v.met).length
  return {
    n,
    hit,
    met,
    ratio,
    suggested,
    factor,
    revisions: rows.map((r) => r.rev),
    hourCost: n ? fmt(median(rows.map((v) => v.labor / v.hours))) : null,
    meanCostBias: n ? fmt((rows.reduce((s, v) => s + (v.actual - v.netLow) / v.netLow, 0) * 100) / n) : null,
    note: !n
      ? "无同口径已交付工单；不调价。"
      : n < 3
        ? "不足3份独立工单：仅展示成本与达标复盘，不改价。"
        : mode === "apply" && review
          ? "在新版本采用历史工时中位系数（限0.75–1.50），不调整费率或旧版。"
          : "只供复核；未签认采用系数，不自动改价。",
  }
}
const DAY = 86400000
const norm = (s: string) => s.normalize("NFKC").replace(/\s/g, "").toLowerCase()
export function marketAssessment(r: Row, d: Draft, c: Context) {
  const m = r.market || blankMarket(),
    b = c.baseline,
    windows: Baseline[] = [],
    issues: string[] = [],
    costIssues: string[] = []
  const s = b?.stats[r.question],
    requested = r.axes.C.grade
  if (m.batchIds.length) {
    if (!b || !s || b.reason || b.id !== d.baselineId || !b.protocol || geographyGaps(r, d, c).length)
      issues.push("检测：先确认同题、同城、同协议的当前基线。")
    else {
      const used = new Set([...(s.refs || []), ...(s.transportRefs || s.geoRefs || [])]),
        dates = [Date.parse(b.at)]
      if (!s.transportRefs?.length) issues.push("检测：缺当前批次的独立成功请求记录。")
      for (const id of m.batchIds) {
        const older = c.competitionRuns?.find((v) => v.id === id),
          os = older?.stats[r.question],
          time = Date.parse(older?.at || "")
        const keys = os ? [...os.refs, ...(os.transportRefs || os.geoRefs || [])] : []
        if (
          !older ||
          !os ||
          older.reason ||
          !Number.isFinite(time) ||
          !os.transportRefs?.length ||
          id === b.id ||
          older.protocol !== b.protocol ||
          !b.protocol ||
          time >= dates[0] ||
          dates[0] - time > 90 * DAY ||
          dates.some((t) => Math.abs(t - time) < 7 * DAY) ||
          geographyGaps(r, d, { ...c, baseline: older }).length ||
          keys.some((k) => used.has(k))
        ) {
          issues.push(
            "检测：选入的竞争窗口不可比。需90天内、至少间隔7天、同客户原问/模型/地区/配额/入口，不复用样本或请求。",
          )
          continue
        }
        dates.push(time)
        keys.forEach((k) => used.add(k))
        windows.push(older)
      }
      if (!issues.length) windows.push(b)
    }
  }
  const stats = windows.map((v) => v.stats[r.question])
  const common = stats.length
    ? Array.from(new Set(stats[0].peerLeaders || [])).filter((x) =>
        stats.every((v) => v.peerLeaders?.includes(x)),
      )
    : []
  const concentrated =
    stats.length >= 3 &&
    stats.every((st) => {
      const ds = Object.values(st.domainHits || {})
      return ds.length >= 2 && Math.max(...ds) / ds.reduce((a, b) => a + b, 0) >= 0.6
    })
  const level =
    stats.length >= 2 && !issues.length
      ? common.length >= 3 && concentrated
        ? 4
        : common.length >= 2
          ? 3
          : common.length === 1
            ? 2
            : 1
      : null
  if (requested !== null && requested >= 3 && (level === null || level < requested))
    issues.push("评估负责人：强竞争档缺相应多期同题证据；不能用行业利润、单次排名或传闻代替。")
  const cited = c.facts.find((v) => v.id === r.axes.C.ref)
  if (
    requested !== null &&
    requested > 0 &&
    level === null &&
    r.axes.C.ref !== "@baseline" &&
    (!cited ||
      !["competitor", "report"].includes(cited.kind) ||
      (/利润|年赚|听说同行|客户预算/.test(cited.excerpt) &&
        !/同题|竞争窗口|可引来源|渗透率|市场份额/.test(cited.excerpt)))
  )
    issues.push("评估负责人：竞争档不能仅引营业额、利润、预算或本企业宣传，请用同题基线或已审竞争对照。")
  const grade = level !== null ? Math.max(level, requested ?? 0) : requested
  const facts = (id: string) =>
    c.facts.find(
      (f) =>
        f.id === id &&
        f.owned &&
        f.subjectBound &&
        f.source &&
        ["report", "boundary", "case", "service"].includes(f.kind),
    )
  const text = (id: string) => {
    const source = facts(id)
    return source ? norm(source.excerpt) : ""
  }
  const scoped = (s: string) =>
    !!c.industry.trim() && s.includes(norm(r.question)) && s.includes(norm(c.industry))
  const observation = (id: string) =>
    text(id)
      .split(/[。\n]/)
      .find(
        (v) =>
          scoped(v) && (v.match(/[?？]/g)?.length || 0) === (norm(r.question).match(/[?？]/g)?.length || 0),
      ) || ""
  const money = (v: string, k: string, unit: string) => {
    const a = v.match(new RegExp(k + "[:：]([0-9]+(?:\\.[0-9]+)?)" + unit))
    return a ? Number(a[1]) : null
  }
  let inventory = "",
    ownLinks: number | null = null,
    headLinks: number | null = null
  if (m.inventoryRef) {
    const t = observation(m.inventoryRef),
      day = t.match(/盘点日[:：](\d{4}-\d{2}-\d{2})/)?.[1],
      at = Date.parse(b?.at || c.today || "")
    ownLinks = money(t, "本企业可引来源", "条")
    headLinks = money(t, "对照头部可引来源", "条")
    if (
      !scoped(t) ||
      !day ||
      !Number.isFinite(at) ||
      Date.parse(day) > at ||
      at - Date.parse(day) > 90 * DAY ||
      !Number.isInteger(ownLinks) ||
      !Number.isInteger(headLinks)
    )
      issues.push("评估负责人：同题材料盘点需注明相同赛道、原问、盘点日及双方按同口径去重的可引来源数。")
    else
      inventory =
        "同题材料盘点：" +
        ownLinks +
        " 条可引来源，对照头部 " +
        headLinks +
        " 条，差 " +
        Math.max(0, headLinks! - ownLinks!) +
        " 条；不是互联网总量。"
  }
  if (r.external > 0 || m.reviewHours > 0) {
    const t = observation(m.costRef)
    if (
      !scoped(t) ||
      (m.reviewHours > 0 && money(t, "增量审校工时", "小时") !== m.reviewHours) ||
      (r.external > 0 && money(t, "外部净支出", "元") !== r.external)
    )
      costIssues.push(
        "财务：额外审校或外部净支出须用本行业、这道原问的已审工作单核对金额／小时；不能以行业名加价。",
      )
  }
  const calibration = calibrate(
    m.calibration === "off" ? [] : c.costHistory?.[r.question] || [],
    m.calibration,
    c.canReview && !!d.rates.confirmed,
  )
  const hint = c.industryBrief
    ? "行业背景：" + c.industryBrief.summary + "（只作背景，不入公式）。"
    : "无已存本行业报告；不据此加价。"
  return {
    grade,
    level,
    windows: windows.map((w) => ({ id: w.id, date: w.at })),
    common,
    concentrated,
    issues: [...new Set(issues)],
    costIssues,
    inventory,
    ownLinks,
    headLinks,
    reviewHours: m.reviewHours,
    external: r.external,
    calibration,
    industryBrief: c.industryBrief,
    background: hint,
    publicText: [
      stats.length
        ? "独立对照 " +
          stats.length +
          " 窗，持续入列的同题对手 " +
          common.length +
          " 家，证据档 " +
          (level ?? "未定") +
          "。"
        : "无可比多窗，不认定头部长期锁定。",
      inventory,
      (r.external || m.reviewHours) && !costIssues.length
        ? "本题追加审校 " +
          m.reviewHours +
          " 小时，外部净支出 " +
          r.external +
          " 元（已计入本题，不重复相加）。"
        : "",
      m.calibration === "apply" && calibration.factor !== 1 ? "经复核在本版调整基础建设工时。" : "",
    ]
      .filter(Boolean)
      .join(" "),
  }
}
export type MarketAssessment = ReturnType<typeof marketAssessment>
