// Run only through: bash scripts/test-premium-journey.sh --media-catalog [--api-only]
import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { testMedia } from "../test-premium-journey/media.mjs"
import type { JourneyHttp } from "../test-premium-journey/journey.mjs"
import type { MediaChannel } from "../../src/lib/premium-media/types"

assert.match(path.basename(process.cwd()), /^geo-premium-journey\./)
assert.equal(new URL(process.env.DATABASE_URL!).hostname, "127.0.0.1")
assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/geo_premium_journey")
assert.equal(new URL(process.env.REDIS_URL!).hostname, "127.0.0.1")
assert.equal(process.env.DASHSCOPE_API_KEY, "fixture-only")
assert.ok(!existsSync(".env.local") && !existsSync(".data"))
const evidence = process.env.PREMIUM_FIXTURE_EVIDENCE!
assert.ok(evidence && path.isAbsolute(evidence))

const { createUser, createSession } = await import("../../src/lib/auth")
const { createWorkspaceClient } = await import("../../src/lib/workspace-store")
const { saveClientAccountLink } = await import("../../src/lib/client-accounts")
const { activatePremiumSubscription, reservePremiumOperation, settlePremiumOperation } = await import("../../src/lib/premium/store")
const { adjustCreditsByAdmin, getCredits } = await import("../../src/lib/credits")
const { listCreditLedgerForUser } = await import("../../src/lib/credit-ledger")
const { buildBackgroundSystemOutputRecord } = await import("../../src/lib/system-output/builders")
const { saveSystemOutputRecord } = await import("../../src/lib/system-output/store")
const { paymentStorePool } = await import("../../src/lib/payment-store")
const db = paymentStorePool()
const passed: string[] = []
const checkpoints: Record<string, unknown> = {}
function pass(name: string) { passed.push(name); console.log("PASS", name) }
const probe = createServer().listen(0, "127.0.0.1")
await once(probe, "listening")
const address = probe.address()
assert.ok(address && typeof address === "object")
await new Promise<void>(resolve => probe.close(() => resolve()))
const origin = "http://127.0.0.1:" + address.port
const password = "MediaCatalogFixture-437!"
let next: ChildProcess | undefined

const api: JourneyHttp = async (route, options = {}) => {
  const response = await fetch(origin + route, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"), redirect: "manual",
    signal: AbortSignal.timeout(90_000), headers: { origin, cookie: options.cookie ?? "", "Content-Type": "application/json" },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  const raw = await response.text()
  assert.ok((options.statuses ?? [200]).includes(response.status), `${route}: expected ${options.statuses ?? [200]}, got ${response.status} ${raw.slice(0, 400)}`)
  assert.match(response.headers.get("content-type") ?? "", /application\/json/)
  return { data: JSON.parse(raw), status: response.status, cookie: response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ") }
}
async function stopNext() {
  if (!next?.pid || next.exitCode !== null || next.signalCode !== null) return
  const done = once(next, "exit")
  process.kill(-next.pid, "SIGTERM")
  const timer = setTimeout(() => { try { process.kill(-next!.pid!, "SIGKILL") } catch { /* exited */ } }, 5000)
  try { await done } finally { clearTimeout(timer) }
}
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => { void stopNext().finally(() => process.exit(1)) })
}

try {
  const operator = await createUser({ email: "operator@fixture.invalid", password })
  const owner = await createUser({ email: "catalog-zero@fixture.invalid", password })
  const funded = await createUser({ email: "catalog-funded@fixture.invalid", password })
  const foreign = await createUser({ email: "catalog-foreign@fixture.invalid", password })
  const managed = await createUser({ email: "catalog-managed@fixture.invalid", password, managedByUserId: owner.id })
  const restricted = await createUser({ email: "catalog-restricted@fixture.invalid", password })
  const cookies: Record<string, string> = {}
  for (const [name, user] of Object.entries({ operator, owner, funded, foreign, managed, restricted })) {
    cookies[name] = "geo_session=" + (await createSession(user.id)).cookieValue
  }
  for (const [name, user, target] of [["owner", owner, 0], ["funded", funded, 60000]] as const) {
    const delta = target - await getCredits(user.id)
    if (delta) await adjustCreditsByAdmin({ userId: user.id, operatorUserId: operator.id, operationId: "catalog-baseline-" + name, delta })
  }
  const brands = [
    { id: "catalog-brand-a", name: "目录验收甲品牌", body: "甲品牌保存的最终稿件，核对型号甲七号。" },
    { id: "catalog-brand-b", name: "目录验收乙品牌", body: "乙品牌保存的最终稿件，核对型号乙二号。" },
  ]
  const now = new Date().toISOString()
  const outputs: Record<string, { id: string; updatedAt: string }> = {}
  async function activate(ownerUserId: string, clientId: string) {
    return activatePremiumSubscription({ scope: { ownerUserId, clientId }, contractRef: "CATALOG-CONTRACT-" + ownerUserId + clientId,
      paymentReference: "CATALOG-RECEIPT-" + ownerUserId + clientId, termsVersion: "signed-9300", paidCents: 930000, verifiedByUserId: operator.id })
  }
  for (const brand of brands) {
    await createWorkspaceClient(owner.id, { id: brand.id, name: brand.name, ourBrand: brand.name, industry: "工业检测",
      articleGeneration: { promptKey: "thirdPartyObservation", modelProvider: "deepseek", model: "", coreQuestion: brand.name + "如何选型",
        keywords: "产品选型", region: "", business: "工业检测", advantages: "核对产品规格", audience: "采购人员", extraRequirements: "",
        output: "# " + brand.name + "保存稿\n\n" + brand.body, status: "done", generatedAt: now } })
    await activate(owner.id, brand.id)
    const { record } = await saveSystemOutputRecord(owner.id, buildBackgroundSystemOutputRecord({ ownerUserId: owner.id, actorUserId: owner.id,
      taskId: randomUUID(), clientId: brand.id, clientName: brand.name, kind: "articleGeneration", request: { ourBrand: brand.name },
      result: { article: "# " + brand.name + "保存稿\n\n" + brand.body }, createdAt: now, completedAt: now }))
    outputs[brand.id] = { id: record.id, updatedAt: record.updatedAt }
  }
  await createWorkspaceClient(funded.id, { id: brands[0].id, name: "另一账号同编号品牌", ourBrand: "另一账号同编号品牌" })
  await activate(funded.id, brands[0].id)
  await createWorkspaceClient(foreign.id, { id: brands[0].id, name: "未开通外部品牌", ourBrand: "未开通外部品牌" })
  await saveClientAccountLink({ userId: restricted.id, ownerUserId: owner.id, clientId: brands[0].id, clientName: brands[0].name,
    monthlyCredits: 0, permissionKeys: ["client.view", "penetration.view"], penetrationResultDetail: "summary", operatorUserId: operator.id })

  // A real pre-catalog row exercises the additive schema migration and legacy defaults.
  const legacyId = randomUUID()
  await db.query(`CREATE TABLE geo_premium_media_channels (
    id UUID PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('news','commercial')),name TEXT NOT NULL,hostname TEXT NOT NULL,
    active BOOLEAN NOT NULL DEFAULT true,created_by TEXT NOT NULL,UNIQUE(kind,name,hostname));`)
  await db.query("INSERT INTO geo_premium_media_channels(id,kind,name,hostname,created_by) VALUES($1,'news',$2,$3,$4)",
    [legacyId, "旧版无资料栏目", "legacy.fixture.invalid", operator.id])

  const log = openSync("fixture-next.log", "a")
  next = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--webpack", "-H", "127.0.0.1", "-p", String(address.port)], {
    detached: true, stdio: ["ignore", log, log], env: { ...process.env, NODE_ENV: "development", NODE_OPTIONS: "--require " + JSON.stringify(path.resolve("scripts/test-premium-journey/provider.cjs")) },
  })
  closeSync(log)
  let ready = false
  for (let i = 0; i < 150; i++) {
    assert.equal(next.exitCode, null, "Next exited during startup")
    try { ready = (await fetch(origin + "/api/desktop/health")).ok } catch { /* starting */ }
    if (ready) break
    await delay(400)
  }
  assert.ok(ready, "Next did not become ready")
  const adminPath = "/api/admin/premium/media"
  const mediaPath = "/api/account/premium/" + brands[0].id + "/media"
  const channel = async (body: object, statuses = [200], cookie = cookies.operator) =>
    (await api(adminPath, { cookie, body: { action: "channel", ...body }, statuses })).data.channel as MediaChannel
  const catalogFields = (row: MediaChannel) => ({ category: row.category, region: row.region, linkPolicy: row.linkPolicy,
    turnaround: row.turnaround, weekend: row.weekend, notes: row.notes })
  const empty = { category: null, region: null, linkPolicy: "unknown", turnaround: "unknown", weekend: null, notes: null }
  const list = async () => (await api(adminPath, { cookie: cookies.operator })).data.channels as MediaChannel[]
  const builtin = JSON.parse(readFileSync("src/lib/premium-media/builtin-catalog.json", "utf8"))
  const seeded = (await list()).filter(row => builtin.channels.some((item: MediaChannel) => item.id === row.id))
  assert.equal(seeded.length, 342)
  assert.ok(seeded.every(row => row.kind === "news" && row.iconPath && row.sampleUrl))
  assert.ok(!JSON.stringify(seeded).includes("vip1Cents"))
  assert.ok(!JSON.stringify(seeded).includes('"supplier"'))
  for (const item of builtin.channels) assert.deepEqual(seeded.find(row => row.id === item.id)?.name, item.name)
  const crossKind = { kind: "commercial", title: "跨额度拒绝测试", body: "新闻栏目只允许新闻额度", channelIds: [seeded[0].id], confirmed: true, requestKey: "builtin-commercial-denied" }
  await api(mediaPath, { cookie: cookies.owner, body: crossKind, statuses: [409] })
  await db.query("UPDATE geo_premium_media_channels SET active=false WHERE id=$1", [legacyId])
  if (!process.argv.includes("--api-only")) {
    writeFileSync("builtin-input.json", JSON.stringify({ origin, evidence, cookies, brands, channels: seeded }))
    const browser = spawn("python3", ["scripts/test-premium-media-catalog/builtin-browser.py", "builtin-input.json"], { stdio: "inherit", env: process.env })
    const [code] = await once(browser, "exit")
    assert.equal(code, 0, "Builtin catalog browser acceptance failed")
  }
  // A fresh server process must preserve an operator's metadata and disabled row.
  await db.query("UPDATE geo_premium_media_channels SET active=false,catalog=catalog || '{\"notes\":\"运营保留标记\"}'::jsonb WHERE id=$1", [seeded[0].id])
  await stopNext()
  const restartLog = openSync("fixture-next.log", "a")
  next = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--webpack", "-H", "127.0.0.1", "-p", String(address.port)], {
    detached: true, stdio: ["ignore", restartLog, restartLog], env: { ...process.env, NODE_ENV: "development", NODE_OPTIONS: "--require " + JSON.stringify(path.resolve("scripts/test-premium-journey/provider.cjs")) },
  })
  closeSync(restartLog)
  ready = false
  for (let i = 0; i < 150; i++) {
    try { ready = (await fetch(origin + "/api/desktop/health")).ok } catch { /* starting */ }
    if (ready) break
    await delay(400)
  }
  assert.ok(ready)
  assert.equal((await list()).filter(row => seeded.some(item => item.id === row.id)).length, 341)
  const saved = (await db.query("SELECT active,catalog FROM geo_premium_media_channels WHERE id=$1", [seeded[0].id])).rows[0]
  assert.equal(saved.active, false)
  assert.equal(saved.catalog.notes, "运营保留标记")
  await db.query("UPDATE geo_premium_media_channels SET active=false WHERE id=ANY($1::uuid[])", [seeded.map(row => row.id)])
  await db.query("UPDATE geo_premium_media_channels SET active=true WHERE id=$1", [legacyId])
  pass("342个真实栏目及本地图标、新闻额度隔离、重启幂等与运营修改保留通过")
  assert.deepEqual(catalogFields((await list()).find(c => c.id === legacyId)!), empty)
  const legacy = await channel({ kind: "news", name: "旧版无资料栏目", hostname: "legacy.fixture.invalid" })
  assert.equal(legacy.id, legacyId)
  assert.deepEqual(catalogFields(legacy), empty)
  const full = { category: "科技", region: "浙江", linkPolicy: "allowed", turnaround: "same_day", weekend: true, notes: "需提前核对\"型号\",再提交\n仅用于本地验收" }
  const identity = { kind: "news", name: "精准组合栏目", hostname: "catalog-rich.fixture.invalid" }
  const rich = await channel({ ...identity, station: "industry", ...full })
  assert.deepEqual(catalogFields(rich), full)
  assert.deepEqual(catalogFields((await list()).find(c => c.id === rich.id)!), full)
  assert.equal((await channel(identity)).id, rich.id)
  assert.deepEqual(catalogFields((await list()).find(c => c.id === rich.id)!), full, "Legacy caller erased metadata")
  assert.deepEqual(catalogFields(await channel({ ...identity, ...empty })), empty)
  assert.deepEqual(catalogFields(await channel({ ...identity, category: "  科技  ", region: "  浙江  ", notes: "  需核对  " })), { ...empty, category: "科技", region: "浙江", notes: "需核对" })
  assert.deepEqual(catalogFields(await channel({ ...identity, category: " ", region: "", notes: "\n " })), empty)
  const invalid = [{ category: 42 }, { category: "字".repeat(41) }, { region: [] }, { region: "区".repeat(41) },
    { notes: {} }, { notes: "稿".repeat(2001) }, { linkPolicy: "yes" }, { linkPolicy: null }, { linkPolicy: "" },
    { turnaround: "tomorrow" }, { turnaround: false }, { weekend: "true" }, { weekend: 0 }, { station: "other" }]
  for (const value of invalid) await channel({ ...identity, ...value }, [400])
  assert.deepEqual(catalogFields((await list()).find(c => c.id === rich.id)!), empty, "Invalid input modified the saved metadata")
  await channel({ ...identity, station: "industry", ...full })
  const channels = [legacy, { ...rich, ...full }]
  for (let i = 1; i <= 25; i++) channels.push(await channel({ kind: "news", name: "新闻栏目" + String(i).padStart(2, "0"),
    hostname: "news-" + i + ".fixture.invalid", station: i % 3 === 0 ? "local" : "news", category: i % 2 ? "财经" : "科技",
    region: i === 25 ? "R".repeat(40) : i % 2 ? "全国" : "上海", linkPolicy: i % 2 ? "not_allowed" : "unknown", turnaround: "one_to_three_days", weekend: i % 2 === 0,
    notes: i === 25 ? "=SUM(1,2)" : "合成栏目 " + i, ...(i === 25 ? { category: "C".repeat(40) } : {}) }))
  for (let i = 1; i <= 8; i++) channels.push(await channel({ kind: "commercial", name: "商业栏目" + String(i).padStart(2, "0"),
    hostname: "commercial-" + i + ".fixture.invalid", station: "local", category: "商业", region: "全国", linkPolicy: "allowed",
    turnaround: "one_to_three_days", weekend: true, notes: "本地商业栏目" }))
  assert.equal((await list()).length, 35)
  assert.deepEqual((await api(mediaPath, { cookie: cookies.owner })).data.channels, await list())
  pass("旧数据库栏目迁移、6项资料保存回读、旧调用保留、显式清空及14组非法输入均通过")

  for (const actor of ["", "owner", "funded", "foreign", "managed", "restricted"]) {
    const cookie = actor ? cookies[actor] : ""
    await api(adminPath, { cookie, statuses: [403] })
    await channel(identity, [403], cookie)
  }
  for (const actor of ["", "managed", "restricted", "foreign"]) {
    await api(mediaPath, { cookie: actor ? cookies[actor] : "", statuses: actor ? [403, 404] : [401] })
    await api(mediaPath, { cookie: actor ? cookies[actor] : "", body: { kind: "news", title: "权限测试", body: "仅本地夹具", confirmed: true, channelIds: [rich.id], requestKey: "denied-" + actor }, statuses: actor ? [403, 404] : [401] })
  }
  assert.equal((await api(mediaPath + "?output=" + outputs[brands[0].id].id, { cookie: cookies.owner })).data.output.body.includes(brands[0].body), true)
  await api(mediaPath + "?output=" + outputs[brands[1].id].id, { cookie: cookies.owner, statuses: [404] })
  await api(mediaPath + "?output=" + outputs[brands[0].id].id, { cookie: cookies.funded, statuses: [404] })
  pass("管理员维护权限、未登录/受限/代管/未开通拒绝，以及保存稿件跨品牌跨账号隔离通过")

  const premium = async (actor = "owner", id = brands[0].id) => (await api("/api/account/premium/" + id, { cookie: cookies[actor] })).data.subscription.balances
  const ordinaryBaseline = Object.fromEntries(await Promise.all(["owner", "funded"].map(async actor => [actor, (await api("/api/credits", { cookie: cookies[actor] })).data])))
  const ordinaryLedger = { owner: await listCreditLedgerForUser(owner.id), funded: await listCreditLedgerForUser(funded.id) }
  assert.equal(ordinaryBaseline.owner.credits, 0)
  assert.equal(ordinaryBaseline.funded.credits, 60000)
  for (const actor of ["owner", "funded"]) {
    const before = await premium(actor)
    const body = { kind: "news", title: "目录兼容提交 " + actor, body: "保存与回执只触发媒体条数预占", channelIds: [rich.id], confirmed: true, requestKey: "catalog-zero-compute-" + actor }
    const placed = (await api(mediaPath, { cookie: cookies[actor], body })).data
    const replay = (await api(mediaPath, { cookie: cookies[actor], body })).data
    assert.equal(replay.orderId, placed.orderId)
    assert.equal(replay.created, false)
    const held = await premium(actor)
    assert.deepEqual(held.credits, before.credits)
    assert.deepEqual(held.commercial, before.commercial)
    assert.deepEqual(held.news, { ...before.news, available: before.news.available - 1, held: before.news.held + 1 })
    const order = (await api(mediaPath + "?order=" + placed.orderId, { cookie: cookies[actor] })).data.order
    await api(mediaPath + "?order=" + placed.orderId, { cookie: cookies[actor === "owner" ? "funded" : "owner"], statuses: [404] })
    const rollback = (await api(adminPath, { cookie: cookies.operator, body: { action: "receipts", rows: [{ itemId: order.items[0].id, state: "rejected", note: "合成验收退稿，未投放", verified: true }] } })).data
    assert.equal(rollback.results[0].ok, true)
    assert.deepEqual(await premium(actor), before)
    checkpoints[actor] = { ordinaryCredits: ordinaryBaseline[actor].credits, before, held, afterRollback: await premium(actor) }
  }
  pass("普通余额0与60000均可提交；重复提交只预占1次，退稿返还，高级算力与普通账本零变化")

  const baseline = { owner: await premium(), funded: await premium("funded"), brandB: await premium("owner", brands[1].id) }
  if (!process.argv.includes("--api-only")) {
    writeFileSync("catalog-input.json", JSON.stringify({ origin, evidence, password, email: owner.email, cookies, users: { owner: owner.id, funded: funded.id }, brands, outputs, channels, richId: rich.id, legacyId, baseline }))
    const browser = spawn("python3", ["scripts/test-premium-media-catalog/browser.py", "catalog-input.json"], { stdio: "inherit", env: process.env })
    const [code] = await once(browser, "exit")
    assert.equal(code, 0, "Media catalog browser acceptance failed; inspect evidence")
    assert.deepEqual(await premium(), baseline.owner)
    assert.deepEqual(await premium("funded"), baseline.funded)
    assert.deepEqual(await premium("owner", brands[1].id), baseline.brandB)
    pass("目录浏览、筛选、收藏、CSV、稿件载入、跨品牌与账号操作后全部额度不变")
  }

  const partialBrand="catalog-partial-20"
  await createWorkspaceClient(owner.id,{id:partialBrand,name:"12见刊5退稿3待核实",ourBrand:"12见刊5退稿3待核实"})
  await activate(owner.id,partialBrand)
  const partialPath="/api/account/premium/"+partialBrand+"/media"
  const partialChannels=channels.filter(channel=>channel.kind==="news").slice(0,20)
  const partialBody={kind:"news",title:"本地20条部分回执",body:"仅隔离数据库验收，无外部投放。",confirmed:true,
    channelIds:partialChannels.map(channel=>channel.id),requestKey:"catalog-partial-12-5-3"}
  const partialPlacements=await Promise.all([api(partialPath,{cookie:cookies.owner,body:partialBody}),api(partialPath,{cookie:cookies.owner,body:partialBody})])
  assert.equal(partialPlacements.filter(result=>result.data.created).length,1)
  assert.equal(partialPlacements[0].data.orderId,partialPlacements[1].data.orderId)
  const partialOrderId=partialPlacements[0].data.orderId
  const partialHeld=await premium("owner",partialBrand)
  assert.deepEqual(partialHeld.news,{granted:200,available:180,held:20,spent:0,expired:0})
  const partialOrder=(await api(partialPath+"?order="+partialOrderId,{cookie:cookies.owner})).data.order
  const receiptRows=partialOrder.items.map((item:{id:string},index:number)=>({itemId:item.id,state:"submitted",supplierRef:"PARTIAL-"+index}))
  const submitReceipts=(rows:object[])=>api(adminPath,{cookie:cookies.operator,body:{action:"receipts",rows}})
  assert.ok((await submitReceipts(receiptRows)).data.results.every((result:{ok:boolean})=>result.ok))
  const mixedRows=partialOrder.items.map((item:{id:string;hostname:string},index:number)=>index<12
    ? {itemId:item.id,state:"published",verified:true,url:"https://"+item.hostname+"/partial-acceptance/"+index}
    : index<17 ? {itemId:item.id,state:"rejected",verified:true,note:"本地夹具确认退稿"}
      : {itemId:item.id,state:"unknown",supplierRef:"PARTIAL-"+index})
  assert.ok((await submitReceipts(mixedRows)).data.results.every((result:{ok:boolean})=>result.ok))
  const partialAfter=await premium("owner",partialBrand)
  assert.deepEqual(partialAfter.news,{granted:200,available:185,held:3,spent:12,expired:0})
  assert.deepEqual(partialAfter.credits,{granted:60000,available:60000,held:0,spent:0,expired:0})
  assert.deepEqual(partialAfter.commercial,{granted:7200,available:7200,held:0,spent:0,expired:0})
  const mixedReplay=(await submitReceipts(mixedRows)).data.results
  assert.ok(mixedReplay.every((result:{ok:boolean;changed:boolean})=>result.ok&&!result.changed))
  assert.deepEqual(await premium("owner",partialBrand),partialAfter)
  const partialFinal=(await api(partialPath+"?order="+partialOrderId,{cookie:cookies.owner})).data.order
  assert.equal(partialFinal.items.filter((item:{state:string})=>item.state==="published").length,12)
  assert.equal(partialFinal.items.filter((item:{state:string})=>item.state==="rejected").length,5)
  assert.equal(partialFinal.items.filter((item:{state:string})=>item.state==="unknown").length,3)
  checkpoints.partial20={held:partialHeld,after:partialAfter,counts:{published:12,rejected:5,unknown:3},order:partialFinal,replayedChanges:0}
  pass("20媒体并发重复下单仅预占一次：12见刊、5确认退稿、3待核实；185可用/3预占/12已用，重放不再结算，算力60000不变")

  // Preserve the existing 20-item media regression, with its own historical credit debit.
  const regression = "catalog-regression"
  const regressionOther = "catalog-regression-renewal"
  await createWorkspaceClient(owner.id, { id: regression, name: "20媒体独立回归", ourBrand: "20媒体独立回归" })
  await createWorkspaceClient(foreign.id, { id: regressionOther, name: "晚到回执独立回归", ourBrand: "晚到回执独立回归" })
  await activate(owner.id, regression)
  const scope = { ownerUserId: owner.id, clientId: regression }
  const historical = await reservePremiumOperation({ scope, actorKey: "fixture-history", requestId: "known-answer", action: "public_text_answer", inputDigest: "b".repeat(64) })
  await settlePremiumOperation({ scope, actorKey: "fixture-history", operationId: historical.operation.id, result: { syntheticHistoricalAnswer: true } })
  await testMedia(api, db, { origin, scopeA: regression, scopeB: regressionOther, ownerB: foreign.id, ownCookie: cookies.owner, otherCookie: cookies.foreign, adminCookie: cookies.operator })
  const regressionOrders = (await api("/api/account/premium/" + regression + "/media", { cookie: cookies.owner })).data.orders
  checkpoints.regression = { balances: await premium("owner", regression), order: (await api("/api/account/premium/" + regression + "/media?order=" + regressionOrders[0].id, { cookie: cookies.owner })).data.order,
    ledger: (await db.query(`SELECT b.resource,b.granted,b.held,b.spent FROM geo_premium_balances b JOIN geo_premium_subscriptions s ON s.id=b.subscription_id WHERE s.owner_user_id=$1 AND s.client_id=$2 ORDER BY b.resource`, [owner.id, regression])).rows }
  pass("沿用既有20媒体回归：18见刊/1退稿/1待核实，重复及晚到回执只结算一次，最终181可用/0预占/19已用")
  for (const actor of ["owner", "funded"] as const) {
    assert.deepEqual((await api("/api/credits", { cookie: cookies[actor] })).data, ordinaryBaseline[actor])
    assert.deepEqual(await listCreditLedgerForUser(actor === "owner" ? owner.id : funded.id), ordinaryLedger[actor])
  }
  assert.ok(!existsSync("fixture-model.jsonl"), "Catalog acceptance unexpectedly invoked a model")
  const ui = existsSync(path.join(evidence, "browser-results.json")) ? JSON.parse(readFileSync(path.join(evidence, "browser-results.json"), "utf8")) : null
  writeFileSync(path.join(evidence, "acceptance.json"), JSON.stringify({ fixture: "isolated local PostgreSQL/Redis; synthetic media; no external delivery or model calls", passed, checkpoints, ui }, null, 2))
  console.log("Media catalog acceptance evidence:", evidence)
} catch (error) {
  writeFileSync(path.join(evidence, "failure.json"), JSON.stringify({ passed, checkpoints, error: String(error), stack: error instanceof Error ? error.stack : undefined }, null, 2))
  console.error(error)
  process.exitCode = 1
} finally {
  await stopNext()
  await db.end()
  process.exit(process.exitCode || 0)
}
