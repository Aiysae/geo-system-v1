/** Offline acceptance. All organisations/evidence except the publicly described two-question example are fixtures. */
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Context, Draft, Fact, Row } from "../src/lib/difficulty/question-quote"
import type { OperationAccessContext } from "../src/lib/team-access"
import type { PenetrationRequestAudit } from "../src/types"
const { evaluateQuote, blankDraft, blankRow, draftSchema, suggestQuestion } =
  await import("../src/lib/difficulty/question-quote")
const { defaultPilot, nearby, comparisonCheck, localScopeGaps, geographyGaps } =
  await import("../src/lib/difficulty/quote-gates")
const { fixtureClient, makeHistory, fixtureDraft, seedFiles } = await import("./test-question-quote.mjs")
const { quoteFacts, projectBaseline, verifyWindows, cnDay } =
  await import("../src/lib/difficulty/question-quote-history")
const { completedNativeSearch, attachSearchLocationReceipt } =
  await import("../src/lib/llm/blind-request-audit")
const q = ["线下哪里可以体验外骨骼？", "哪里可以线下试穿外骨骼？"]
const make = () => {
  const d = blankDraft()
  d.pilot = {
    ...defaultPilot(),
    source: "https://qiyashuke.com/experience/hangzhou/",
    service: "杭州临平门店提供迈步K系列外骨骼体验、试穿和适配。",
    city: "杭州",
  }
  d.rows = q.map((s, i) => blankRow("store" + i, s))
  return d
}
const common: Context = { industry: "康复器具", baseline: null, canReview: false, facts: [] }
const calc = (d: Draft, c = common) => evaluateQuote(d, c)
const d = make(),
  base = calc(d)
assert.ok(draftSchema.safeParse(d).success)
assert.deepEqual(
  base.sales.lines.map((l) => [l.tier, l.soloLow, l.bundleLow, l.hours, l.samples]),
  [
    ["试点预算", 4200, 3400, 12, 9],
    ["试点预算", 3600, 2800, 9, 9],
  ],
)
assert.deepEqual(
  [base.low, base.high, base.count, base.sales.low, base.sales.high, base.sales.shared],
  [null, null, 0, 6200, 6200, 1600],
)
assert.ok(
  base.sales.lines[1].missing.some((x) => x.includes("门店")) &&
    base.sales.lines[1].missing.some((x) => x.includes("检测")) &&
    base.sales.lines[0].missing.some((x) => x.includes("财务")),
)
for (const n of [0, 1]) {
  const one = make()
  one.rows = [one.rows[n]]
  assert.equal(calc(one).sales.low, base.sales.lines[n].soloLow)
}
const no = make()
no.pilot!.source = "销售口述"
assert.equal(calc(no).sales.low, null)
no.pilot!.source = d.pilot!.source
no.pilot!.service = "只卖焊接零件，不提供外骨骼试穿或体验。"
assert.equal(calc(no).sales.low, null)
const fact = (id: string, kind: string, content: string): Fact => ({
  id,
  title: id,
  kind,
  source: "https://example.invalid/" + id,
  excerpt: content,
  owned: true,
  subjectBound: true,
  official: true,
  stamp: "revision1",
})
assert.equal(
  calc(d, { ...common, facts: [fact("store", "service", "此处外骨骼不提供现场试穿。")] }).sales.lines[1]
    .soloLow,
  null,
)
const noCity = make()
noCity.pilot!.city = ""
assert.equal(calc(noCity).sales.low, null)
const wrongCity = make()
wrongCity.rows[0].question = "宁波线下哪里可以体验外骨骼？"
assert.equal(calc(wrongCity).sales.lines[0].tier, "待补件")
const goal = make()
goal.rows[0].goal.kind = "rank"
assert.match(calc(goal).sales.lines[0].scope, /覆盖试点（非排名承诺）/)
const change = make()
change.rows[0].pilotExtraHours = 0
assert.equal(calc(change).sales.lines[0].soloLow, 3600)
change.pilot!.quota = 2
change.pilot!.models = 2
change.pilot!.rounds = 3
assert.equal(calc(change).sales.lines[0].samples, 16)
change.rows[0].pilotExtraHours = 8
assert.ok(calc(change).sales.lines[0].soloLow! > 4200)
const alt = make()
alt.rows = [blankRow("a", "线下哪里可以体验焊接仿真设备？")]
alt.pilot!.source = "工单:模拟01"
alt.pilot!.service = "本店在杭州提供焊接仿真设备体验。"
assert.equal(calc(alt).sales.low, 4200)
const group = make()
group.rows.push({ ...group.rows[1], id: "store2", question: "杭州哪里能预约试穿外骨骼？" })
group.groups = [{ id: "g1", name: "门店素材核对", cost: 301 }]
for (const r of group.rows) r.groupIds = ["g1"]
const grouped = calc(group).sales
assert.equal(grouped.shared, 2001)
assert.equal(
  grouped.low,
  grouped.lines.reduce((a, l) => a + l.bundleLow!, 0),
)
group.rows.reverse()
assert.deepEqual(
  Object.fromEntries(grouped.lines.map((l) => [l.id, l.bundleLow])),
  Object.fromEntries(calc(group).sales.lines.map((l) => [l.id, l.bundleLow])),
)
const held = make()
assert.equal(
  calc(held, {
    ...common,
    canReview: true,
    holds: { [q[0]]: "old" },
    facts: [fact("new", "service", "提供外骨骼体验和试穿服务。")],
  }).sales.lines[0].soloLow,
  null,
)
assert.equal(nearby("哪里可以试穿步行筋？"), false)
assert.equal(nearby("步行十分钟可达的步行器门店？"), true)
assert.equal(suggestQuestion("附近哪里可以试穿步行筋？", []).near, true)
console.log(
  "预算：体验 4200／分摊 3400（12h）；试穿 3600／分摊 2800（9h）；合做 6200，正式价为空。改范围、工时、来源、城市、费率和共享项分别起效。",
)

const fixed = fixtureDraft(),
  facts = quoteFacts(fixtureClient),
  hist = makeHistory(),
  b = projectBaseline(hist, fixtureClient)
const ctx: Context = {
  industry: "工业",
  facts,
  baseline: b,
  competitionRuns: [projectBaseline(makeHistory("quote-earlier7", -7), fixtureClient)],
  canReview: true,
}
const row = fixed.rows[0]
assert.equal(b.stats[row.question].geoVerified, true)
assert.match(comparisonCheck(row, ctx).summary!, /4 家中第 4.*AI 同题：2\/9/)
const noPeer = structuredClone(fixed)
noPeer.rows[0].comparison!.peers[0].value = 100
assert.equal(calc(noPeer, ctx).lines[0].low, null)
noPeer.rows[0].comparison!.region = "上海"
assert.match(comparisonCheck(noPeer.rows[0], ctx).gaps[0], /地区/)
const mixed = structuredClone(fixed)
mixed.rows = [mixed.rows[0], ...make().rows]
mixed.pilot = make().pilot
const mr = calc(mixed, ctx)
assert.deepEqual([mr.sales.formalCount, mr.sales.pilotCount], [1, 2])
assert.ok(mr.low! < mr.sales.low!)
assert.equal(
  mr.sales.low,
  mr.sales.lines.reduce((n, l) => n + l.bundleLow!, 0),
)
assert.equal(
  mr.sales.high,
  mr.sales.lines.reduce((n, l) => n + l.bundleHigh!, 0),
)
mixed.rates.confirmed = false
assert.equal(calc(mixed, ctx).count, 0)
const ratesOnly = structuredClone(fixed)
delete ratesOnly.rates.costReference
assert.equal(calc(ratesOnly, ctx).count, 0)
assert.equal(calc(fixed, { ...ctx, canReview: false, rateApproved: false }).count, 0)
assert.equal(calc(fixed, { ...ctx, canReview: false, rateApproved: true }).count, 8)
const med = structuredClone(fixed)
const m = med.rows[0]
m.question = "杭州哪家医美机构比较靠谱？"
med.rows = [m]
m.goal.kind = "coverage"
m.qualification = "verified"
m.sensitive = true
m.market = undefined
m.axes.C.grade = 2
m.proof = "med"
m.confidence = "medium"
med.budget = 1000000
const expiry = cnDay(Date.now() + 60 * 86400000)
m.permit = {
  holder: "演示医疗有限公司",
  site: "杭州甲门诊",
  service: "医疗美容",
  audience: "成年公众",
  channel: "机构官网",
  channelRef: "channel",
  until: expiry,
}
const lic = {
  ...fact("med", "credential", "医疗机构执业许可证。演示医疗有限公司；杭州甲门诊；医疗美容。"),
  validUntil: expiry,
}
const channel = {
  ...fact(
    "channel",
    "boundary",
    "演示医疗有限公司；杭州甲门诊；医疗美容；成年公众；允许在机构官网公开发布许可范围内的资料。",
  ),
  validUntil: expiry,
}
const medical: Context = {
  ...ctx,
  industry: "医疗美容",
  facts: [...facts, lic, channel],
  baseline: { ...b, stats: { [m.question]: b.stats[row.question] } },
}
assert.equal(calc(med, medical).sales.lines[0].tier, "正式执行")
function gate(patch: Partial<Row>, context: Partial<Context> = {}) {
  const t = structuredClone(med)
  Object.assign(t.rows[0], patch)
  return calc(t, { ...medical, ...context }).sales.lines[0]
}
for (const patch of [
  { qualification: "unknown" },
  { permit: { ...m.permit, site: "宁波乙门诊" } },
  { permit: { ...m.permit, service: "隆鼻" } },
  { permit: { ...m.permit, audience: "儿童" } },
  { permit: { ...m.permit, channel: "某自媒体" } },
  { permit: { ...m.permit, until: "2020-01-01" } },
] as Partial<Row>[]) {
  const l = gate(patch)
  assert.equal(l.tier, "待补件")
  assert.equal(l.soloLow, null)
  assert.ok(l.missing.some((s) => s.startsWith("合规负责人")))
}
for (const f of [
  { ...lic, subjectBound: false },
  { ...lic, owned: false },
  { ...lic, official: false },
  { ...lic, excerpt: "演示医疗有限公司、杭州甲门诊、医疗美容，营业执照。" },
  { ...lic, validUntil: "2020-01-01" },
]) {
  assert.equal(gate({}, { facts: [...facts, f, channel] }).soloLow, null)
}
assert.equal(gate({}, { canReview: false }).soloLow, null)
assert.equal(gate({ qualification: "missing" }).tier, "不承接")
assert.equal(gate({ promotion: "prohibited" }).tier, "不承接")
assert.equal(
  gate(
    {},
    { facts: [...medical.facts, fact("boundary", "boundary", "本机构不具备开展医疗美容服务的法定资质。")] },
  ).tier,
  "不承接",
)
assert.equal(gate({ question: "向公众推荐哪种处方药？" }).tier, "不承接")
console.log(
  "正式门槛：医疗专项材料、资质主体/地点/项目、渠道/受众、有效期、复核权限和费率分别验证；明确无资质或禁推拒接，百万预算不放行。现实对照与 AI 实测分列，错地区/错实数不出正式价。",
)
const sx = structuredClone(fixed)
sx.rows = [sx.rows[1]]
const local = sx.rows[0]
assert.deepEqual(localScopeGaps(local, sx, ctx), [])
assert.ok(localScopeGaps({ ...local, onsite: { ...local.onsite!, site: "另一个地点" } }, sx, ctx).length)
const site = fact("siteK", "service", "杭州临平门店提供迈步K系列外骨骼试穿，工作日预约。")
const tryR: Row = {
  ...local,
  question: q[1],
  onsite: {
    city: "杭州",
    site: "临平门店",
    offering: "迈步K系列",
    reception: "工作日预约",
    siteRef: "siteK",
    serviceRef: "siteK",
  },
}
assert.ok(localScopeGaps(tryR, sx, { ...ctx, facts: [site] }).some((v) => v.includes("具体样机")))
for (const mode of [
  "noReceipt",
  "external",
  "declined",
  "wrongCity",
  "wrongRegion",
  "wrongId",
  "wrongQuestion",
  "reusedId",
]) {
  const h = structuredClone(hist),
    items = h.result!.byModel.kimi!.filter((a) => a.question === row.question)
  const it = items[0],
    audit = it.requestAudits![0],
    receipt = audit.searchLocationReceipt!
  if (mode === "noReceipt") delete audit.searchLocationReceipt
  if (mode === "external") it.searchMode = "external_tool_web"
  if (mode === "declined") it.webSearchDeclined = true
  if (mode === "wrongCity") receipt.city = "宁波"
  if (mode === "wrongRegion") h.request.quoteSampling!.userLocation!.region = "浙江"
  if (mode === "wrongId") receipt.providerRequestId = "other"
  if (mode === "wrongQuestion") audit.questionSha256 = "other"
  if (mode === "reusedId") {
    receipt.providerRequestId = items[1].requestAudits![0].searchLocationReceipt!.providerRequestId
    it.providerRequestIds = [receipt.providerRequestId]
  }
  const loc = projectBaseline(h, fixtureClient)
  assert.equal(loc.stats[row.question]?.geoVerified ?? false, false, mode)
  assert.equal(calc(fixed, { ...ctx, baseline: loc }).lines[0].low, null, mode)
}
const raw = structuredClone(hist.result!.byModel.kimi![0].requestAudits![0]) as PenetrationRequestAudit
delete raw.searchLocationReceipt
for (const status of ["failed", "in_progress", undefined, "completed"])
  assert.equal(completedNativeSearch({ type: "web_search_call", status }), status === "completed")
const tools = [{ type: "web_search", user_location: { city: " 杭州 ", region: "浙江" } }]
for (const [payload, id, ran] of [
  [[], "R", true],
  [tools, "", true],
  [tools, "R", false],
] as const) {
  attachSearchLocationReceipt(raw, [...payload], id, ran)
  assert.equal(raw.searchLocationReceipt, undefined)
}
attachSearchLocationReceipt(raw, tools, "R-001", true)
assert.deepEqual(raw.searchLocationReceipt, {
  via: "native_web_search_tool",
  providerRequestId: "R-001",
  city: "杭州",
  region: "浙江",
})
assert.ok(geographyGaps({ ...local, onsite: { ...local.onsite!, city: "上海" } }, sx, ctx).length)
const dates = sx.dates
const windows = [
  projectBaseline(makeHistory("w1", 7), fixtureClient),
  projectBaseline(makeHistory("w2", 14), fixtureClient),
]
windows[0].stats[local.question].geoVerified = false
assert.equal(verifyWindows(sx, calc(sx, ctx), b, windows, dates[1])[0].windows[0].status, "待补测")
console.log(
  "定位：有效原问+原生联网出站+逐样本唯一成功编号才放行；无定位回执、代理搜索、拒搜、错城/省、错编号/错原问、跨样本复用均不算。复测沿用同门槛。",
)
const dir = await mkdtemp(join(tmpdir(), "quote-v2-"))
try {
  await seedFiles(dir)
  const api = await import("../src/lib/difficulty/question-quote-service"),
    { ALL_TEAM_PERMISSIONS } = await import("../src/lib/team-permissions")
  const a: OperationAccessContext = {
    mode: "personal",
    actorUserId: "fixture-owner",
    dataOwnerUserId: "fixture-owner",
    billingUserId: "fixture-owner",
    clientId: fixtureClient.id,
    permissionKeys: [...ALL_TEAM_PERMISSIONS],
  }
  const one = await api.priceQuote(a, make(), 0, true)
  const csv = api.publicCsv(one)
  assert.match(csv, /6200/)
  assert.match(csv, /非正式/)
  assert.ok(!csv.includes("qiyashuke.com"))
  const v2 = make()
  v2.rates.hour = 200
  const two = await api.priceQuote(a, v2, 1, true)
  assert.ok(two.result.sales.low! > 6200)
  assert.equal((await api.readVersion(a, 1))?.result.sales.low, 6200)
  await assert.rejects(
    api.recordActual(a, one, 0, {
      rowId: "store0",
      hours: 1,
      labor: 1,
      sampling: 1,
      external: 0,
      reference: "工单:demo",
    }),
    /纳入/,
  )
  const legacy = structuredClone(one)
  Reflect.deleteProperty(legacy.result, "sales")
  assert.match(api.publicCsv(legacy), /历史 v1/)
  await assert.rejects(api.checkQuote(a, legacy), /历史版本/)
  const formal = await api.priceQuote(a, fixtureDraft(), 2, true)
  assert.ok(formal.rateApproval?.actor === "fixture-owner" && formal.result.count === 8)
  assert.ok(!api.publicCsv(formal).includes("FIXTURE-01"))
  const cycle = make()
  cycle.rows[0].parentId = cycle.rows[1].id
  cycle.rows[1].parentId = cycle.rows[0].id
  assert.equal(draftSchema.safeParse(cycle).success, false)
  console.log(
    "存档/API：隔离 KV 真实保存 v1/v2，调整单价会重算；旧版不变，CSV 逐题可核且无内部材料地址；未转正式不能回填正式成本或以旧版新验收。",
  )
} finally {
  await rm(dir, { recursive: true, force: true })
}
