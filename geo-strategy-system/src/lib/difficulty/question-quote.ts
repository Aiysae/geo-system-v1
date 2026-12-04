import { marketSchema, marketAssessment, type MarketAssessment, type PastCost } from "./quote-market"
import { diagnose, type Diagnosis } from "./quote-diagnostics"
import { revokedPermit } from "./quote-gates"
import { localIntent } from "./local-fit"
import { z } from "zod"
import { salesQuote } from "./quote-sales"
import {
  rateGaps,
  comparisonCheck,
  comparisonSchema,
  basisSchema,
  pilotSchema,
  permitSchema,
  onsiteSchema,
  permitGaps,
  localScopeGaps,
  geographyGaps,
  nearby,
  regulated,
} from "./quote-gates"
import { MODEL_LABELS } from "@/lib/model-labels"
import type { ModelKey } from "@/types"

/** Stable business rules, shared by preview and stored server snapshots. No LLM or paid calls. */
export const QUOTE_VERSION = "question-cost-v3" as const
export const AXES = ["R", "I", "E", "C"] as const
export type Axis = (typeof AXES)[number]
export const BUILD_WEIGHTS = { R:25, I:20, E:15, C:20, G:20 } as const
export const AXIS_LABELS: Record<Axis, string> = {
  R: "真实实力",
  I: "意图与履约",
  E: "公开证据",
  C: "同题竞争",
}
export const ANCHORS: Record<Axis, readonly string[]> = {
  R: ["同类硬指标已相当", "少数指标稍弱", "部分案例或能力落后", "多项硬指标落后", "能交付但有结构性差距"],
  I: ["动作、地区与场景吻合", "轻微不便", "需要预约或跨区", "多项偏好不符", "只在很窄场景可选"],
  E: [
    "可访问且已交叉核对",
    "少量资料需统一",
    "内部有底稿但分散",
    "公开依据明显不足",
    "事实可证而网上几乎空白",
  ],
  C: ["头部常更替、来源多元", "部分竞争但入口开放", "部分头部稳定", "多窗头部稳定", "多窗锁定且信源集中"],
}
const txt = (n: number) => z.string().trim().max(n)
const choice = <T extends readonly [string, ...string[]]>(...v: T) => z.enum(v)
const amount = z.number().finite().nonnegative().max(10_000_000)
const id = z.string().min(1).max(100)
const dim = z.object({ grade: z.number().int().min(0).max(4).nullable(), ref: txt(160) }).strict()
const date = z.iso.date()
export const rowSchema = z
  .object({
    id: id.refine((v) => v !== "@shared", "该编号为共享成本项保留"),
    parentId: txt(100),
    question: txt(300).min(1),
    included: z.boolean(),
    sensitive: z.boolean(),
    qualification: choice("unknown", "verified", "unneeded", "missing"),
    promotion: choice("unknown", "allowed", "prohibited"),
    fit: choice("unknown", "matches", "limited", "impossible"),
    proof: txt(160),
    note: txt(700),
    intent: txt(500),
    confidence: choice("low", "medium", "high"),
    axes: z.object({ R: dim, I: dim, E: dim, C: dim }).strict(),
    goal: z
      .object({
        kind: choice("coverage", "rank", "rate"),
        rank: z.number().int().min(1).max(100),
        percent: z.number().min(0).max(100),
        modelFloors: z
          .partialRecord(
            z.enum(["doubao", "kimi", "deepseek", "qwen", "hunyuan", "ernie", "zhipu"]),
            z.number().positive().max(100),
          )
          .optional(),
        rounds: z.number().int().min(1).max(12),
      })
      .strict(),
    market: marketSchema.optional(),
    comparison: comparisonSchema.optional(),
    permit: permitSchema.optional(),
    onsite: onsiteSchema.optional(),
    pilotBasis: basisSchema.optional(),
    pilotExtraHours: z.number().int().min(0).max(120).optional(),
    groupIds: z.array(id).max(10),
    external: amount,
  })
  .strict()
export const draftSchema = z
  .object({
    baselineId: txt(160),
    pilot: pilotSchema.optional(),
    validDays: z.number().int().min(1).max(365).optional(),
    dates: z.array(date).max(12),
    rows: z.array(rowSchema).max(50),
    groups: z.array(z.object({ id, name: txt(80).min(1), cost: amount }).strict()).max(20),
    rates: z
      .object({
        start: amount,
        hour: amount.positive(),
        sample: amount,
        margin: z.number().min(0).max(95),
        high: z.number().min(0).max(200),
        medium: z.number().min(0).max(200),
        confirmed: z.boolean(),
        costReference: txt(200).optional(),
        checkedOn: z.union([date, z.literal("")]).optional(),
      })
      .strict(),
    budget: amount.nullable(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const unique = (xs: string[]) => xs.length === new Set(xs).size
    const invalid = (message: string) => ctx.addIssue({ code: "custom", message })
    if (!unique(v.rows.map((r) => r.id)) || !unique(v.rows.map((r) => r.question)))
      invalid("同一原题或编号不能重复计价")
    if (!unique(v.groups.map((g) => g.id)) || !unique(v.groups.map((g) => g.name)))
      invalid("共享工作项不能重复")
    for (const r of v.rows) {
      if (!unique(r.groupIds) || r.groupIds.some((k) => !v.groups.some((g) => g.id === k)))
        invalid("题组引用无效")
      if (r.goal.kind === "rate" && !r.goal.percent) invalid("提及率目标必须大于零")
      if (r.parentId && (r.parentId === r.id || !v.rows.some((x) => x.id === r.parentId)))
        invalid("替代题必须保留原题")
    }
    const byId = new Map(v.rows.map((r) => [r.id, r]))
    for (const row of v.rows) {
      const seen = new Set<string>()
      let id = row.id
      while (id) {
        if (seen.has(id)) {
          invalid("替代题不能循环引用")
          break
        }
        seen.add(id)
        id = byId.get(id)?.parentId || ""
      }
    }
    if (new Set(v.rows.flatMap((r) => r.market?.batchIds || [])).size > 6)
      invalid("整单最多联查6个竞争历史批次")
    if (v.dates.some((d, i) => i > 0 && d <= v.dates[i - 1])) invalid("验收日期须递增且不能重复")
    if (v.rates.medium < v.rates.high) invalid("中置信工时区间不能窄于高置信")
  })
export type Row = z.infer<typeof rowSchema>
export type Draft = z.infer<typeof draftSchema>
export type Fact = {
  id: string
  title: string
  kind: string
  source: string
  excerpt: string
  stamp: string
  validUntil?: string
  official: boolean
  subjectBound?: boolean
  owned: boolean
}
export type Baseline = {
  id: string
  at: string
  protocol: string
  requestLocation?: { region?: string; city?: string } | null
  location: string
  models: ModelKey[]
  quota: number
  stats: Record<
    string,
    {
      geoVerified?: boolean
      transportRefs?: string[]
      peerLeaders?: string[]
      domainHits?: Record<string, number>
      geoProviders?: string[]
      geoRefs?: string[]
      answers: number
      mentions: number
      rank: number | null
      peers: number
      modelRates?: Partial<Record<ModelKey, number>>
      ambiguous: boolean
      leaders: string[]
      refs: string[]
    }
  >
  reason?: string
}
export type Context = {
  industry: string
  facts: Fact[]
  baseline: Baseline | null
  ownLabels?: string[]
  competitionRuns?: Baseline[]
  industryBrief?: { id: string; date: string; summary: string }
  costHistory?: Record<string, PastCost[]>
  rateApproved?: boolean
  canReview: boolean
  today?: string
  holds?: Record<string, string>
}
export const blankRow = (id: string, question: string, parentId = ""): Row => ({
  id,
  parentId,
  question,
  included: true,
  sensitive: false,
  qualification: "unknown",
  promotion: "unknown",
  fit: "unknown",
  proof: "",
  note: "",
  intent: "",
  confidence: "low",
  external: 0,
  groupIds: [],
  axes: {
    R: { grade: null, ref: "" },
    I: { grade: null, ref: "" },
    E: { grade: null, ref: "" },
    C: { grade: null, ref: "" },
  },
  goal: { kind: "coverage", rank: 3, percent: 0, rounds: 1 },
})
export const blankDraft = (): Draft => ({
  baselineId: "",
  dates: [],
  rows: [],
  groups: [],
  budget: null,
  rates: { start: 1200, hour: 160, sample: 4, margin: 25, high: 10, medium: 25, confirmed: false },
})
export const sensitiveQuestion = regulated
export function goalLabel(goal: Row["goal"]) {
  const label =
    goal.kind === "coverage"
      ? "至少一次提及"
      : goal.kind === "rate"
        ? "提及率 ≥" + goal.percent + "%"
        : "本题渗透前 " + goal.rank + (goal.percent ? " 且提及率 ≥" + goal.percent + "%" : "")
  const individual = Object.entries(goal.modelFloors || {}).map(
    ([m, v]) => MODEL_LABELS[m as ModelKey] + " ≥" + v + "%",
  )
  return [label, ...individual, goal.rounds + " 轮"].join(" · ")
}
export function goalGap(goal: Row["goal"], s: Baseline["stats"][string]) {
  const aggregateGap =
    Math.max(100 / s.answers, goal.kind === "coverage" ? 0 : goal.percent) - (100 * s.mentions) / s.answers
  const gap = Math.max(
    aggregateGap,
    ...Object.entries(goal.modelFloors || {}).map(
      ([m, p]) => p - (s.modelRates?.[m as ModelKey] ?? -Infinity),
    ),
  )
  const gRate = gap <= 1e-8 ? 0 : gap <= 15 + 1e-8 ? 1 : gap <= 35 + 1e-8 ? 2 : gap <= 60 + 1e-8 ? 3 : 4
  const delta = s.rank === null ? Infinity : s.rank - goal.rank
  const gRank =
    goal.kind !== "rank" ? 0 : delta <= 0 ? 0 : delta === 1 ? 1 : delta <= 3 ? 2 : delta <= 6 ? 3 : 4
  return Math.max(gRate, gRank)
}
export const goalReady = (goal: Row["goal"], s: Baseline["stats"][string]) =>
  goal.kind !== "rank" || (s.peers >= Math.max(4, goal.rank + 1) && !s.ambiguous)
export type State =
  | "不承接"
  | "待核验"
  | "建议改题"
  | "待补证"
  | "待测基线"
  | "待定窗口"
  | "排名依据不足"
  | "先做覆盖试点"
  | "建议小范围试点"
  | "不纳入"
  | "只复测"
  | "建设＋复测"
export type QuoteLine = {
  market?: MarketAssessment
  diagnosis?: Diagnosis
  id: string
  question: string
  goal: string
  state: State
  reason: string
  score: number | null
  gap: number | null
  hours: number | null
  samples: number | null
  low: number | null
  high: number | null
  work: string[]
}
export function evaluateQuote(draft: Draft, ctx: Context) {
  const factor = 1 - draft.rates.margin / 100,
    facts = new Map(ctx.facts.map((f) => [f.id, f]))
  const lines: QuoteLine[] = draft.rows.map((row) => {
    const market = marketAssessment(row, draft, ctx)
    const diagnosis = diagnose(row, draft, ctx)
    const base = {
      id: row.id,
      question: row.question,
      goal: goalLabel(row.goal),
      market,
      ...(diagnosis ? { diagnosis } : {}),
    }
    const stop = (state: State, reason: string): QuoteLine => ({
      ...base,
      state,
      reason,
      score: null,
      gap: null,
      hours: null,
      samples: null,
      low: null,
      high: null,
      work: [],
    })
    if (
      /(?<!非)处方药/.test((row.permit?.service || "") + " " + row.question) &&
      /公众|大众|消费者/.test(row.permit?.audience || "") &&
      /推荐|推广|购买|哪家|哪种/.test(row.question)
    )
      return stop("不承接", "本题拟向公众推介处方药，不承接推广排名或有偿试点。")
    if (revokedPermit(row, draft, ctx))
      return stop("不承接", "本项已核凭证明确记为吊销／撤销／注销，不报执行或推广试点价。")
    const auth = ctx.facts.find(
      (f) =>
        f.id === row.permit?.channelRef && f.owned && f.subjectBound && f.official && f.kind === "boundary",
    )
    if (
      auth &&
      row.permit?.service &&
      auth.excerpt
        .split(/[。；;\n]/u)
        .some(
          (clause) =>
            clause.includes(row.permit!.service) &&
            /(?:禁止|不得)(?:面向公众|向公众|公开)(?:推广|推介|发布|宣传)/.test(clause),
        )
    )
      return stop("不承接", "已审核的渠道依据明确禁止本项公开传播。")
    const observed = evidenceBoundary(ctx.industry, row.question, ctx.facts)
    if (observed) return stop(observed.state, observed.reason)
    if (row.qualification === "missing" || row.promotion === "prohibited")
      return stop("不承接", "已标记必要资质缺失或推广受限；不能通过调高预算放行。")
    if (row.fit === "impossible")
      return stop("建议改题", "原问的地点、服务能力或品牌推荐意图不匹配。保留原问，替代题另测。")
    if (!row.included) return stop("不纳入", "不计入本版套餐。")
    const fact = facts.get(row.proof)
    const priorHold =
      ctx.holds && Object.hasOwn(ctx.holds, row.question) ? ctx.holds[row.question] : undefined
    if (priorHold && (!ctx.canReview || !fact || fact.id + "@" + fact.stamp === priorHold))
      return stop("待核验", "原题曾被拦截；需要复核权限和新的已核验证据才能重新开放。")
    const permit = permitGaps(row, draft, ctx)
    if (permit.length) return stop("待核验", permit.join("；"))
    if (
      row.qualification === "unknown" ||
      row.promotion !== "allowed" ||
      row.fit === "unknown" ||
      !fact?.owned ||
      !row.note.trim() ||
      !row.intent.trim()
    )
      return stop("待核验", "核对主体、原问中的约束、经营与传播条件，选择本企业审核过的依据并写明理由。")
    const local = localScopeGaps(row, draft, ctx)
    if (local.length) return stop("待核验", local.join("；"))
    if (row.confidence === "low") return stop("待补证", "证据置信度低，不输出执行价。")
    const b = ctx.baseline,
      s = b && Object.hasOwn(b.stats, row.question) ? b.stats[row.question] : undefined
    if (!b || b.id !== draft.baselineId || b.reason || !s)
      return stop("待测基线", b?.reason || "未找到本客户、该原问和完整采样条件的有效基线。")
    const place = geographyGaps(row, draft, ctx)
    if (place.length) return stop("待测基线", place.join("；"))
    if (!draft.dates[row.goal.rounds - 1] || draft.dates[0] <= b.at)
      return stop("待定窗口", "请约定基线之后的不同复测日期，轮数不能多于可用窗口。")
    const needsBuild = goalGap(row.goal, s) !== 0
    if (needsBuild && (market.costIssues.length || market.issues.length))
      return stop("待补证", [...market.costIssues, ...market.issues].join("；"))
    for (const axis of AXES) {
      if (axis === "C" && market.level !== null && !market.issues.length) continue
      const a = row.axes[axis],
        f = facts.get(a.ref)
      if (
        a.grade === null ||
        !((f && (axis === "C" || f.owned)) || (axis === "C" && a.ref === "@baseline" && a.grade < 3))
      )
        return stop("待补证", AXIS_LABELS[axis] + "缺有效出处或档位；强竞争不能仅用一次采样或行业收入证明。")
    }
    if (
      row.confidence === "high" &&
      new Set([fact.source, ...AXES.map((k) => facts.get(row.axes[k].ref)?.source).filter(Boolean)]).size < 2
    )
      return stop("待补证", "高置信需至少两项不同来源交叉核验；否则补充来源或改为中置信。")
    if (Object.keys(row.goal.modelFloors || {}).some((m) => s.modelRates?.[m as ModelKey] === undefined))
      return stop("待测基线", "约定的指定模型未包含在本题完整可核验样本中。")
    if (!goalReady(row.goal, s))
      return stop("排名依据不足", "候选数不足或大量一次提及并列，不能作为排名报价。")
    if (diagnosis?.stopRank) return stop("建议改题", diagnosis.next)
    if (row.goal.kind === "rank" && row.goal.rank === 1 && s.rank === null)
      return stop("先做覆盖试点", "实测未上榜，直冲第一不自动估价。")
    const cmp = comparisonCheck(row, ctx, draft)
    if (cmp.gaps.length) return stop("待补证", cmp.gaps.join("；"))
    const g = goalGap(row.goal, s),
      [r, i, e, c] = AXES.map((k) => (k === "C" ? (market.grade ?? 0) : row.axes[k].grade!))
    const score = g ? Math.round((BUILD_WEIGHTS.R * r + BUILD_WEIGHTS.I * i + BUILD_WEIGHTS.E * e + BUILD_WEIGHTS.C * c + BUILD_WEIGHTS.G * g) / 4) : 0,
      baseHours = g ? 2 + r + i + 2 * e + 2 * c + g : 0,
      h = g ? Math.ceil(baseHours * market.calibration.factor) + market.reviewHours : 0
    if (score >= 75)
      return {
        ...stop("建议小范围试点", "建设难度已达超难档。先验证可补的差距，再调整目标或单独审核工作包。"),
        score,
        gap: g,
      }
    const rate = rateGaps(draft, ctx)
    if (rate.length) return stop("待补证", rate.join("；"))
    const samples = b.models.length * b.quota * row.goal.rounds,
      fixed = samples * draft.rates.sample + (h ? row.external : 0)
    const upper = row.confidence === "high" ? draft.rates.high : draft.rates.medium
    return {
      ...base,
      state: h ? "建设＋复测" : "只复测",
      reason: h
        ? "按本题证据缺口拆分工作，不承诺排名。"
        : "基线已满足当轮数值；不售重复建设，未来各轮仍须实测。",
      score,
      gap: g,
      hours: h,
      samples,
      low: Math.round((h * draft.rates.hour + fixed) / factor),
      high: Math.round((h * draft.rates.hour * (1 + upper / 100) + fixed) / factor),
      work: h
        ? [
            "拆题确认 2h",
            "同类业绩核对 " + r + "h",
            "履约核对 " + i + "h",
            "专属证据整理 " + 2 * e + "h",
            "竞品与差异材料 " + 2 * c + "h",
            "目标校核 " + g + "h",
            ...(market.calibration.factor !== 1
              ? [
                  "上述基础工时 " +
                    baseHours +
                    "h 按独立工单系数 " +
                    market.calibration.factor +
                    " 换算为 " +
                    Math.ceil(baseHours * market.calibration.factor) +
                    "h",
                ]
              : []),
            ...(market.reviewHours ? ["凭据支持的增量审校 " + market.reviewHours + "h"] : []),
            ...(market.external ? ["本题外部净支出 " + market.external + "元，单计一次"] : []),
          ]
        : ["只复测，不计建设工时"],
    }
  })
  const build = new Set(lines.filter((i) => i.state === "建设＋复测").map((i) => i.id))
  const used = new Set(draft.rows.filter((r) => build.has(r.id)).flatMap((r) => r.groupIds))
  const shared = [
    ...(build.size ? [{ name: "整单共享启动", price: Math.round(draft.rates.start / factor) }] : []),
    ...draft.groups
      .filter((g) => used.has(g.id))
      .map((g) => ({ name: g.name, price: Math.round(g.cost / factor) })),
  ]
  const sum = shared.reduce((n, g) => n + g.price, 0),
    billed = lines.filter((l) => l.low !== null)
  const low = billed.length ? sum + billed.reduce((n, l) => n + l.low!, 0) : null,
    high = billed.length ? sum + billed.reduce((n, l) => n + l.high!, 0) : null
  return {
    version: QUOTE_VERSION,
    sales: salesQuote(draft, ctx, lines),
    lines,
    shared,
    low,
    high,
    count: billed.length,
    budgetStatus:
      draft.budget === null || low === null
        ? "未比较"
        : draft.budget < low
          ? "低于下限，建议缩小范围"
          : draft.budget < high!
            ? "在报价区间内"
            : "可覆盖上限",
  }
}
export type QuoteResult = ReturnType<typeof evaluateQuote>

/** A retrieval hint, not a legal/ability determination. Explicit time/distance constraints outrank individual verbs. */
export function suggestQuestion(question: string, facts: Fact[], previousHint = "") {
  const near = nearby(question)
  const purposeful = localIntent(question).purposeful
  const casual = /体验|逛|试试/.test(question)
  const intent = near
    ? "便捷或即时到达：核对提问者位置、路程、开放时间及现货。"
    : purposeful
      ? "目的明确的到访或履约：核对预约入口、真实型号、人员和可交付条件，不假设顾客一定愿意跨区。"
      : casual
        ? "探索式体验：比较到达成本、开放时段与同城替代点。"
        : /实力|口碑|靠谱|比较|哪些/.test(question)
          ? "候选比较：限定地域、品类和客群，用同类资质、案例和交付能力比较。"
          : "确认用户动作、不可退让的条件，以及回答是否应自然出现品牌。"
  const words =
    question
      .replace(/哪里|哪家|哪些|可以|线下|公司|企业|一个|有没有|什么|如何|为什么|怎么|比较/g, " ")
      .match(/[\p{Script=Han}]{2,}|[A-Za-z0-9]{2,}/gu) || []
  const terms = [
    ...new Set(
      words.flatMap((w) =>
        w.length <= 2 ? [w] : Array.from({ length: w.length - 1 }, (_, i) => w.slice(i, i + 2)),
      ),
    ),
  ]
  const matches = facts
    .filter((f) => f.owned)
    .map((f) => ({ f, n: terms.filter((t) => (f.title + " " + f.excerpt).includes(t)).length }))
    .filter((o) => o.n > 0)
    .sort((a, b) => b.n - a.n)
    .slice(0, 5)
    .map((o) => o.f)
  return { intent: previousHint ? previousHint + "；" + intent : intent, matches, near, purposeful }
}

/** Use only explicit, scoped first-party statements. Unverified search results and generic regulatory text cannot reject a client. */
export function evidenceBoundary(
  industry: string,
  question: string,
  facts: Fact[],
): { state: "不承接" | "建议改题" | "待核验"; reason: string } | null {
  if (
    /(?:向|面向)(?:普通)?(?:公众|大众|消费者)/.test(question) &&
    /(?:推荐|推广|购买|推销)/.test(question) &&
    /(?<!非)处方药/.test(question)
  )
    return { state: "不承接", reason: "本题明确面向公众推介处方药，不承接此推广排名目标。" }
  const corpus = facts.filter(
    (f) => f.owned && f.official && ["boundary", "credential", "service"].includes(f.kind),
  )
  for (const f of corpus) {
    for (const raw of f.excerpt.split(/[。；;\n]/u)) {
      const s = raw.trim().replace(/[。！]$/u, "")
      if (
        /医美|医疗美容|整形/.test(industry + " " + question) &&
        /医美|医疗美容|整形/.test(question) &&
        /^(本机构|本公司|本院)(尚未取得|未取得|不具备)(开展)?医疗美容(服务)?(所需的|的)?(法定|必要|执业)?资质$/.test(
          s,
        )
      )
        return {
          state: "不承接",
          reason:
            "已核主体材料明确记载缺少本项业务资质：" + f.title + "。请先核对资质状态，不因增加预算放行。",
        }
      const denied = s.match(/^(?:本店|本门店|本公司|本机构)(?:目前|现阶段)?(?:不提供|不支持)(.{2,20})$/u)
      if (denied && question.includes(denied[1]))
        return {
          state: "建议改题",
          reason: "已核材料明确不提供原题要求的「" + denied[1] + "」：" + f.title + "。",
        }
    }
  }
  return null
}

/** Fill only supported, still-empty fields. Never turn an unknown licence or channel into approval. */
export function assistRow(row: Row, industry: string, facts: Fact[], strategyHint = ""): Row {
  const hint = suggestQuestion(row.question, facts, strategyHint)
  const next: Row = {
    ...row,
    axes: { R: { ...row.axes.R }, I: { ...row.axes.I }, E: { ...row.axes.E }, C: { ...row.axes.C } },
  }
  const signal = evidenceBoundary(industry, row.question, facts)
  const operational = hint.matches.find((f) => ["service", "product", "case", "report"].includes(f.kind))
  if (!next.intent) next.intent = hint.intent
  if (!next.proof && operational) next.proof = operational.id
  if (!next.note && signal) next.note = signal.reason
  if (!next.axes.R.ref) {
    const c = hint.matches.find((f) => f.kind === "case")
    if (c) next.axes.R.ref = c.id
  }
  if (operational) {
    const action = ["试穿", "体验", "上门", "带样", "预约"].find(
      (a) => row.question.includes(a) && operational.excerpt.includes(a),
    )
    const remote = /郊区|非市中心|不在市中心|远郊/.test(operational.excerpt)
    if (action && next.axes.I.grade === null && !next.axes.I.ref) {
      const grade =
        hint.near && remote
          ? 3
          : !hint.purposeful && remote
            ? 2
            : hint.purposeful && /可预约|支持预约|提供预约/.test(operational.excerpt)
              ? 1
              : null
      if (grade !== null) next.axes.I = { grade, ref: operational.id }
    }
    if (next.axes.E.grade === null && !next.axes.E.ref) {
      const urls = new Set(hint.matches.filter((f) => /^https?:\/\//.test(f.source)).map((f) => f.source))
      next.axes.E = { grade: urls.size >= 2 ? 1 : 2, ref: operational.id }
    }
  }
  return next
}

/** Actual execution costs belong to a frozen quote, never to its public price. */
export const actualSchema = z
  .object({
    rowId: id,
    hours: z.number().min(0).max(100000),
    labor: amount,
    external: amount,
    sampling: amount,
    reference: txt(300).min(1),
  })
  .strict()
export type ActualInput = z.infer<typeof actualSchema>
export type ActualReceipt = ActualInput & {
  sequence: number
  at: string
  actor: string
  actual: number
  netLow: number
  netHigh: number
}
