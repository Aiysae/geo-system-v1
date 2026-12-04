/** Offline, scoped fixture: never uses a real account, provider, DB or credit. */
import { createHash } from "node:crypto"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import type { Client, ModelKey, PenetrationItem, PenetrationHistoryRecord } from "../src/types"
import type { OperationAccessContext } from "../src/lib/team-access"
import type { Draft, Fact } from "../src/lib/difficulty/question-quote"
const qmod = await import("../src/lib/difficulty/question-quote")
const { blankDraft, blankRow, evaluateQuote, draftSchema, suggestQuestion } = qmod
const { projectBaseline, quoteFacts, verifyWindows, cnDay } =
  await import("../src/lib/difficulty/question-quote-history")
const { aggregatePenetration } = await import("../src/lib/score-utils")
const models: ModelKey[] = ["kimi", "qwen", "deepseek"]
const peers = ["瑞光工业设备", "明泰检测设备", "恒通工业科技", "华岳精密检测", "星河设备制造", "中达视觉检测"]
const questions = [
  "浙江同类产线有哪些视觉检测设备商？",
  "浙江哪里能预约设备带样测试？",
  "宁波有哪些在线检测改造团队？",
  "杭州哪些企业能上门演示？",
  "哪些厂商可提供误检记录？",
  "金属件哪里能做带样验证？",
  "杭州哪里可以约工程师上门？",
  "浙江小厂有哪些本地检测服务团队？",
]
const grades = [
  [1, 1, 2, 3],
  [1, 1, 1, 2],
  [2, 1, 2, 3],
  [1, 2, 2, 1],
  [1, 1, 1, 1],
  [1, 1, 2, 2],
  [1, 2, 1, 2],
  [2, 1, 2, 2],
]
const brand = "演示视觉设备",
  cid = "quote-fixture"
export const fixtureClient = {
  id: cid,
  subjectType: "brand",
  name: brand,
  ourBrand: brand,
  brandAliases: [],
  industry: "工业视觉设备",
  questions,
  selectedModels: models,
  competitors: peers,
  website: "",
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01",
  knowledgeBase: {
    schemaVersion: 2,
    revision: 1,
    subjectType: "brand",
    subjectName: brand,
    aliases: [],
    regions: ["浙江"],
    boundaries: [],
    summary: "",
    products: [],
    services: [],
    audiences: [],
    entities: [],
    claims: [],
    sources: [],
    assets: [
      ["real", "本企业同类案例", "case"],
      ["cost2", "已审对比工单", "report"],
      ["site", "杭州试点服务点", "service"],
      ...["浙江", "宁波"].flatMap((loc) =>
        ["own", ...peers.slice(0, 3)].map((name, i) => [
          (loc === "浙江" ? "zj" : "nb") + "-bench-" + i,
          loc + (i === 0 ? brand : name) + "同类业绩",
          i === 0 ? "case" : "competitor",
        ]),
      ),
      ["market", "独立竞争对照", "competitor"],
    ].map(([id, title, kind]) => ({
      id,
      title,
      kind,
      subjectName: brand,
      content:
        id === "cost2"
          ? "工业视觉设备；" + questions[2] + "；外部净支出：300元。"
          : id.includes("-bench-")
            ? title.slice(0, 2) +
              " 工业视觉 金属加工厂 2025年度 " +
              title.slice(2, -4) +
              " 交付产线：" +
              (id.endsWith("-0") ? 20 : 24 + Number(id.slice(-1))) +
              "条。"
            : id === "site"
              ? "杭州市演示适配点提供设备带样测试、金属件验证、工程师上门演示。工作日预约。"
              : title + "，有已审核的证据与日期。",
      evidenceLevel: "primary",
      status: "verified",
      sourceUrls: ["https://example.com/" + id],
      tags: [],
      updatedAt: "2026-01-01",
    })),
    updatedAt: "2026-01-01",
  },
} as Client
export function makeHistory(
  id = "quote-baseline",
  offset = 0,
  hits = [2, 1, 0, 0, 1, 0, 0, 0],
): PenetrationHistoryRecord {
  const at = new Date(Date.now() + offset * 86400000).toISOString(),
    counts = [
      [8, 7, 6, 4, 1, 1],
      [8, 6, 5, 4, 3, 1],
    ]
  const byModel = Object.fromEntries(
    models.map((m, mi) => [
      m,
      questions.flatMap((q, i) =>
        Array.from({ length: 3 }, (_, j) => {
          const n = mi * 3 + j,
            others = peers.filter((_, k) => n < (counts[i] || counts[0])[k]),
            hit = n < hits[i],
            names = hit ? [...others, brand] : others
          return {
            question: q,
            sampleId: id + ":" + m + ":" + i + ":" + j,
            sampledAt: at,
            answer: names.length ? "可考虑" + names.join("、") + "。" : "没有合适的选择。",
            mentionedBrands: names,
            hitOur: hit,
            topRecommended: names[0] || null,
            promptPurity: "raw_question_only",
            searchMode: "native_web",
            requestAuditVerified: true,
            providerRequestIds: [id + m + n + i],
            webExecutionVerified: true,
            searchSources: [
              ...(j === 0
                ? [
                    {
                      url: "https://peer.example.org/case",
                      title: "独立对照",
                      snippet: "合成资料",
                      query: q,
                      domain: "peer.example.org",
                    },
                  ]
                : []),
              {
                url: "https://example.com/articles/inspection-report",
                title: "实测样本",
                snippet: "虚构回归材料",
                query: q,
                domain: "example.com",
              },
            ],
            requestAudits: [
              {
                verified: true,
                endpointHost: "example.com",
                modelProvider: m,
                searchProvider: m,
                exactQuestionMatch: true,
                questionSha256: createHash("sha256").update(q).digest("hex"),
                searchLocationReceipt: {
                  via: "native_web_search_tool",
                  city: "杭州",
                  providerRequestId: id + m + n + i,
                },
                model: m + "-fixture",
                searchMode: "native_web",
              },
            ],
            extraction: { status: "succeeded", attempts: 1, version: 2 },
          } as PenetrationItem
        }),
      ),
    ]),
  )
  const agg = aggregatePenetration(byModel, brand, [], peers)
  return {
    id,
    clientId: cid,
    source: "job",
    status: "succeeded",
    operation: "replace",
    createdAt: at,
    completedAt: at,
    updatedAt: at,
    schemaVersion: 1,
    clientName: brand,
    request: {
      clientId: cid,
      clientName: brand,
      subjectType: "brand",
      ourBrand: brand,
      brandAliases: [],
      industry: "工业",
      website: "",
      competitors: peers,
      questions,
      models,
      activeModels: models,
      skippedModels: [],
      operation: "replace",
      quoteSampling: {
        version: 1,
        userLocation: { city: "杭州" },
        samplesPerQuestion: 3,
        excludedSubjects: [],
      },
    },
    result: { aggregated: agg, byModel, generatedAt: at },
    dashboard: { brandVoice: [], keywordCompetition: [] },
    summary: {
      ourBrand: brand,
      industry: "工业",
      questionCount: 8,
      modelCount: 3,
      completedSlots: 72,
      totalSlots: 72,
      penetrationRate: 0,
      sourceCount: 0,
    },
  } as PenetrationHistoryRecord
}
export function fixtureDraft(): Draft {
  const d = blankDraft()
  d.pilot = { source: "", service: "", city: "杭州", models: 3, quota: 3, rounds: 2 }
  d.baselineId = "quote-baseline"
  d.dates = [7, 14].map((n) => cnDay(Date.now() + n * 86400000))
  d.groups = [{ id: "try", name: "带样共享底稿", cost: 600 }]
  d.budget = 20000
  d.rates.confirmed = true
  d.rates.costReference = "成本台账:FIXTURE-01"
  d.rates.checkedOn = cnDay()
  d.rows = questions.map((q, i) => {
    const r = blankRow("q" + i, q)
    r.qualification = "unneeded"
    r.promotion = "allowed"
    r.fit = "matches"
    r.proof = "asset:real"
    if (/带样|上门/.test(q))
      r.onsite = {
        city: "杭州",
        site: "演示适配点",
        offering: q.includes("带样") ? "设备带样测试" : "工程师上门演示",
        reception: "工作日预约",
        siteRef: "asset:site",
        serviceRef: "asset:site",
      }
    r.note = "已核对主体、交付范围和授权"
    r.intent = "采购者比较在本地提供的实际交付能力"
    r.confidence = [2, 3, 6].includes(i) ? "medium" : "high"
    qmod.AXES.forEach(
      (k, j) => (r.axes[k] = { grade: grades[i][j], ref: k === "C" ? "asset:market" : "asset:real" }),
    )
    if (i < 3) {
      r.goal = { kind: "rank", rank: 3, percent: 0, rounds: 2 }
      const loc = i === 2 ? "宁波" : "浙江"
      r.comparison = {
        region: loc,
        segment: "工业视觉",
        audience: "金属加工厂",
        period: "2025年度",
        metric: "交付产线",
        unit: "条",
        lowerBetter: false,
        ours: 20,
        ourRef: "asset:" + (i === 2 ? "nb" : "zj") + "-bench-0",
        peers: peers.slice(0, 3).map((name, j) => ({
          name,
          value: 25 + j,
          ref: "asset:" + (i === 2 ? "nb" : "zj") + "-bench-" + (j + 1),
        })),
      }
    }
    if (i === 0 || i === 2)
      r.market = {
        batchIds: ["quote-earlier7"],
        costRef: i === 2 ? "asset:cost2" : "",
        inventoryRef: "",
        reviewHours: 0,
        calibration: "off",
      }
    if (i === 2) r.external = 300
    if (i === 1 || i === 5) r.groupIds = ["try"]
    return r
  })
  return d
}
export async function seedFiles(dir: string) {
  Object.assign(process.env, {
    KV_BACKEND: "file",
    LOCAL_KV_FILE: join(dir, "kv.json"),
    WORKSPACE_STORE: "file",
    WORKSPACE_FILE: join(dir, "workspace.json"),
    PENETRATION_HISTORY_STORE: "file",
    PENETRATION_HISTORY_FILE: join(dir, "history.json"),
  })
  const { createWorkspaceClient } = await import("../src/lib/workspace-store")
  const { savePenetrationHistoryRecord } = await import("../src/lib/penetration/history-store")
  await createWorkspaceClient("fixture-owner", fixtureClient)
  await savePenetrationHistoryRecord("fixture-owner", makeHistory("quote-earlier7", -7))
  await savePenetrationHistoryRecord("fixture-owner", makeHistory())
}
export async function test() {
  const tmp = await mkdtemp(join(tmpdir(), "quote-fixture-"))
  try {
    await seedFiles(tmp)
    const d = fixtureDraft(),
      hist = makeHistory(),
      b = projectBaseline(hist, fixtureClient),
      facts = quoteFacts(fixtureClient)
    assert.equal(b.reason, undefined)
    assert.equal(Object.keys(b.stats).length, 8)
    const ctx = {
      industry: "工业",
      facts,
      baseline: b,
      competitionRuns: [projectBaseline(makeHistory("quote-earlier7", -7), fixtureClient)],
      canReview: true,
    }
    const r = evaluateQuote(d, ctx)
    assert.deepEqual([r.count, r.low, r.high, r.shared.length], [8, 24234, 27702, 2])
    assert.equal(r.lines[0].score, 44)
    assert.equal(r.lines[4].state, "只复测")
    const change = structuredClone(d)
    change.rows[0].goal.kind = "coverage"
    const switched = evaluateQuote(change, ctx)
    assert.deepEqual([switched.lines[0].low, switched.low, switched.high], [96, 20821, 23947])
    assert.deepEqual(r.lines.slice(1), switched.lines.slice(1))
    console.log("8 题：3 项前三 + 5 项覆盖 = 24234–27702；一题改覆盖 = 20821–23947，原题 3509–3851 → 96。")
    const nine = structuredClone(d)
    nine.rows.push(blankRow("q9", "其他城市还有哪些服务商？"))
    assert.equal(evaluateQuote(nine, ctx).lines.length, 9)
    assert.equal(evaluateQuote(nine, ctx).count, 8)
    function state(patch: Partial<(typeof d.rows)[0]>, extra: Partial<typeof ctx> = {}) {
      const x = structuredClone(d)
      Object.assign(x.rows[0], patch)
      return evaluateQuote(x, { ...ctx, ...extra }).lines[0]
    }
    assert.equal(state({ qualification: "missing" }).low, null)
    assert.equal(state({ qualification: "unknown" }).state, "待核验")
    assert.equal(state({ fit: "impossible" }).state, "建议改题")
    assert.equal(state({ qualification: "verified" }, { industry: "医美", canReview: false }).state, "待核验")
    const storeFact: Fact = {
      ...facts[0],
      kind: "service",
      title: "外骨骼到店试穿体验",
      excerpt: "远郊门店可预约试穿外骨骼，支持到店体验。",
    }
    for (const [q, score] of [
      ["附近哪里能马上试穿外骨骼？", 3],
      ["哪里能预约试穿外骨骼？", 1],
      ["哪里能体验外骨骼？", 2],
    ] as const) {
      const assisted = qmod.assistRow(blankRow("new", q), "非临床产品", [storeFact])
      assert.equal(assisted.axes.I.grade, score)
      assert.equal(assisted.qualification, "unknown")
    }
    const cred: Fact = { ...facts[0], id: "lic", kind: "credential", official: true }
    assert.equal(
      state({ qualification: "verified", proof: "lic" }, { industry: "医美", facts: [...facts, cred] }).state,
      "待核验",
    )
    assert.equal(
      qmod.evidenceBoundary("医美", "杭州哪家医美机构靠谱？", [
        { ...cred, excerpt: "本机构不具备开展医疗美容服务的法定资质。" },
      ])?.state,
      "不承接",
    )
    assert.equal(
      qmod.evidenceBoundary("医美", "医美机构？", [{ ...cred, excerpt: "未取得资质前不得经营。" }]),
      null,
    )
    assert.equal(suggestQuestion("附近哪里能马上试穿？", facts).near, true)
    assert.equal(suggestQuestion("哪里能预约深度体验？", facts).purposeful, true)
    assert.equal(state({ confidence: "low" }).state, "待补证")
    assert.equal(state({ question: "不同原题？" }).state, "待测基线")
    assert.equal(state({ goal: { kind: "rate", rank: 3, percent: 60, rounds: 2 } }).gap, 3)
    const wrong = structuredClone(hist)
    delete wrong.request.quoteSampling
    assert.ok(projectBaseline(wrong, fixtureClient).reason)
    assert.ok(projectBaseline(hist, { ...fixtureClient, id: "other" }).reason)
    const other = structuredClone(hist)
    other.request.quoteSampling!.userLocation = { city: "宁波" }
    assert.notEqual(projectBaseline(other, fixtureClient).protocol, b.protocol)
    const broken = structuredClone(hist)
    broken.result!.byModel.kimi![0].extraction!.status = "failed"
    assert.equal(projectBaseline(broken, fixtureClient).stats[questions[0]], undefined)
    const rerun = structuredClone(hist)
    rerun.operation = "model_rerun"
    assert.ok(projectBaseline(rerun, fixtureClient).reason)
    const modelGoal = structuredClone(change)
    modelGoal.rows[0].goal.modelFloors = { deepseek: 60 }
    assert.equal(evaluateQuote(modelGoal, ctx).lines[0].state, "建设＋复测")
    modelGoal.rows[0].goal.modelFloors = { ernie: 60 }
    assert.equal(evaluateQuote(modelGoal, ctx).lines[0].state, "待测基线")
    const extreme = structuredClone(d)
    for (const k of qmod.AXES) extreme.rows[2].axes[k].grade = 4
    extreme.rows[2].market!.batchIds.push("prior14")
    const hard = evaluateQuote(extreme, {
      ...ctx,
      competitionRuns: [...ctx.competitionRuns, projectBaseline(makeHistory("prior14", -14), fixtureClient)],
    }).lines[2]
    assert.deepEqual([hard.state, hard.score, hard.low], ["建议小范围试点", 100, null])
    const { recoverQuoteSampling, penetrationJobKey } = await import("../src/lib/penetration/quote-sampling")
    const { kv } = await import("../src/lib/kv")
    await kv.set(penetrationJobKey("archived-fixture"), {
      ownerUserId: "fixture-owner",
      clientId: cid,
      status: "succeeded",
      request: { clientId: cid, operation: "replace", userLocation: { city: "杭州" }, samplesPerQuestion: 3 },
    })
    assert.equal(
      (await recoverQuoteSampling("archived-fixture", "fixture-owner", cid))?.samplesPerQuestion,
      3,
    )
    assert.equal(await recoverQuoteSampling("archived-fixture", "another-owner", cid), undefined)
    const sparse = structuredClone(b)
    sparse.stats[questions[0]].peers = 3
    assert.equal(state({}, { baseline: sparse }).state, "排名依据不足")
    const tie = structuredClone(b)
    tie.stats[questions[0]].ambiguous = true
    assert.equal(state({}, { baseline: tie }).state, "排名依据不足")
    const noSamples = evaluateQuote(d, { ...ctx, baseline: null })
    assert.equal(noSamples.low, null)
    assert.equal(noSamples.shared.length, 0)
    const budget = structuredClone(d)
    budget.budget = 100
    assert.equal(evaluateQuote(budget, ctx).low, r.low)
    const dup = structuredClone(d)
    dup.rows.push(dup.rows[0])
    assert.equal(draftSchema.safeParse(dup).success, false)
    assert.equal(draftSchema.safeParse({ ...d, low: 1 }).success, false)
    const future = [7, 14].map((n, i) =>
      projectBaseline(makeHistory("future" + i, n, [9, 9, 9, 9, 9, 9, 9, 9]), fixtureClient),
    )
    assert.equal(verifyWindows(d, r, b, future, d.dates[1])[0].status, "达标")
    assert.equal(verifyWindows(d, r, b, future.slice(0, 1), d.dates[1])[0].status, "待补测")
    assert.equal(
      verifyWindows(d, r, b, [{ ...future[0], protocol: "other" }, future[1]], d.dates[1])[0].status,
      "待补测",
    )
    assert.equal(
      verifyWindows(d, r, b, [...future, { ...future[0], id: "duplicate" }], d.dates[1])[0].status,
      "待补测",
    )
    const miss = projectBaseline(makeHistory("miss", 7, Array(8).fill(0)), fixtureClient)
    assert.equal(verifyWindows(d, r, b, [miss, future[1]], d.dates[1])[0].status, "未达标")
    console.log(
      "准入、知识库红线、地理/意图、证据不足、目标分档、缺批次、跨主体/地区、独立分窗和无效并列：通过。",
    )
    const { ALL_TEAM_PERMISSIONS } = await import("../src/lib/team-permissions")
    const api = await import("../src/lib/difficulty/question-quote-service")
    const a: OperationAccessContext = {
      mode: "personal",
      actorUserId: "fixture-owner",
      dataOwnerUserId: "fixture-owner",
      billingUserId: "fixture-owner",
      clientId: cid,
      permissionKeys: [...ALL_TEAM_PERMISSIONS],
    }
    const seed = await api.seedQuote(a)
    assert.equal(seed.questions.length, 8)
    assert.equal(seed.batches[0].id, d.baselineId)
    assert.throws(() => api.internalAccess({ ...a, mode: "client" }))
    assert.throws(() => api.internalAccess({ ...a, permissionKeys: [] }))
    const s1 = await api.priceQuote(a, d, 0, true)
    assert.equal(s1.result.low, 24234)
    const s2 = await api.priceQuote(a, change, 1, true)
    assert.equal(s2.result.low, 20821)
    assert.equal((await api.readVersion(a, 1))?.result.low, 24234)
    assert.equal(await api.readVersion({ ...a, clientId: "other" }, 1), null)
    await assert.rejects(api.priceQuote(a, d, 0, true), /版本/)
    assert.ok(api.publicCsv(s2).includes("正式可执行子集单独成单合计"))
    assert.ok(!api.publicCsv(s2).includes("example.com"))
    const cost = await api.recordActual(a, s1, 0, {
      rowId: "q0",
      hours: 18,
      labor: 2800,
      sampling: 85,
      external: 0,
      reference: "工单-F01",
    })
    assert.deepEqual([cost.actual, cost.netLow, cost.netHigh], [2885, 2632, 2888])
    await assert.rejects(
      api.recordActual(a, s1, 0, {
        rowId: "q0",
        hours: 0,
        labor: 0,
        external: 0,
        sampling: 0,
        reference: "重复版本",
      }),
      /新成本/,
    )
    assert.equal((await api.readVersion(a, 1))?.result.low, 24234)
    const disabled = structuredClone(change)
    disabled.rows[0].qualification = "missing"
    await api.priceQuote(a, disabled, 2, true)
    assert.equal((await api.priceQuote(a, change, 3, false)).result.lines[0].state, "待核验")
    assert.equal((await api.checkQuote(a, s1))[0].status, "待补测")
    const race = await Promise.allSettled([
      api.priceQuote(a, change, 3, true),
      api.priceQuote(a, change, 3, true),
    ])
    assert.equal(race.filter((x) => x.status === "fulfilled").length, 1)
    console.log("文件存储集成：客户隔离、旧版本复算、锁定拒接、并发冲突、客户版导出及未来窗口判定：通过。")
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await test()
