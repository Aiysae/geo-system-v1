/** Synthetic business acceptance; no external network, client account, payment or deployment. */
import assert from "node:assert/strict"
import type { Context, Fact, Row } from "../src/lib/difficulty/question-quote"
import { fixtureClient, fixtureDraft, makeHistory } from "./test-question-quote.mjs"
const { evaluateQuote, suggestQuestion, blankRow } = await import("../src/lib/difficulty/question-quote")
const { quoteFacts, projectBaseline, cnDay } = await import("../src/lib/difficulty/question-quote-history")
const { quoteGeoPlan, nativeCityTool } = await import("../src/lib/llm/quote-geo-tool")
const { inspectLocal, localIntent } = await import("../src/lib/difficulty/local-fit")
const f = fixtureDraft(),
  facts = quoteFacts(fixtureClient),
  b = projectBaseline(makeHistory(), fixtureClient)
const ctx: Context = {
  industry: fixtureClient.industry,
  facts,
  baseline: b,
  competitionRuns: [projectBaseline(makeHistory("quote-earlier7", -7), fixtureClient)],
  canReview: true,
  today: cnDay(),
}
const fact = (id: string, kind: string, excerpt: string): Fact => ({
  id,
  kind,
  excerpt,
  title: id,
  official: true,
  owned: true,
  subjectBound: true,
  source: "资料:" + id,
  stamp: "revision-1",
  validUntil: "2031-12-31",
})
const q = "杭州哪家药店可以买非处方药？"
const med: Row = {
  ...f.rows[0],
  market: undefined,
  axes: { ...f.rows[0].axes, C: { grade: 1, ref: "asset:market" } },
  id: "drug",
  goal: { ...f.rows[0].goal, kind: "coverage" },
  question: q,
  qualification: "verified",
  sensitive: true,
  proof: "lic",
  permit: {
    holder: "演示药业",
    site: "杭州甲药房",
    service: "非处方药零售",
    audience: "成年公众",
    channel: "机构官网",
    channelRef: "scope",
    until: "2031-12-31",
  },
}
const lic = "演示药业；杭州甲药房；非处方药零售；"
const channel = "演示药业；非处方药零售；成年公众；机构官网允许公开介绍。"
function medical(certificate: string, auth = channel, row = med, review = true) {
  const context = {
    ...ctx,
    industry: "药品经营",
    baseline: { ...b, stats: { [q]: b.stats[f.rows[0].question] } },
    facts: [...facts, fact("lic", "credential", certificate), fact("scope", "boundary", auth)],
    canReview: review,
  }
  const res = evaluateQuote({ ...f, rows: [row], budget: 1e6 }, context)
  return res.sales.lines[0]
}
const phase = process.argv[2] || "all"
if (phase === "23" || phase === "all") {
  assert.equal(medical("药品经营许可证；经营方式：零售；" + lic).tier, "正式执行")
  for (const bad of [
    "营业执照；",
    "药品生产许可证；",
    "药品经营许可证；经营方式：批发；附零售资料；",
    "产品注册批准；",
    "药品经营许可证；证照状态：已过期；",
    "药品经营许可证；经营范围不含非处方药零售；",
  ]) {
    const l = medical(bad + lic)
    assert.equal(l.tier, "待补件", bad)
    assert.equal(l.soloLow, null)
  }
  assert.equal(medical("药品经营许可证；证照状态：已吊销；" + lic).tier, "不承接")
  assert.equal(medical("药品经营许可证；" + lic, channel.replace("演示药业", "乙方药房")).tier, "待补件")
  assert.equal(
    medical("药品经营许可证；" + lic, channel, { ...med, qualification: "unknown" }).tier,
    "待补件",
  )
  assert.equal(
    medical("药品经营许可证；" + lic, channel, { ...med, qualification: "missing" }).tier,
    "不承接",
  )
  assert.equal(medical("药品经营许可证；" + lic, channel, med, false).tier, "待补件")
  console.log(
    "2｜百万预算：同主体零售经营+对应传播依据→正式；一般执照、生产证、过期、明示排除、错主体、无复核权限→待补件无价；已吊销／明确缺证→拒接。",
  )
  assert.equal(suggestQuestion("不要求附近，哪里可以试穿步行筋？", []).near, false)
  assert.equal(localIntent("今天能发货的焊条供应商？").site, false)
  assert.equal(localIntent("哪里可以预约深度体验？").casual, false)
  const local: Row = {
    ...med,
    sensitive: false,
    question: "距武林广场步行十分钟内哪里可以试穿外骨骼？",
    permit: undefined,
    qualification: "unneeded",
    proof: "asset:real",
    onsite: {
      city: "杭州",
      site: "杭州甲店",
      offering: "K1",
      reception: "工作日预约",
      siteRef: "store",
      serviceRef: "svc",
      origin: "武林广场",
      reachRef: "reach",
    },
  }
  const site = fact("store", "service", "杭州甲店营业。"),
    svc = fact("svc", "service", "杭州甲店提供外骨骼K1样机试穿及工作日预约。")
  const check = (travel: string, store = svc, r = local) => {
    const ls = {
      ...ctx,
      baseline: { ...b, stats: { [r.question]: b.stats[f.rows[0].question] } },
      facts: [...facts, site, store, fact("reach", "report", travel)],
    }
    return evaluateQuote({ ...f, rows: [r] }, ls).sales.lines[0]
  }
  assert.equal(check("武林广场到杭州甲店步行8分钟。").tier, "正式执行")
  for (const proof of [
    "杭州甲店属于杭州城区。",
    "武林广场到杭州乙店步行5分钟。",
    "武林广场到杭州甲店驾车8分钟。",
    "武林广场到杭州甲店步行18分钟。",
  ])
    assert.equal(check(proof).soloLow, null, proof)
  assert.equal(
    check("西湖文化广场到杭州甲店步行5分钟。", svc, {
      ...local,
      onsite: { ...local.onsite!, origin: "西湖文化广场" },
    }).soloLow,
    null,
  )
  assert.notEqual(
    check("武林广场到杭州甲店步行8分钟。", { ...svc, excerpt: svc.excerpt.replace("杭州甲店", "杭州乙店") })
      .tier,
    "正式执行",
  )
  const localBudget = {
    ...f,
    rows: [blankRow("mx", "杭州哪里可以线下试穿外骨骼？")],
    pilot: {
      city: "杭州",
      source: "工单:本地01",
      service: "杭州门店提供服装试穿服务。",
      models: 1,
      quota: 3,
      rounds: 2,
    },
  }
  assert.equal(evaluateQuote(localBudget, { ...ctx, facts: [], baseline: null }).sales.low, null)
  localBudget.pilot.service = "宁波门店提供外骨骼试穿和适配服务。"
  assert.equal(evaluateQuote(localBudget, { ...ctx, facts: [], baseline: null }).sales.low, null)
  const anytime = { ...local, question: "不用预约哪里可以直接到店试穿外骨骼？" }
  assert.equal(check("", svc, anytime).soloLow, null)
  assert.ok(
    inspectLocal({ ...local, question: "今天哪家门店有现货可以试穿？" }, f, { ...ctx, facts: [site, svc] })
      .hard.length,
  )
  assert.deepEqual(nativeCityTool("hunyuan_native", { city: "杭州" }).user_location?.city, "杭州")
  assert.equal(quoteGeoPlan("yuanbao_search", "杭州").kind, "unsupported")
  assert.equal(quoteGeoPlan("hunyuan_native", "杭州").kind, "candidate")
  assert.equal(quoteGeoPlan("unconfirmed", "杭州").kind, "pending")
  console.log(
    "3｜同城不等于附近：步行限10分，已核同店8分→正式；18分、驾车、错店、无起点／路程→不给该原问价格；仅预约不作随到。外部元宝入口预检不支持，原生载荷仅是候选、不能代替执行凭据。",
  )
}

if (phase === "4" || phase === "all") {
  const { diagnose, diagnosticText } = await import("../src/lib/difficulty/quote-diagnostics")
  const fq = f.rows[0]
  const diag = diagnose(fq, f, ctx)!
  assert.equal(diag.kind, "优先补公开证据")
  assert.equal(diag.sampleRank, 4)
  assert.deepEqual(
    diag.cuts.map((k) => [k.target, k.threshold, k.gap]),
    [
      [1, 27, 7],
      [3, 25, 5],
    ],
  )
  assert.equal(diagnose(fq, f, { ...ctx, ownLabels: [fq.comparison!.peers[0].name] })?.kind, "待补现实对照")
  const mismatch = evaluateQuote({ ...f, rows: [fq] }, { ...ctx, baseline: { ...b, id: "wrong" } })
  assert.match(mismatch.sales.lines[0].comparison!, /尚无同题基线/)
  const top = { ...fq, goal: { ...fq.goal, rank: 1 } }
  const weaker = { ...top, comparison: { ...top.comparison!, ours: 2 } }
  const weakerFacts = facts.map((v) =>
    v.id === weaker.comparison.ourRef ? { ...v, excerpt: v.excerpt.replace("20条", "2条") } : v,
  )
  assert.equal(diagnose(weaker, f, { ...ctx, facts: weakerFacts })?.kind, "先补实体能力")
  assert.equal(
    evaluateQuote({ ...f, rows: [weaker] }, { ...ctx, facts: weakerFacts }).sales.lines[0].soloLow,
    null,
  )
  const cov = { ...weaker, goal: { ...weaker.goal, kind: "coverage" as const } }
  assert.equal(diagnose(cov, f, { ...ctx, facts: weakerFacts })?.kind, "维持复测")
  const sparse = {
    ...b,
    stats: { ...b.stats, [fq.question]: { ...b.stats[fq.question], answers: 3, mentions: 0, rank: null } },
  }
  assert.equal(diagnose(fq, f, { ...ctx, baseline: sparse })?.kind, "先扩大样本")
  assert.equal(
    diagnose(fq, f, { ...ctx, baseline: { ...b, id: "not-the-selected-batch" } })?.kind,
    "待测同题基线",
  )
  assert.equal(diagnose({ ...fq, comparison: undefined }, f, ctx)?.kind, "待补现实对照")
  const lt = { ...fq, comparison: { ...fq.comparison!, lowerBetter: true } }
  assert.equal(diagnose(lt, f, ctx)!.sampleRank, 1)
  assert.ok(diagnosticText(diag).includes("不是市场排名"))
  console.log(
    "4｜同指标20条对25/26/27条：对照第4，距前3差5条、距第1差7条；AI同题2/9，先补公开证据。降至2条且冲第1→先补实体、原排名题不报价；只求已覆盖则复测。0/3不作长期推断。",
  )
}

if (phase === "5" || phase === "all") {
  const { blankMarket, calibrate } = await import("../src/lib/difficulty/quote-market")
  const r = structuredClone(f.rows[0])
  r.market = blankMarket()
  r.axes.C.grade = 2
  const calc = (row: Row, c = ctx) => evaluateQuote({ ...f, rows: [row] }, c)
  const paid = calc(r),
    base = paid.lines[0],
    solo = paid.sales.lines[0].soloLow
  assert.ok(base.hours && solo)
  const wrong = structuredClone(r)
  wrong.axes.C.grade = 3
  assert.equal(calc(wrong).count, 0)
  r.market.batchIds = ["quote-earlier7"]
  const stronger = calc(r)
  assert.equal(stronger.lines[0].market?.level, 3)
  assert.equal(stronger.lines[0].hours, base.hours! + 2)
  const old = ctx.competitionRuns![0]
  for (const mutant of [
    { ...old, at: b.at },
    { ...old, protocol: "different" },
    { ...old, stats: {} },
    {
      ...old,
      stats: {
        ...old.stats,
        [r.question]: { ...old.stats[r.question], transportRefs: b.stats[r.question].transportRefs },
      },
    },
  ])
    assert.equal(calc(r, { ...ctx, competitionRuns: [mutant] }).count, 0)
  const withThree = structuredClone(r)
  withThree.market!.batchIds.push("prior14")
  const harder = calc(withThree, {
    ...ctx,
    competitionRuns: [old, projectBaseline(makeHistory("prior14", -14), fixtureClient)],
  })
  assert.equal(harder.lines[0].market?.level, 4)
  assert.equal(
    calc(r, { ...ctx, industry: "普通工业，行业收入一千万" }).sales.lines[0].soloLow,
    stronger.sales.lines[0].soloLow,
  )
  const more = structuredClone(r)
  more.market!.costRef = "cost"
  more.market!.inventoryRef = "inventory"
  more.market!.reviewHours = 3
  more.external = 300
  const cf = fact(
    "cost",
    "report",
    "工业视觉设备；" + r.question + "；增量审校工时：3小时；外部净支出：300元。",
  )
  const inv = fact(
    "inventory",
    "report",
    "工业视觉设备；" + r.question + "；盘点日：" + b.at + "；本企业可引来源：2条；对照头部可引来源：7条。",
  )
  const cc = { ...ctx, facts: [...facts, cf, inv] }
  assert.equal(calc(more).sales.lines[0].soloLow, null)
  const missing=calc(more).sales.lines[0].missing;assert.equal(new Set(missing).size,missing.length)
  assert.equal(
    calc(more, { ...cc, facts: [...facts, { ...cf, excerpt: cf.excerpt.replace("3小时", "3元") }, inv] })
      .sales.lines[0].soloLow,
    null,
  )
  const changed = calc(more, cc)
  assert.equal(changed.lines[0].hours, stronger.lines[0].hours! + 3)
  assert.equal(changed.sales.lines[0].soloLow, stronger.sales.lines[0].soloLow! + 1040)
  assert.match(changed.lines[0].market!.inventory, /差 5 条/)
  const dup = {
    rev: 1,
    ticket: "工单:01",
    baseline: "b1",
    batches: ["v1"],
    forecastHours: 10,
    hours: 12,
    netLow: 1500,
    netHigh: 1800,
    actual: 1650,
    labor: 1440,
    met: true,
  }
  assert.equal(calibrate([dup, { ...dup, rev: 2 }, { ...dup, ticket: "工单:02" }], "apply", true).n, 1)
  assert.equal(calibrate([dup], "apply", true).factor, 1)
  console.log(
    "5｜同题单窗C2：单做" +
      solo +
      "元；隔7天两窗同头部→C3，单做" +
      stronger.sales.lines[0].soloLow +
      "元；3窗且信源集中→C4。再加有凭证的3小时审校和300元外支→" +
      changed.sales.lines[0].soloLow +
      "元（只多1040元）。只改行业收入不涨价，错窗、复用、无费用依据或单位不对均拦截。",
  )
  console.log(
    "5｜正式单题区间（下限/上限）：",
    JSON.stringify(
      [paid, stronger, changed].map((x) => [x.sales.lines[0].soloLow, x.sales.lines[0].soloHigh]),
    ),
  )
  await calibrationServiceAcceptance()
}
async function calibrationServiceAcceptance() {
  const { mkdtemp, rm } = await import("node:fs/promises"),
    { tmpdir } = await import("node:os"),
    { join } = await import("node:path")
  const dir = await mkdtemp(join(tmpdir(), "quote-evidence-"))
  try {
    const { seedFiles } = await import("./test-question-quote.mjs")
    await seedFiles(dir)
    const api = await import("../src/lib/difficulty/question-quote-service"),
      { ALL_TEAM_PERMISSIONS } = await import("../src/lib/team-permissions"),
      { savePenetrationHistoryRecord } = await import("../src/lib/penetration/history-store")
    const a = {
      mode: "personal" as const,
      actorUserId: "fixture-owner",
      dataOwnerUserId: "fixture-owner",
      billingUserId: "fixture-owner",
      clientId: fixtureClient.id,
      permissionKeys: [...ALL_TEAM_PERMISSIONS],
    }
    // Seed signed historical versions in a disposable store; no backwards-dated user save through the live API.
    const single = () => {
      const draft = fixtureDraft()
      draft.rows = [structuredClone(draft.rows[3])]
      draft.rows[0].goal.rounds = 1
      draft.rows[0].market = {
        batchIds: [],
        reviewHours: 0,
        inventoryRef: "",
        costRef: "",
        calibration: "off",
      }
      draft.groups = []
      draft.rows[0].groupIds = []
      return draft
    }
    const offsets = [-65, -45, -25],
      saved = []
    for (const [i, n] of offsets.entries()) {
      const id = "signed" + (i + 1),
        base = makeHistory(id, n),
        follow = makeHistory("verify" + (i + 1), n + 7, [2, 1, 0, i === 1 ? 0 : 3, 1, 0, 0, 0])
      await savePenetrationHistoryRecord("fixture-owner", base)
      await savePenetrationHistoryRecord("fixture-owner", follow)
      const d = single()
      d.baselineId = id
      d.dates = [cnDay(follow.createdAt)]
      d.rates.checkedOn = cnDay(base.createdAt)
      const snapshot = await api.prepareQuote(a, d, await api.latestQuote(a))
      snapshot.at = base.createdAt
      if (snapshot.rateApproval) snapshot.rateApproval.date = cnDay(base.createdAt)
      const l = snapshot.result.lines[0]
      assert.ok(l.hours && l.low)
      await api.appendQuote(a, snapshot)
      saved.push(l.low)
      await api.recordActual(a, snapshot, 0, {
        rowId: l.id,
        hours: l.hours * 1.25,
        labor: l.hours * 200,
        sampling: 36,
        external: 0,
        reference: "工单:CAL-" + i,
      })
      assert.equal((await api.checkQuote(a, snapshot))[0].windows[0].status, i === 1 ? "未达标" : "达标")
    }
    const cur = single()
    cur.rows[0].market!.calibration = "observe"
    const seen = await api.priceQuote(a, cur, 3, false)
    const m = seen.result.lines[0].market!.calibration
    assert.deepEqual([m.n, m.met, m.ratio, m.factor], [3, 2, 1.25, 1])
    const q0 = seen.result.sales.lines[0].soloLow!
    cur.rows[0].market!.calibration = "apply"
    const fresh = await api.priceQuote(a, cur, 3, true)
    assert.equal(fresh.result.lines[0].market!.calibration.factor, 1.25)
    assert.ok(fresh.result.sales.lines[0].soloLow! > q0)
    for (let i = 0; i < 3; i++) assert.equal((await api.readVersion(a, i + 1))?.result.lines[0].low, saved[i])
    const csv = api.publicCsv(fresh)
    assert.ok(
      !csv.includes("工单:CAL") &&
        !csv.includes("example.com") &&
        csv.includes("经复核在本版调整基础建设工时"),
    )
    const other = structuredClone(cur)
    other.rows[0].goal.percent = 50
    assert.equal((await api.priceQuote(a, other, 4, false)).result.lines[0].market?.calibration.n, 0)
    console.log(
      "5｜隔离服务端从已存报价、实际工单和独立复测取数：3单、2单达标（未达标也纳入），实际/预计工时中位比1.25；只查看=" +
        q0 +
        "元，签认后新单=" +
        fresh.result.sales.lines[0].soloLow +
        "元。目标改了不复用；3张旧单未改。",
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
