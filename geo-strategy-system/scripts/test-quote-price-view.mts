/** Release / display regression. Only synthetic file-backed accounts; no providers, invoices or external IO. */
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { JSDOM } from "jsdom"
import type { OperationAccessContext } from "../src/lib/team-access"
const dir = await mkdtemp(join(tmpdir(), "geo-price-view-"))
try {
  const { fixtureDraft, fixtureClient, seedFiles } = await import("./test-question-quote.mjs")
  await seedFiles(dir)
  const api = await import("../src/lib/difficulty/question-quote-service")
  const { ALL_TEAM_PERMISSIONS } = await import("../src/lib/team-permissions")
  const { customerBriefHtml, customerPriceCsv } = await import("../src/lib/difficulty/quote-brief-html")
  const { priceSheet, criteria } = await import("../src/lib/difficulty/quote-presentation")
  const a: OperationAccessContext = {
    mode: "personal",
    actorUserId: "fixture-owner",
    dataOwnerUserId: "fixture-owner",
    billingUserId: "fixture-owner",
    clientId: fixtureClient.id,
    permissionKeys: [...ALL_TEAM_PERMISSIONS],
  }
  const viewer: OperationAccessContext = {
    ...a,
    mode: "client",
    actorUserId: "fixture-viewer",
    permissionKeys: ["client.view"],
  }
  const d = fixtureDraft()
  d.rows[2].qualification = "missing"
  d.rows[4].included = false
  const snap = await api.priceQuote(a, d, 0, true)
  const sheet = priceSheet(snap)
  assert(sheet.rows.length > 0 && sheet.rows.length < d.rows.length)
  const first = sheet.rows[0],
    line = snap.result.sales.lines[0]
  assert.deepEqual([first.low, first.high], [line.soloLow, line.soloHigh])
  assert.equal(priceSheet(snap, "bundle").rows[0].low, line.bundleLow)
  assert(!sheet.rows.some((r) => r.question === d.rows[2].question || r.question === d.rows[4].question))
  assert(first.score !== null)
  assert.equal(first.axes.length, 5)
  assert.equal(
    Math.round(first.axes.reduce((sum, v) => sum + (v.grade * criteria[v.key].weight) / 4, 0)),
    first.score,
  )
  console.log("所得单题、组合价格与保存版本一致，五维评分与原引擎加权取整一致。")
  const poisoned = structuredClone(snap)
  poisoned.draft.rows[0].question = "A&B<示意>？"
  poisoned.draft.rows[0].note = "INTERNAL-NOTE"
  poisoned.draft.rates.costReference = "INTERNAL-COST"
  poisoned.result.sales.lines[2].soloLow = 888888
  poisoned.result.sales.lines[2].soloHigh = 888888
  const html = customerBriefHtml(poisoned)
  const doc = new JSDOM(html).window.document
  assert.equal(doc.querySelectorAll(".qp-row").length, sheet.rows.length)
  assert.equal(doc.querySelector(".qp-q")!.textContent, "A&B<示意>？")
  assert(!doc.querySelector(".qp-row[open]"))
  assert(!doc.querySelector("script,iframe,form"))
  for (const x of [
    "本题渗透前",
    "轮复测",
    "待补件",
    "题待确认",
    "不承接",
    "不保证排名",
    "未税",
    "888,888",
    "INTERNAL-NOTE",
    "INTERNAL-COST",
    "asset:",
  ])
    assert(!html.includes(x), x)
  assert(!customerPriceCsv(poisoned).includes("未税"))
  poisoned.draft.rows[0].question = "=示意"
  assert(customerPriceCsv(poisoned).includes("'=示意"))
  poisoned.result.sales.lines[0].soloLow = 0
  poisoned.result.sales.lines[0].soloHigh = 0
  assert.equal(priceSheet(poisoned).rows[0].low, 0)
  poisoned.result.sales.lines[0].tier = "试点预算"
  poisoned.result.lines[0].score = null
  assert.equal(priceSheet(poisoned).rows[0].score, null)
  assert.deepEqual(priceSheet(poisoned).rows[0].axes, [])
  assert(customerBriefHtml(poisoned).includes("试点价"))
  poisoned.result.lines[0].state = "只复测"
  poisoned.result.lines[0].score = 0
  poisoned.result.lines[0].gap = 0
  assert(priceSheet(poisoned).rows[0].retest)
  assert.equal(priceSheet(poisoned).rows[0].axes.length, 0)
  const legacy = { ...snap, result: { ...snap.result, version: "v1" } } as unknown as typeof snap
  assert.equal(priceSheet(legacy).rows.length, 0)
  assert(priceSheet(snap, "solo", "2099-01-01").historic)
  console.log("输出只含有价原问；零元不等于缺价，试点无虚构评分；旧规则、过期、转义与 CSV 边界通过。")
  assert.deepEqual(await api.customerDisplay(viewer), { sheet: null })
  await assert.rejects(
    api.releaseQuote(viewer, snap.revision, "solo"),
    (e) => e instanceof api.QuoteError && e.status === 403,
  )
  await assert.rejects(
    api.releaseQuote(
      { ...a, permissionKeys: a.permissionKeys.filter((v) => v !== "difficulty.export") },
      snap.revision,
      "solo",
    ),
    (e) => e instanceof api.QuoteError && e.status === 403,
  )
  await api.releaseQuote(a, snap.revision, "solo")
  assert.deepEqual((await api.customerDisplay(viewer)).sheet, sheet)
  assert.equal((await api.customerDisplay({ ...viewer, clientId: "other-client" })).sheet, null)
  const v2 = await api.priceQuote(a, d, snap.revision, true)
  assert.equal((await api.publishedQuote(a))?.revision, snap.revision)
  await assert.rejects(
    api.releaseQuote(a, snap.revision, "solo"),
    (e) => e instanceof api.QuoteError && e.status === 409,
  )
  await api.releaseQuote(a, v2.revision, "bundle")
  assert.equal((await api.customerDisplay(viewer)).sheet?.basis, "bundle")
  await api.releaseQuote(a, 0, "solo")
  assert.equal((await api.customerDisplay(viewer)).sheet, null)
  console.log("分客户显式展示、另存不换版、拒绝过时新发布、仅查看不能发布、收回立即生效。")
} finally {
  await rm(dir, { recursive: true, force: true })
}
