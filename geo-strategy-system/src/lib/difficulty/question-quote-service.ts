import "server-only"
import { type PastCost } from "./quote-market"
import { priceSheet, type PriceBasis } from "./quote-presentation"
import { QUOTE_VERSION } from "./question-quote"
import { diagnosticText } from "./quote-diagnostics"
import { kv } from "@/lib/kv"
import { recoverQuoteSampling } from "@/lib/penetration/quote-sampling"
import { getWorkspaceClientSections } from "@/lib/workspace-store"
import { getPenetrationHistoryRecord, listPenetrationHistoryRecords } from "@/lib/penetration/history-store"
import { hasTeamPermission } from "@/lib/team-permissions"
import type { OperationAccessContext } from "@/lib/team-access"
import { cnDay, digest, projectBaseline, quoteFacts, verifyWindows } from "./question-quote-history"
import {
  evaluateQuote,
  type Baseline,
  type Draft,
  type Fact,
  type QuoteResult,
  type ActualInput,
  type ActualReceipt,
} from "./question-quote"
import type { Client } from "@/types"

export class QuoteError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message)
  }
}
export type QuoteSnapshot = {
  industry?: string
  rateApproval?: { actor: string; rateVersion: string; date: string } | null
  revision: number
  at: string
  actor: string
  subject: string
  clientId: string
  draft: Draft
  result: QuoteResult
  baseline: Baseline | null
  facts: Fact[]
  kbRevision: number
  validUntil?: string
  rateVersion: string
  holds: Record<string, string>
}
export type QuoteDisplay = {revision:number;basis:PriceBasis}
export type Seed = {
  published?:QuoteDisplay|null
  questions: string[]
  hints: Record<string, string>
  industry: string
  brand: string
  facts: Fact[]
  canReview: boolean
  versions: number[]
  latest: QuoteSnapshot | null
  batches: { id: string; label: string }[]
  canEdit: boolean
  canExport: boolean
  canLog: boolean
}
const prefix = (a: OperationAccessContext) => "qquote:v1:" + digest([a.dataOwnerUserId, a.clientId]) + ":"
export const readVersion = (a: OperationAccessContext, n: number) => kv.get<QuoteSnapshot>(prefix(a) + n)
export async function latestQuote(a: OperationAccessContext) {
  let low = 0,
    high = 1
  while (await readVersion(a, high)) {
    low = high
    high *= 2
  }
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2)
    if (await readVersion(a, mid)) low = mid
    else high = mid
  }
  return low ? readVersion(a, low) : null
}
export function internalAccess(a: OperationAccessContext) {
  if (
    a.mode === "client" ||
    !hasTeamPermission(a.permissionKeys, "client", "view") ||
    !hasTeamPermission(a.permissionKeys, "penetration", "view")
  )
    throw new QuoteError("逐题测算含内部材料、费率和检测依据，仅供有相应权限的服务团队使用。", 403)
}
const displayKey=(a:OperationAccessContext)=>prefix(a)+"display"
export const publishedQuote=(a:OperationAccessContext)=>kv.get<QuoteDisplay>(displayKey(a))
export async function customerDisplay(a:OperationAccessContext){
 if(!hasTeamPermission(a.permissionKeys,"client","view") || (a.mode==="team" && !hasTeamPermission(a.permissionKeys,"difficulty","view")))
  throw new QuoteError("没有查看此报价的权限",403)
 const state=await publishedQuote(a)
 if(!state)return {sheet:null}
 const snap=await readVersion(a,state.revision)
 return {sheet:snap?priceSheet(snap,state.basis):null}
}
// Saving or exporting a quote never publishes it. Only a team member with both write and export permission may release it.
export async function releaseQuote(a:OperationAccessContext,revision:number,basis:PriceBasis){
 internalAccess(a)
 if(!hasTeamPermission(a.permissionKeys,"difficulty","execute") || !hasTeamPermission(a.permissionKeys,"difficulty","export"))
  throw new QuoteError("没有展示报价的权限",403)
 if(!revision){await kv.del(displayKey(a));return {published:null}}
 const snap=await latestQuote(a)
 if(!snap||snap.revision!==revision)throw new QuoteError("报价已更新，请载入最新版。",409)
 const sheet=priceSheet(snap,basis)
 if(!sheet.rows.length||sheet.historic)throw new QuoteError("请先保存有效报价。",422)
 const published={revision,basis}
 await kv.set(displayKey(a),published)
 return {published}
}
export const canReview = (a: OperationAccessContext) =>
  a.mode === "personal" || hasTeamPermission(a.permissionKeys, "difficulty", "manage")
async function context(a: OperationAccessContext) {
  const wantKeywords = hasTeamPermission(a.permissionKeys, "keyword", "view")
  const rec = await getWorkspaceClientSections(
    a.dataOwnerUserId,
    a.clientId,
    wantKeywords ? ["knowledgeBase", "keywordStrategy", "difficulty"] : ["knowledgeBase", "difficulty"],
  )
  if (!rec) throw new QuoteError("客户不存在或未授权", 404)
  const c = {
    ...rec.sections.core,
    ...rec.sections.knowledgeBase,
    ...rec.sections.keywordStrategy,
    ...rec.sections.difficulty,
    id: a.clientId,
  } as Client
  return { c, facts: quoteFacts(c) }
}
async function loadBaseline(a: OperationAccessContext, c: Client, id: string) {
  const record = await getPenetrationHistoryRecord(a.dataOwnerUserId, id)
  if (!record || record.clientId !== a.clientId || record.request.clientId !== a.clientId)
    throw new QuoteError("本客户无此检测批次", 404)
  if (!record.request.quoteSampling && record.source === "job" && record.operation === "replace") {
    const recovered = await recoverQuoteSampling(id, a.dataOwnerUserId, a.clientId)
    if (recovered)
      return projectBaseline({ ...record, request: { ...record.request, quoteSampling: recovered } }, c)
  }
  return projectBaseline(record, c)
}
export async function seedQuote(a: OperationAccessContext): Promise<Seed> {
  const [{ c, facts }, latest, batches] = await Promise.all([
    context(a),
    latestQuote(a),
    listPenetrationHistoryRecords(a.dataOwnerUserId, {
      clientId: a.clientId,
      operation: "replace",
      source: "job",
      status: "succeeded",
      pageSize: 50,
    }),
  ])
  const strategy = c.keywordStrategy?.questions || []
  return {
    industry: c.industry,
    brand: c.ourBrand || c.name,
    questions: [...new Set([...(c.questions || []), ...strategy.map((q) => q.question)])].filter(Boolean),
    hints: Object.fromEntries(
      strategy.map((q) => [
        q.question,
        [q.intent, q.decisionDimension, q.matched_advantage].filter(Boolean).join("；"),
      ]),
    ),
    facts,
    canReview: canReview(a),
    published:await publishedQuote(a),
    canEdit: hasTeamPermission(a.permissionKeys, "difficulty", "execute"),
    canExport: hasTeamPermission(a.permissionKeys, "difficulty", "export"),
    canLog: hasTeamPermission(a.permissionKeys, "difficulty", "edit"),
    latest,
    versions: Array.from({ length: Math.min(30, latest?.revision || 0) }, (_, i) => latest!.revision - i),
    batches: batches.items.map((b) => ({
      id: b.id,
      label:
        cnDay(b.completedAt || b.createdAt) +
        " · " +
        b.summary.questionCount +
        " 题 · " +
        b.summary.modelCount +
        " 模型 · " +
        b.id.slice(-8),
    })),
  }
}
export async function prepareQuote(a: OperationAccessContext, draft: Draft, prior: QuoteSnapshot | null) {
  const { c, facts } = await context(a),
    baseline = draft.baselineId ? await loadBaseline(a, c, draft.baselineId) : null
  const byId = new Map(prior?.draft.rows.map((r) => [r.id, r]))
  if (
    draft.rows.some(
      (r) =>
        byId.has(r.id) &&
        (byId.get(r.id)!.question !== r.question || byId.get(r.id)!.parentId !== r.parentId),
    )
  )
    throw new QuoteError("原题版本不能覆盖；请从原题创建替代题。")
  const holds = new Map(Object.entries(prior?.holds || {}))
  // Trace the full parent chain independently of array order; the original question remains auditable.
  const risk = new Set(
    [...(prior?.draft.rows || []), ...draft.rows].filter((r) => r.sensitive).map((r) => r.question),
  )
  const current = new Map(draft.rows.map((r) => [r.id, r]))
  for (const r of draft.rows) {
    let cur: typeof r | undefined = r
    const seen = new Set<string>()
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id)
      if (risk.has(cur.question)) r.sensitive = true
      const source = facts.find((f) => cur && f.id === cur.proof)
      const explicit =
        cur.qualification === "missing" || cur.promotion === "prohibited" || cur.fit === "impossible"
      if (!holds.has(r.question) && (holds.has(cur.question) || explicit))
        holds.set(r.question, holds.get(cur.question) || (source ? source.id + "@" + source.stamp : "-"))
      cur = current.get(cur.parentId)
    }
  }
  const rateVersion = digest(draft.rates).slice(0, 16)
  const rateApproval =
    !draft.rates.confirmed || !draft.rates.costReference || !draft.rates.checkedOn
      ? null
      : canReview(a)
        ? { actor: a.actorUserId, rateVersion, date: cnDay() }
        : prior?.rateApproval?.rateVersion === rateVersion
          ? prior.rateApproval
          : null
  const selected = [...new Set(draft.rows.flatMap((r) => r.market?.batchIds || []))]
  if (selected.length > 6) throw new QuoteError("整单最多联查6个竞争批次。")
  const competitionRuns = await Promise.all(selected.map((id) => loadBaseline(a, c, id)))
  const industry = (c.difficultyAssessments || [])
    .filter((x) => (x.mode || x.result.mode) === "industry" && x.industry === c.industry)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
  const industryBrief = industry
    ? {
        id: industry.id,
        date: industry.createdAt.slice(0, 10),
        summary: industry.result.summary.slice(0, 240),
      }
    : undefined
  const costHistory =
    baseline && prior ? await collectCalibrations(a, draft, baseline, c, prior.revision) : {}
  const result = evaluateQuote(draft, {
    ownLabels: [c.name, c.ourBrand || "", ...(c.brandAliases || [])].filter(Boolean),
    competitionRuns,
    costHistory,
    industryBrief,
    industry: c.industry,
    facts,
    baseline,
    canReview: canReview(a),
    today: cnDay(),
    rateApproved: !!rateApproval,
    holds: Object.fromEntries(holds),
  })
  for (const l of result.lines) {
    const row = draft.rows.find((r) => r.id === l.id)!,
      f = facts.find((x) => x.id === row.proof)
    if (l.state === "不承接" || l.state === "建议改题") holds.set(l.question, f ? f.id + "@" + f.stamp : "-")
    else if (l.low !== null) holds.delete(l.question)
  }
  const refs = new Set(
    draft.rows.flatMap((r) => [
      r.proof,
      r.market?.costRef,
      r.market?.inventoryRef,
      r.comparison?.ourRef,
      ...(r.comparison?.peers.map((p) => p.ref) || []),
      r.permit?.channelRef,
      r.onsite?.reachRef,
      r.onsite?.siteRef,
      r.onsite?.serviceRef,
      ...Object.values(r.axes).map((d) => d.ref),
    ]),
  )
  const slim = baseline
    ? {
        ...baseline,
        stats: Object.fromEntries(
          draft.rows
            .filter((r) => Object.hasOwn(baseline.stats, r.question))
            .map((r) => [r.question, baseline.stats[r.question]]),
        ),
      }
    : null
  return {
    revision: (prior?.revision || 0) + 1,
    actor: a.actorUserId,
    at: new Date().toISOString(),
    industry: c.industry,
    subject: c.ourBrand || c.name,
    clientId: c.id,
    draft,
    result,
    baseline: slim,
    facts: facts.filter((f) => refs.has(f.id)),
    kbRevision: c.knowledgeBase?.revision || 0,
    validUntil: [
      cnDay(Date.now() + (draft.validDays ?? 30) * 86400000),
      ...draft.rows.flatMap((r, i) =>
        result.lines[i].low !== null && r.permit?.until ? [r.permit.until] : [],
      ),
    ].sort()[0],
    rateVersion,
    rateApproval,
    holds: Object.fromEntries(holds),
  } satisfies QuoteSnapshot
}
export async function appendQuote(a: OperationAccessContext, s: QuoteSnapshot) {
  // Immutable consecutive keys; simultaneous saves cannot overwrite each other.
  if (!(await kv.set(prefix(a) + s.revision, s, { nx: true })))
    throw new QuoteError("报价出现新版本，请重新载入后核对。", 409)
}
export async function priceQuote(a: OperationAccessContext, draft: Draft, expected: number, save: boolean) {
  const prior = await latestQuote(a)
  if ((prior?.revision || 0) !== expected) throw new QuoteError("报价版本已变化，请重新载入。", 409)
  const s = await prepareQuote(a, draft, prior)
  if (save) {
    if (!draft.rows.length) throw new QuoteError("请至少添加一道疑问句")
    if (s.result.count > 0 && draft.dates[0] <= cnDay())
      throw new QuoteError("有价格的版本须事先约定未来的验收日期；不能倒填窗口。")
    await appendQuote(a, s)
  }
  return s
}
export async function checkQuote(a: OperationAccessContext, s: QuoteSnapshot) {
  if (!s.result.sales) throw new QuoteError("历史版本未核验新版正式门槛，请创建新版本。")
  if (!s.baseline?.protocol) throw new QuoteError("本版尚无有效基线")
  const { c } = await context(a),
    runs: Baseline[] = []
  const dates = new Set(s.draft.dates.filter((d) => d <= cnDay()))
  if (dates.size) {
    for (let page = 1; page <= 30; page++) {
      const list = await listPenetrationHistoryRecords(a.dataOwnerUserId, {
        clientId: a.clientId,
        source: "job",
        operation: "replace",
        pageSize: 50,
        page,
      })
      for (const b of list.items.filter(
        (x) => dates.has(cnDay(x.completedAt || x.createdAt)) && x.id !== s.baseline!.id,
      )) {
        const projected = await loadBaseline(a, c, b.id)
        if (!projected.reason && cnDay(b.createdAt) === projected.at) runs.push(projected)
      }
      if (!list.hasMore || list.items.every((x) => cnDay(x.completedAt || x.createdAt) < s.draft.dates[0]))
        break
      if (page === 30) throw new QuoteError("历史范围过大，无法确认完整性，不能自动判达标。")
    }
  }
  return verifyWindows(s.draft, s.result, s.baseline, runs)
}
export function publicCsv(s: QuoteSnapshot) {
  const safe = (x: unknown) => {
    let v = String(x ?? "")
    if (/^[\s]*[=+@-]|^[\t\r\n]/.test(v)) v = "'" + v
    return '"' + v.replaceAll('"', '""') + '"'
  }
  const r = s.result,
    b = s.baseline
  const rows: unknown[][] = [
    [
      "逐题目标与报价",
      s.subject,
      s.revision ? "版本 " + s.revision : "离线预览（未保存）",
      s.draft.rates.confirmed ? "已确认费率测算" : "试算：费率未确认",
      "人民币 / 未税 / 非排名保证",
      "报价有效至",
      s.validUntil || "未记录",
    ],
    [
      "基线批号",
      b?.id || "无可用正式基线",
      "提问位置",
      b?.location,
      "检测模型",
      b?.models.join(" / "),
      "每模型样本",
      b?.quota,
    ],
    [
      "原题",
      "基线提及/有效",
      "本题名次",
      "合同目标",
      "预定日期（北京时间）",
      "处理结论",
      "建设分",
      "下限（元）",
      "上限（元）",
      "工作明细或补件说明",
    ],
  ]
  if (r.sales) {
    rows[0][3] = r.sales.pilotCount
      ? "含条件试点预算（不作正式签约合计）"
      : r.sales.formalCount
        ? "正式执行价"
        : "待补件／不承接：未报价"
    if (r.version !== QUOTE_VERSION) rows[0].push("历史规则冻结，仅作原版回看，不作本版新签依据。")
    rows[1][2] = "请求位置（非生效证明）"
    rows[2][3] = "原定目标（试点仅交付所列工作）"
    rows[2].push(
      "销售结论",
      "单做下限",
      "单做上限",
      "组合分摊下限",
      "组合分摊上限",
      "本价交付范围",
      "补件责任与签约条件",
      "本题计价工作",
      "地区取样凭据",
      "现实与 AI 分列",
      "目标差距与下一步",
      "同题竞争与计费依据",
    )
  } else rows[0].push("历史 v1 留档，未通过新版门槛，不作新签约依据")
  for (const [i, l] of r.lines.entries()) {
    const st = b?.stats[l.question]
    rows.push([
      l.question,
      st ? st.mentions + "/" + st.answers : "待测",
      st ? (st.rank ?? "未上榜") : "—",
      l.goal,
      s.draft.dates.slice(0, s.draft.rows[i].goal.rounds).join(" / "),
      l.state,
      l.score,
      l.low,
      l.high,
      l.work.length ? l.work.join("；") : l.reason,
      ...(r.sales
        ? [
            r.sales.lines[i].tier,
            r.sales.lines[i].soloLow,
            r.sales.lines[i].soloHigh,
            r.sales.lines[i].bundleLow,
            r.sales.lines[i].bundleHigh,
            r.sales.lines[i].scope,
            r.sales.lines[i].missing.join("；"),
            r.sales.lines[i].work.join("；"),
            st?.geoVerified ? "同地区出站已核" : "未核/无定位",
            r.sales.lines[i].comparison,
            diagnosticText(l.diagnosis),
            l.market?.publicText,
          ]
        : []),
    ])
  }
  for (const g of r.shared)
    rows.push(["共享：" + g.name, "", "", "", "", "", "", g.price, g.price, "仅计一次"])
  rows.push([
    r.sales ? "正式可执行子集单独成单合计" : "组合合计",
    "",
    "",
    "",
    "",
    r.count + " 题可计价",
    "",
    r.low,
    r.high,
    "空白不代表零元承诺；覆盖不代表正面推荐。",
  ])
  if (r.sales)
    for (const g of r.sales.sharedItems || [])
      rows.push([
        "已分摊，不另加：" + g.name,
        "",
        "",
        "",
        "",
        g.count + " 题共用",
        "",
        "",
        "",
        "含在组合价内：" + g.price + " 元",
      ])
  if (r.sales?.pilotCount)
    rows.push([
      "试点预算前提",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "须先核实履约、渠道授权和取样条件，再确认启动；本预算不是签约执行价，不保证入榜。",
    ])
  if (r.sales)
    rows.push([
      r.sales.pilotCount ? "所选可报价项组合（含试点预算，非正式执行总价）" : "所选可报价项组合",
      "",
      "",
      "",
      "",
      r.sales.formalCount + " 题正式／" + r.sales.pilotCount + " 题预算；共用费已分摊，勿重复相加",
      "",
      r.sales.low,
      r.sales.high,
      "未税；未报价行不在合计中。",
    ])
  return "\uFEFF" + rows.map((row) => row.map(safe).join(",")).join("\r\n")
}

const actualPrefix = (a: OperationAccessContext, s: QuoteSnapshot, rowId: string) =>
  prefix(a) + "actual:" + s.revision + ":" + digest(rowId) + ":"
export async function lastActual(a: OperationAccessContext, s: QuoteSnapshot, rowId: string) {
  const k = actualPrefix(a, s, rowId)
  let low = 0,
    high = 1
  while (await kv.get(k + high)) {
    low = high
    high *= 2
  }
  while (high - low > 1) {
    const n = Math.floor((low + high) / 2)
    if (await kv.get(k + n)) low = n
    else high = n
  }
  return low ? kv.get<ActualReceipt>(k + low) : null
}
export async function recordActual(
  a: OperationAccessContext,
  s: QuoteSnapshot,
  expected: number,
  v: ActualInput,
) {
  const l = s.result.lines.find((l) => l.id === v.rowId),
    row = s.draft.rows.find((r) => r.id === v.rowId)
  const project = v.rowId === "@shared"
  if (project ? !s.result.count : !l || !row || l.low === null)
    throw new QuoteError("只能给纳入的工作项回填成本。")
  if (((await lastActual(a, s, v.rowId))?.sequence ?? 0) !== expected)
    throw new QuoteError("已有新成本记录，请重新加载。", 409)
  const rates = s.draft.rates,
    groups = new Set(
      s.draft.rows.filter((_, i) => s.result.lines[i].state === "建设＋复测").flatMap((r) => r.groupIds),
    )
  const shared =
    (s.result.lines.some((x) => x.state === "建设＋复测") ? rates.start : 0) +
    s.draft.groups.filter((g) => groups.has(g.id)).reduce((a, g) => a + g.cost, 0)
  const base = project
    ? shared
    : l!.hours! * rates.hour + l!.samples! * rates.sample + (l!.hours ? row!.external : 0)
  const upper = project
    ? base
    : base + (l!.hours! * rates.hour * (row!.confidence === "high" ? rates.high : rates.medium)) / 100
  const rec: ActualReceipt = {
    ...v,
    at: new Date().toISOString(),
    actor: a.actorUserId,
    sequence: expected + 1,
    actual: Math.round((v.labor + v.external + v.sampling) * 100) / 100,
    netLow: base,
    netHigh: upper,
  }
  if (!(await kv.set(actualPrefix(a, s, v.rowId) + rec.sequence, rec, { nx: true })))
    throw new QuoteError("成本记录冲突，请重新加载。", 409)
  return rec
}

// New versions only. The client cannot supply historical cost or a successful acceptance result.
async function collectCalibrations(
  a: OperationAccessContext,
  d: Draft,
  base: Baseline,
  client: Client,
  latest: number,
) {
  const out: Record<string, PastCost[]> = Object.create(null)
  const rows = d.rows.filter((r) => r.market && r.market.calibration !== "off")
  if (!rows.length || !base.protocol) return out
  const fetched = new Map<string, Promise<Baseline>>()
  const sig = (r: Draft["rows"][number]) =>
    JSON.stringify([
      r.goal.kind,
      r.goal.rank,
      r.goal.percent,
      r.goal.rounds,
      Object.entries(r.goal.modelFloors || {}).sort(),
      r.fit,
      r.confidence,
      ...Object.values(r.axes).map((x) => x.grade),
      r.market?.reviewHours || 0,
      r.external,
    ])
  const cadence = (v: Draft, r: Draft["rows"][number], b: Baseline) =>
    v.dates
      .slice(0, r.goal.rounds)
      .map((t) => Date.parse(t) - Date.parse(b.at))
      .join(",")
  for (let rev = latest; rev > Math.max(0, latest - 12); rev--) {
    const old = await readVersion(a, rev)
    if (
      !old ||
      old.industry !== client.industry ||
      old.result.version !== QUOTE_VERSION ||
      !old.baseline ||
      old.baseline.protocol !== base.protocol ||
      old.baseline.id === base.id
    )
      continue
    let verification: Awaited<ReturnType<typeof checkQuote>> | undefined
    for (const row of rows) {
      const i = old.draft.rows.findIndex((v) => v.question === row.question && sig(v) === sig(row))
      if (i < 0) continue
      const line = old.result.lines[i],
        or = old.draft.rows[i],
        lastDate = old.draft.dates[or.goal.rounds - 1]
      if (
        (or.market?.reviewHours || 0) > 0 ||
        !old.at ||
        cnDay(old.at) >= old.draft.dates[0] ||
        cnDay(old.at) < old.baseline.at ||
        !lastDate ||
        lastDate >= base.at ||
        cadence(d, row, base) !== cadence(old.draft, or, old.baseline) ||
        line.state !== "建设＋复测" ||
        !line.hours ||
        !old.rateApproval ||
        line.market?.calibration.factor !== 1
      )
        continue
      const receipt = await lastActual(a, old, or.id)
      if (!receipt || receipt.hours <= 0 || !receipt.reference.trim()) continue
      verification ??= await checkQuote(a, old)
      const v = verification[i]
      if (
        !v ||
        v.windows.length !== or.goal.rounds ||
        !v.windows.every((w) => w.batch && (w.status === "达标" || w.status === "未达标"))
      )
        continue
      const proofs = [
        old.baseline,
        ...(await Promise.all(
          v.windows.map((w) => {
            let p = fetched.get(w.batch)
            if (!p) {
              p = loadBaseline(a, client, w.batch)
              fetched.set(w.batch, p)
            }
            return p
          }),
        )),
      ]
      if (proofs.some((run) => !run.stats[row.question]?.transportRefs?.length)) continue
      const isolationRefs = proofs.flatMap((run) => run.stats[row.question].transportRefs!)
      const current = new Set(base.stats[row.question]?.transportRefs || [])
      if (new Set(isolationRefs).size !== isolationRefs.length || isolationRefs.some((x) => current.has(x)))
        continue
      ;(out[row.question] ||= []).push({
        rev,
        isolationRefs,
        ticket: receipt.reference,
        baseline: old.baseline.id,
        batches: v.windows.map((w) => w.batch),
        forecastHours: line.hours,
        hours: receipt.hours,
        actual: receipt.actual,
        netLow: receipt.netLow,
        netHigh: receipt.netHigh,
        labor: receipt.labor,
        met: v.status === "达标",
      })
    }
  }
  return out
}
