import { comparisonCheck, geographyGaps, needsComparison } from "./quote-gates"
import type { Context, Draft, Row } from "./question-quote"
export type TargetCut = { target: number; threshold: number; gap: number; relative: number | null }
export type Diagnosis = {
  kind:
    | "待补现实对照"
    | "待测同题基线"
    | "先补实体能力"
    | "优先补公开证据"
    | "实体与公开证据都要补"
    | "维持复测"
    | "先扩大样本"
    | "仅核覆盖"
    | "对照集不足"
  sampleRank: number | null
  panel: number
  metric: string
  unit: string
  ours: number | null
  cuts: TargetCut[]
  aiRank: number | null
  mentions: number | null
  answers: number | null
  note: string
  next: string
  stopRank: boolean
}
const rnd = (x: number) => Math.round((x + Number.EPSILON) * 100) / 100
/** Empirical reference-set ranks only. Do not subtract a market rank from an AI ranking. */
export function diagnose(r: Row, d: Draft, c: Context): Diagnosis | undefined {
  if (!needsComparison(r) && !r.comparison) return
  const x = r.comparison,
    target = r.goal.kind === "rank" ? r.goal.rank : 3,
    b = c.baseline
  const raw =
    b && b.id === d.baselineId && !b.reason && !geographyGaps(r, d, c).length
      ? b.stats[r.question]
      : undefined
  const usable = raw && raw.answers > 0 ? raw : undefined
  const base: Diagnosis = {
    kind: "待补现实对照",
    sampleRank: null,
    panel: 0,
    metric: x?.metric || "",
    unit: x?.unit || "",
    ours: x?.ours ?? null,
    cuts: [],
    aiRank: usable?.rank ?? null,
    mentions: usable?.mentions ?? null,
    answers: usable?.answers ?? null,
    note: "",
    next: "",
    stopRank: false,
  }
  const check = comparisonCheck({ ...r, goal: { ...r.goal, kind: "rank" } }, c, d)
  if (check.gaps.length || !x || x.ours === null)
    return { ...base, note: "尚不能判断企业的现实样本位置。", next: check.gaps[0] || "补可核指标。" }
  const vs = x.peers.map((p) => p.value!).sort((a, b) => (x.lowerBetter ? a - b : b - a)),
    ours = x.ours
  base.sampleRank = 1 + vs.filter((v) => (x.lowerBetter ? v < ours : v > ours)).length
  base.panel = vs.length + 1
  base.cuts = [...new Set([1, 3, target])]
    .sort((a, b) => a - b)
    .flatMap((k) => {
      if (k > vs.length) return []
      const threshold = vs[k - 1],
        gap = Math.max(0, x.lowerBetter ? ours - threshold : threshold - ours)
      return [
        {
          target: k,
          threshold,
          gap: rnd(gap),
          relative: threshold !== 0 ? rnd((gap / Math.abs(threshold)) * 100) : null,
        },
      ]
    })
  const selected = base.cuts.find((v) => v.target === target)
  const overview =
    "现实：" + x.metric + "在所列 " + base.panel + " 家中第 " + base.sampleRank + "（含并列，不是市场排名）。"
  const sampled = usable
    ? " AI 同题 " +
      usable.mentions +
      "/" +
      usable.answers +
      " 次提及，" +
      (usable.rank === null ? "未上榜。" : "渗透率第 " + usable.rank + "。")
    : " 无可比 AI 原问基线。"
  const note =
    overview + sampled + (usable && usable.answers < 9 ? "小样本只描述该批，不推断长期难度或成功率。" : "")
  const result = (kind: Diagnosis["kind"], next: string, stopRank = false): Diagnosis => ({
    ...base,
    kind,
    note,
    next,
    stopRank,
  })
  if (!selected && r.goal.kind === "rank")
    return result("对照集不足", "目标位置超出可比较的对手数量；扩充同口径候选。", true)
  if (!usable) return result("待测同题基线", "先用约定模型、地域、原问取得独立样本；不把不可见解释为实力弱。")
  const ratesOK =
    (!r.goal.percent || (100 * usable.mentions) / usable.answers >= r.goal.percent) &&
    Object.entries(r.goal.modelFloors || {}).every(
      ([m, v]) => (usable.modelRates?.[m as keyof typeof usable.modelRates] ?? -1) >= v,
    )
  const atGoal =
    usable.mentions > 0 &&
    ratesOK &&
    (r.goal.kind !== "rank" ||
      (usable.rank !== null &&
        usable.rank <= target &&
        !usable.ambiguous &&
        usable.peers >= Math.max(4, target + 1)))
  if (atGoal) return result("维持复测", "本次达到数值；按预定窗口复测，不重复出售建设工时。")
  if (r.goal.kind !== "rank")
    return result("仅核覆盖", "本题考核提及而非实力排名；补可公开材料并验收约定覆盖。")
  if (selected && base.sampleRank >= target + 2 && selected.relative !== null && selected.relative >= 30)
    return result(
      "先补实体能力",
      "同口径指标至少落后目标线30%且落后两个以上位置。先补交付指标／案例；不把增加投放当成冲榜方案。",
      true,
    )
  if (usable.answers < 9 || usable.ambiguous)
    return result("先扩大样本", "只说明这一批；补独立可比窗口，再判断是材料没有被看到还是其他原因。")
  if (
    selected &&
    selected.gap > 0 &&
    (base.sampleRank > target + 1 || (selected.relative !== null && selected.relative >= 30))
  )
    return result("实体与公开证据都要补", "复核硬指标差距及能补的交付案例，同时核对可引用来源。")
  return result(
    "优先补公开证据",
    "硬指标在目标线内或相邻；先查自有资料和独立可信来源能否证明该能力，再做同题复测，不宣称真实市场排名。",
  )
}
export function diagnosticText(v?: Diagnosis) {
  if (!v) return ""
  const cut = v.cuts
    .map((x) => "对照前" + x.target + "门槛 " + x.threshold + v.unit + "，距线 " + x.gap + v.unit)
    .join("；")
  return [v.kind, v.note, cut, v.next].filter(Boolean).join("｜")
}
