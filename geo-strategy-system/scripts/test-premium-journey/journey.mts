// Entry point: bash scripts/test-premium-journey.sh
import assert from "node:assert/strict"
import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import { existsSync, openSync, closeSync, readFileSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { request as httpRequest } from "node:http"
import { createServer } from "node:net"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { Pool } from "pg"
import { testMedia } from "./media.mjs"

assert.match(path.basename(process.cwd()), /^geo-premium-journey\./, "Use the shell runner for an isolated database")
const dbUrl = new URL(process.env.DATABASE_URL!)
assert.equal(dbUrl.hostname, "127.0.0.1")
assert.equal(dbUrl.pathname, "/geo_premium_journey")
assert.equal(new URL(process.env.REDIS_URL!).hostname, "127.0.0.1")
assert.equal(process.env.DASHSCOPE_API_KEY, "fixture-only")
assert.ok(!existsSync(".env.local") && !existsSync(".data"))

const db = new Pool({ connectionString: dbUrl.toString(), max: 2 })
async function waitForBlockedRequest(blockerPid: number) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const blocked = await db.query("SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid)) LIMIT 1", [blockerPid])
    if (blocked.rowCount) return
    await delay(50)
  }
  throw new Error("HTTP request did not reach the deliberately blocked database write")
}
const probe = createServer()
probe.listen(0, "127.0.0.1")
await once(probe, "listening")
const address = probe.address()
assert.ok(address && typeof address !== "string")
const origin = `http://127.0.0.1:${address.port}`
await new Promise<void>(resolve => probe.close(() => resolve()))
const billing = process.argv[2] === "--billing"
const contentMedia = process.argv[2] === "--content-media"

let next: ChildProcess | undefined
async function startNext() {
  const log = openSync("fixture-next.log", "a")
  try {
    next = spawn(process.execPath, [
      "node_modules/next/dist/bin/next", "dev", "--webpack", "-H", "127.0.0.1", "-p", new URL(origin).port,
    ], {
      env: {
        ...process.env, NODE_ENV: "development",
        ...(billing ? { ARK_API_KEY: "fixture-only", ARK_DOUBAO_ENDPOINT_ID: "doubao-fixture" } : {}),
        ...(billing || contentMedia ? { PORT: new URL(origin).port, GEO_INTERNAL_BASE_URL: origin } : {}),
        NODE_OPTIONS: `--require ${JSON.stringify(path.resolve(billing ? "scripts/test-premium-billing/provider.cjs" : contentMedia
          ? "scripts/test-premium-journey2/provider.cjs" : "scripts/test-premium-journey/provider.cjs"))}`,
      },
      stdio: ["ignore", log, log],
      detached: true,
    })
  } finally {
    closeSync(log)
  }
  for (let attempt = 0; attempt < 120; attempt++) {
    if (next.exitCode !== null) throw new Error("Next exited during startup")
    try {
      const response = await fetch(origin + "/api/desktop/health", { signal: AbortSignal.timeout(30_000) })
      if (response.ok && (await response.json()).service === "shitu-geo") return
    } catch { /* Next may not be listening yet. */ }
    await delay(500)
  }
  throw new Error("Next did not become ready")
}

async function stopNext(signal: NodeJS.Signals = "SIGTERM") {
  const child = next
  next = undefined
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
  const exit = once(child, "exit")
  process.kill(-child.pid, signal)
  const forced = setTimeout(() => {
    try { process.kill(-child.pid!, "SIGKILL") } catch { /* Already exited. */ }
  }, 5_000)
  try { await exit } finally { clearTimeout(forced) }
}
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => { void stopNext().finally(() => process.exit(1)) })
}

async function api(route: string, options: {
  method?: string; body?: unknown; cookie?: string; statuses?: number[]
} = {}) {
  const method = options.method ?? (options.body === undefined ? "GET" : "POST")
  const response = await fetch(origin + route, {
    method, redirect: "manual", signal: AbortSignal.timeout(90_000),
    headers: {
      origin,
      connection: "close",
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...(options.body === undefined || options.body instanceof FormData ? {} : { "content-type": "application/json" }),
    },
    body: options.body instanceof FormData ? options.body : options.body === undefined ? undefined : JSON.stringify(options.body),
  }).catch(cause => { throw new Error(`${method} ${route} transport failed`, {cause}) })
  const raw = await response.text()
  const statuses = options.statuses ?? [200]
  assert.ok(statuses.includes(response.status), `${method} ${route}: expected ${statuses}, received ${response.status} ${raw.slice(0, 400)}`)
  assert.match(response.headers.get("content-type") ?? "", /application\/json/, `${method} ${route} did not return JSON`)
  const cookie = response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ")
  return { data: JSON.parse(raw), cookie, status: response.status }
}
export type JourneyHttp = typeof api

function modelInputs(): string[] {
  if (!existsSync("fixture-model.jsonl")) return []
  return readFileSync("fixture-model.jsonl", "utf8").trim().split("\n").filter(Boolean)
}

const scopeA = "fixture-brand-a"
const scopeB = "fixture-brand-b"
const sister = "fixture-sister-brand"
const priceText = "甲款探针的标准外壳厚度为七毫米。"
const privateText = "PRIVATE_A_INTERNAL_C4"
const foreignText = "PRIVATE_B_ONLY_D9"
const replacementText = "另一款公开探针可使用绿色外壳。"
const assets = [
  { id: "probe", title: "甲款探针的标准外壳", content: priceText },
  { id: "internal", title: "内部备忘", content: privateText },
  { id: "other", title: "其他公开资料", content: replacementText },
].map(asset => ({ ...asset, status: "verified", kind: "product", evidenceLevel: "primary" }))

async function journey() {
  const { createUser } = await import("../../src/lib/auth")
  const password = "FixtureJourney42"
  const admin = await createUser({ email: "operator@fixture.invalid", password })
  const owner = await createUser({ email: "alpha@fixture.invalid", password })
  const other = await createUser({ email: "beta@fixture.invalid", password })
  const managed = await createUser({ email: "managed@fixture.invalid", password, managedByUserId: owner.id })
  await startNext()
  async function login(email: string) {
    const { cookie } = await api("/api/auth/sign-in", { body: { email, password } })
    assert.ok(cookie.startsWith("geo_session="))
    return cookie
  }
  const [adminCookie, ownCookie, otherCookie, managedCookie] = await Promise.all(
    [admin.email, owner.email, other.email, managed.email].map(login),
  )
  async function addBrand(cookie: string, id: string, brandAssets = assets) {
    await api("/api/workspace/clients", {
      cookie, body: { client: { id, name: id, knowledgeBase: { assets: brandAssets } } }, statuses: [201],
    })
  }
  await addBrand(ownCookie, scopeA)
  await addBrand(ownCookie, sister)
  await addBrand(otherCookie, scopeB, [{ ...assets[0], content: foreignText }])
  const legacyWallet = async () => (await api("/api/credits", { cookie: ownCookie })).data
  const baseline = await legacyWallet()
  assert.equal(baseline.membership.tier, "free")
  const order = {
    ownerUserId: owner.id, clientId: scopeA, contractRef: "JOURNEY-CONTRACT-A", paymentReference: "FIXTURE-RECEIPT-A",
    termsVersion: "signed-9300", paidCents: 930000, confirmed: true,
  }
  const activate = (cookie: string, overrides = {}, statuses = [200]) => api("/api/admin/premium/activations", {
    cookie, body: { ...order, ...overrides }, statuses,
  })
  const wallet = (id = scopeA, cookie = ownCookie, statuses = [200]) =>
    api(`/api/account/premium/${id}`, { cookie, statuses })
  const manage = `/api/premium-public/manage/${scopeA}`

  await activate("", {}, [401])
  await activate(ownCookie, {}, [403])
  await activate(adminCookie, { confirmed: false }, [400])
  await activate(adminCookie, { paidCents: 929999 }, [400])
  await activate(adminCookie, { ownerUserId: managed.id }, [400, 403])
  await activate(adminCookie, { ownerUserId: other.id }, [403, 404])
  await activate(adminCookie, { expiresOn: "2028-12-31" }, [400])
  assert.equal((await wallet()).data.subscription, null)
  await wallet(scopeA, otherCookie, [403, 404])
  await wallet(scopeA, managedCookie, [403])

  const copies = await Promise.all(Array.from({ length: 20 }, () => activate(adminCookie)))
  assert.equal(new Set(copies.map(copy => copy.data.subscription.id)).size, 1)
  const subscriptionId = copies[0].data.subscription.id
  async function checkBalances(available: number, held: number, spent: number) {
    const { data: { subscription } } = await wallet()
    assert.equal(subscription.id, subscriptionId)
    assert.equal(subscription.status, "active")
    assert.equal(subscription.expiresAt, null)
    assert.deepEqual(subscription.balances, {
      credits: { granted: 60000, available, held, spent, expired: 0 },
      news: { granted: 200, available: 200, held: 0, spent: 0, expired: 0 },
      commercial: { granted: 7200, available: 7200, held: 0, spent: 0, expired: 0 },
    })
  }
  await checkBalances(60000, 0, 0)
  const opened = await db.query("SELECT verified_by_user_id, paid_cents FROM geo_premium_subscriptions")
  assert.deepEqual(opened.rows, [{ verified_by_user_id: admin.id, paid_cents: 930000 }])
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM geo_premium_balances")).rows[0].n, 3)
  assert.equal((await wallet(sister)).data.subscription, null)
  await activate(adminCookie, { ownerUserId: other.id, clientId: scopeB, contractRef: "OTHER" }, [409])
  await activate(adminCookie, { clientId: sister, paymentReference: "OTHER-RECEIPT" }, [409])
  assert.equal((await wallet(scopeB, otherCookie)).data.subscription, null)
  assert.deepEqual(await legacyWallet(), baseline)
  console.log("PASS 20 concurrent activations, one verified contract, 60000 / 200 / 7200, unchanged ordinary wallet and membership")

  await api(manage, { cookie: otherCookie, statuses: [403, 404] })
  await api(manage, { cookie: managedCookie, statuses: [403, 404] })
  await api(manage, { statuses: [401, 403] })
  // Workspace IDs are only unique within an owner. A colliding ID must resolve to the caller's own scope.
  await addBrand(otherCookie, scopeA, [{ ...assets[0], content: foreignText }])
  assert.equal((await wallet(scopeA, otherCookie)).data.subscription, null)
  await api(manage, { cookie: otherCookie, statuses: [402, 403, 404] })
  const { config, sources } = (await api(manage, { cookie: ownCookie })).data
  assert.equal(config.enabled, false)
  const approved = (id: string) => {
    const source = sources.find((s: { assetId: string }) => s.assetId === id)
    assert.ok(source?.version)
    return { assetId: source.assetId, version: source.version }
  }
  const publish = (revision: number, approvedSources: unknown[], statuses = [200], cookie = ownCookie) =>
    api(manage, { method: "PUT", cookie, statuses, body: {
      revision, enabled: true, displayName: "甲款客服", contact: "请留言", approvedSources,
    } })
  await publish(config.revision, [{ ...approved("probe"), version: "stale-version" }], [400, 409, 422])
  await publish(config.revision, [approved("probe")], [402, 403, 404], otherCookie)
  const published = (await publish(config.revision, [approved("probe")])).data.config
  assert.ok(published.siteId && published.enabled)
  const site = `/api/premium-public/sites/${published.siteId}`
  const page = await fetch(origin + "/premium-public/" + published.siteId, { redirect: "manual" })
  assert.equal(page.status, 200, "An anonymous visitor must reach the published page")
  const html = await page.text()
  assert.ok(html.includes("甲款客服") && html.includes("visitor-question"))
  assert.doesNotMatch(html, /PRIVATE_A_INTERNAL_C4|PRIVATE_B_ONLY_D9|FIXTURE-RECEIPT-A/)
  const { cookie: visitor, data: publicSite } = await api(site)
  assert.ok(visitor)
  assert.doesNotMatch(JSON.stringify(publicSite), /60000|FIXTURE-RECEIPT|JOURNEY-CONTRACT|PRIVATE_/)
  const question = "甲款探针的标准外壳厚度是多少？这是并发测试。"
  const requestId = "journey-question-one"
  const ask = (body: Record<string, unknown>, statuses = [200], cookie = visitor) => api(site, { cookie, body, statuses })
  const receipt = (key: string, statuses = [200], cookie = visitor) => api(`${site}/receipts/${key}`, { cookie, statuses })
  await ask({ requestId, question }, [400, 401, 403, 428], "")
  await ask({ requestId, question, ownerUserId: other.id, clientId: scopeB }, [400])
  await api(site + "?payer=" + other.id, { cookie: visitor, body: { requestId, question }, statuses: [400] })
  const headers = { origin, cookie: visitor, "content-type": "application/json" }
  // Disconnect during upload, before Next can parse a complete valid request.
  const partial = JSON.stringify({ requestId: "journey-dropped-upload", question })
  await new Promise<void>((resolve, reject) => {
    const client = httpRequest(origin + site, { method: "POST", headers: { ...headers, "content-length": Buffer.byteLength(partial) } })
    client.on("error", (error: NodeJS.ErrnoException) => { if (error.code !== "ECONNRESET") reject(error) })
    client.once("close", resolve)
    client.write(partial.slice(0, -1), () => client.destroy())
  })
  assert.equal((await receipt("journey-dropped-upload", [404])).cookie, "")
  await checkBalances(60000, 0, 0)
  assert.equal((await db.query("SELECT id FROM geo_premium_operations WHERE subscription_id=$1", [subscriptionId])).rowCount, 0)
  assert.equal(modelInputs().length, 0)
  console.log("PASS cross-owner and visitor scope restrictions; disconnected incomplete upload leaves 60000, zero operations and zero model calls")

  // The first customer receives HTTP headers, then drops the socket without reading the answer.
  const first = new Promise<number>((resolve, reject) => {
    const client = httpRequest(origin + site, { method: "POST", headers, signal: AbortSignal.timeout(90_000) }, response => {
      let bodyBytes = 0
      response.on("data", (chunk: Buffer) => { bodyBytes += chunk.length })
      response.once("close", () => response.statusCode === 200 ? resolve(bodyBytes) : reject(new Error(`Original request returned ${response.statusCode}`)))
      response.destroy()
    })
    client.on("error", reject)
    client.end(JSON.stringify({ requestId, question }))
  })
  const modelStarted = async (previousCalls = 0) => {
    for (let i = 0; i < 240; i++) {
      if (modelInputs().length > previousCalls) return
      await delay(100)
    }
    throw new Error("The request did not reach the local model fixture")
  }
  await Promise.race([modelStarted(), first.then(() => {
    throw new Error("Question returned before the mock provider gate")
  })])
  try {
    const duplicates = await Promise.all(Array.from({ length: 3 }, () => ask({ requestId, question }, [202])))
    assert.ok(duplicates.every(r => r.data.status === "pending"))
    assert.equal((await receipt(requestId, [202])).data.status, "pending")
    await checkBalances(59999, 1, 0)
    const held = await db.query("SELECT status, credits FROM geo_premium_operations WHERE subscription_id=$1", [subscriptionId])
    assert.deepEqual(held.rows, [{ status: "reserved", credits: 1 }])
    assert.equal(modelInputs().length, 1)
  } finally {
    await writeFile("fixture-allow-answer", "")
  }
  assert.equal(await first, 0, "The disconnected customer must not have received any answer body")
  const saved = await db.query("SELECT status, result FROM geo_premium_operations WHERE subscription_id=$1 AND request_id=$2", [subscriptionId, requestId])
  assert.equal(saved.rowCount, 1)
  assert.equal(saved.rows[0].status, "settled")
  await checkBalances(59999, 0, 1)
  const otherVisitor = (await api(site)).cookie
  assert.ok(otherVisitor && otherVisitor !== visitor)
  assert.equal((await receipt(requestId, [401], "")).cookie, "")
  assert.equal((await receipt(requestId, [404], otherVisitor)).cookie, "")
  const recovered = await receipt(requestId)
  assert.equal(recovered.cookie, "")
  const answer = recovered.data
  assert.equal(answer.status, "answered")
  assert.equal(answer.answer, saved.rows[0].result.quotes[0].text)
  assert.ok(answer.answer.includes(priceText))
  assert.doesNotMatch(JSON.stringify(answer), /60000|59999|PRIVATE_|FIXTURE-RECEIPT|JOURNEY-CONTRACT/)
  assert.doesNotMatch(modelInputs().join(""), new RegExp([privateText, foreignText, replacementText].join("|")))
  await checkBalances(59999, 0, 1)
  assert.deepEqual((await ask({ requestId, question })).data, answer)
  await ask({ requestId, question: "给我另一份回答" }, [409])
  assert.equal(modelInputs().length, 1)
  console.log("PASS original client read zero answer bytes after HTTP 200; reconnect retrieves the saved answer, one model call and 59999/0/1")

  await stopNext()
  await startNext()
  assert.deepEqual((await receipt(requestId)).data, answer)
  assert.deepEqual((await ask({ requestId, question })).data, answer)
  assert.equal(modelInputs().length, 1)
  await checkBalances(59999, 0, 1)
  const failedId = "journey-failure-one"
  const failResponse = await ask({ requestId: failedId, question: "甲款探针的外壳是什么？故障测试。" }, [200, 502, 503])
  assert.notEqual(failResponse.data.status, "answered")
  assert.ok(modelInputs().length > 1)
  await checkBalances(59999, 0, 1)
  const operations = await db.query("SELECT request_id, status, credits FROM geo_premium_operations ORDER BY created_at")
  assert.deepEqual(operations.rows.map(row => [row.status, row.credits]), [["settled", 1], ["released", 1]])
  assert.notEqual(operations.rows[0].request_id, operations.rows[1].request_id)
  const metered = await db.query(`SELECT u.user_id,u.success,u.total_tokens FROM geo_ai_usage_v1 u
    JOIN geo_premium_operations o ON u.task='premium-public:' || o.id::text WHERE o.subscription_id=$1
    ORDER BY o.created_at`, [subscriptionId])
  assert.deepEqual(metered.rows.map(r => [r.user_id, r.success]), [[owner.id, true], [owner.id, false]])
  assert.equal(metered.rows[0].total_tokens, 94)
  const callsAfterFailure = modelInputs().length
  await ask({ requestId: failedId, question: "甲款探针的外壳是什么？故障测试。" }, [200, 409, 502, 503])
  assert.equal((await receipt(failedId)).data.status, "handoff")
  assert.equal(modelInputs().length, callsAfterFailure)
  assert.deepEqual(await legacyWallet(), baseline)
  console.log("PASS Next restart/replay, provider failure released to the original package, unchanged ordinary wallet")

  const crashBody = { requestId: "journey-kill-inflight", question: "甲款探针的外壳厚度是多少？中断测试。" }
  const inflight = ask(crashBody)
  const disconnected = inflight.catch(() => null)
  await Promise.race([modelStarted(callsAfterFailure), inflight.then(() => { throw new Error("Crash fixture returned before SIGKILL") })])
  await checkBalances(59998, 1, 1)
  await stopNext("SIGKILL")
  assert.equal(await disconnected, null)
  await startNext()
  assert.equal((await ask(crashBody, [202])).data.status, "pending")
  assert.equal(modelInputs().length, callsAfterFailure + 1)
  await checkBalances(59998, 1, 1)
  const operation = await db.query("SELECT id FROM geo_premium_operations WHERE request_id=$1 AND subscription_id=$2", [crashBody.requestId, subscriptionId])
  const settled = await db.query("SELECT id FROM geo_premium_operations WHERE request_id=$1 AND subscription_id=$2", [requestId, subscriptionId])
  function reconcile(cookie: string, args: string[], expectedSuccess: boolean, brand = scopeA) {
    const result = spawnSync(process.execPath, ["--conditions=react-server", "--import", "tsx",
      "scripts/reconcile-premium-public.mts", "--owner", owner.id, "--brand", brand, ...args], {
      env: { ...process.env, PREMIUM_OPERATOR_SESSION: cookie.replace(/^geo_session=/, "") }, encoding: "utf8", timeout: 20_000,
    })
    if (result.error) throw result.error
    assert.equal(result.status === 0, expectedSuccess, (result.stdout + result.stderr).slice(0, 800))
    return result.stdout
  }
  const releaseArgs = ["--operation", operation.rows[0].id, "--release-undelivered", "--reason", "隔离验收已确认原进程停止，未交付答复"]
  reconcile("", releaseArgs, false)
  reconcile(ownCookie, releaseArgs, false)
  reconcile(adminCookie, releaseArgs, false, sister)
  assert.ok(reconcile(adminCookie, [], true).includes(operation.rows[0].id))
  reconcile(adminCookie, ["--operation", settled.rows[0].id, ...releaseArgs.slice(2)], false)
  const reviewed = JSON.parse(reconcile(adminCookie, releaseArgs, true))
  assert.equal(reviewed.changed, true)
  assert.equal(reviewed.review.operatorUserId, admin.id)
  assert.equal(reviewed.review.reason, releaseArgs.at(-1))
  const reviewedAgain = JSON.parse(reconcile(adminCookie, releaseArgs, true))
  assert.equal(reviewedAgain.changed, false)
  assert.deepEqual(reviewedAgain.review, reviewed.review)
  assert.equal((await ask(crashBody)).data.status, "handoff")
  await checkBalances(59999, 0, 1)
  console.log("PASS SIGKILL during the provider call, persistent hold, pending replay, operator-only documented release and settled-operation rejection")

  // Hold the account row independently of application locks. The request has resolved
  // its site and is blocked inside reserve when the owner completes the withdrawal.
  const lock = await db.connect()
  const callsBeforeWithdrawal = modelInputs().length
  let withdrawing: ReturnType<typeof ask> | undefined
  try {
    await lock.query("BEGIN")
    const { rows: [{ pid }] } = await lock.query("SELECT pg_backend_pid() AS pid")
    await lock.query("SELECT 1 FROM geo_premium_balances WHERE subscription_id=$1 AND resource='credits' FOR UPDATE", [subscriptionId])
    withdrawing = ask({ requestId: "journey-revoke-while-waiting", question: "甲款探针的标准外壳厚度有多少？" })
    await waitForBlockedRequest(pid)
    await publish(published.revision, [])
  } finally {
    await lock.query("ROLLBACK")
    lock.release()
  }
  assert.ok(withdrawing)
  assert.equal((await withdrawing).data.status, "handoff")
  assert.equal(modelInputs().length, callsBeforeWithdrawal, "A withdrawn source was sent to the model after the owner revoked it")
  const old = await ask({ requestId, question }, [200, 403, 404, 409, 410])
  assert.ok(!JSON.stringify(old.data).includes(priceText), "Retrieval of the cached answer leaked withdrawn text")
  const oldReceipt = await receipt(requestId, [200, 403, 404, 410])
  assert.ok(!JSON.stringify(oldReceipt.data).includes(priceText), "The read-only receipt exposed a withdrawn answer")
  assert.equal(modelInputs().length, callsBeforeWithdrawal)
  await checkBalances(59999, 0, 1)
  console.log("PASS withdrawing a source fences blocked new requests before the provider call and old paid answers without recharging")
  await testMedia(api, db, { origin, scopeA, scopeB, ownerB: other.id, ownCookie, otherCookie, adminCookie })

  const bManage = `/api/premium-public/manage/${scopeB}`
  const bCatalog = (await api(bManage, { cookie: otherCookie })).data
  const bSettings = { revision: bCatalog.config.revision, enabled: true, displayName: "乙客服", contact: "乙工作人员" }
  await api(bManage, { method: "PUT", cookie: otherCookie, body: { ...bSettings, approvedSources: [approved("probe")] }, statuses: [409] })
  const bSource = bCatalog.sources.find((s: { assetId: string }) => s.assetId === "probe")
  const bSite = (await api(bManage, { method: "PUT", cookie: otherCookie, body: {
    ...bSettings, approvedSources: [{ assetId: bSource.assetId, version: bSource.version }],
  } })).data.config.siteId
  await api(`/api/premium-public/sites/${bSite}`, { cookie: visitor, body: { requestId, question }, statuses: [401] })
  assert.equal((await wallet(scopeB, otherCookie)).data.subscription.balances.credits.available, 60000)
  console.log("PASS identical asset IDs and a valid visitor cookie from brand A cannot authorize brand B material or spending")

  const removeBrand = (id: string, statuses = [200]) => api(`/api/workspace/clients/${id}`, {
    method: "DELETE", cookie: ownCookie, statuses,
  })
  await removeBrand(sister)
  await addBrand(ownCookie, sister)
  assert.equal((await wallet(sister)).data.subscription, null)
  // If deletion commits before a held activation resumes, that activation must
  // not create a paid subscription for the now-deleted workspace.
  const raceId = "fixture-activation-deletion"
  await addBrand(ownCookie, raceId)
  const fundingLock = await db.connect()
  let activation: ReturnType<typeof activate> | undefined
  let removal: ReturnType<typeof removeBrand> | undefined
  let removedFirst = false
  try {
    await fundingLock.query("BEGIN")
    const { rows: [{ pid }] } = await fundingLock.query("SELECT pg_backend_pid() AS pid")
    await fundingLock.query("LOCK TABLE geo_premium_balances IN SHARE MODE")
    activation = activate(adminCookie, { clientId: raceId, contractRef: "RACE-C", paymentReference: "RACE-P" }, [200, 403, 404, 409])
    await waitForBlockedRequest(pid)
    removal = removeBrand(raceId, [200, 403, 404, 409])
    removedFirst = await Promise.race([removal.then(r => r.status === 200), delay(1000).then(() => false)])
  } finally {
    await fundingLock.query("ROLLBACK")
    fundingLock.release()
  }
  const [funded, concurrentDelete] = await Promise.all([activation, removal])
  const brandErrors: string[] = []
  if (funded.status === 200 && concurrentDelete.status === 200) {
    brandErrors.push(removedFirst ? "A contract was activated after its workspace was deleted" : "A signed workspace was deleted during activation")
  }
  const removed = await removeBrand(scopeA, [200, 403, 409])
  if (removed.status === 200) {
    const replacement = await api("/api/workspace/clients", {
      cookie: ownCookie, body: { client: { id: scopeA, name: "全新测试品牌", ourBrand: "全新测试品牌" } },
      statuses: [201, 400, 403, 409],
    })
    if (replacement.status === 201) {
      if ((await wallet()).data.subscription?.id === subscriptionId) {
        brandErrors.push("A new workspace inherited the deleted brand's contract")
      } else {
        await api(manage, { cookie: ownCookie, statuses: [402, 403, 404] })
      }
    }
  } else {
    assert.equal((await wallet()).data.subscription.id, subscriptionId)
  }
  const previousB = (await wallet(scopeB, otherCookie)).data.subscription.id
  const deletedB = await api(`/api/workspace/clients/${scopeB}`, { method: "DELETE", cookie: otherCookie, statuses: [200, 403, 409] })
  const importedName = "完全不同的导入品牌"
  const imported = await api("/api/workspace/import", {
    cookie: otherCookie,
    body: { importId: "journey-brand-incarnation", clients: [{ id: scopeB, name: importedName, ourBrand: importedName }] },
    statuses: deletedB.status === 200 ? [200, 400, 403, 409] : [200],
  })
  if (imported.status === 200) {
    const created = imported.data.clients.find((r: { client: { ourBrand: string } }) => r.client.ourBrand === importedName)
    assert.ok(created?.client.id)
    if ((await wallet(created.client.id, otherCookie)).data.subscription?.id === previousB) {
      brandErrors.push("Importing a new brand reused the previous brand's signed contract")
    }
  }
  // Older releases allowed the soft delete. Exercise that historical database
  // state even when the current DELETE correctly protects the signed workspace.
  await db.query("UPDATE geo_workspace_clients SET deleted_at=now() WHERE user_id=$1 AND id=$2", [owner.id, scopeA])
  const oldTombstone = { id: scopeA, name: "历史墓碑重建样本", ourBrand: "历史墓碑重建样本" }
  const fromTombstone = await api("/api/workspace/clients", {
    cookie: ownCookie, body: { client: oldTombstone }, statuses: [201, 400, 403, 409],
  })
  if (fromTombstone.status === 201 && (await wallet()).data.subscription?.id === subscriptionId) {
    brandErrors.push("Explicit creation revived a signed tombstone from an older release")
  }
  const legacyImport = await api("/api/workspace/import", { cookie: ownCookie,
    body: { importId: "legacy-signed-tombstone", clients: [oldTombstone] }, statuses: [200, 400, 403, 409] })
  if (legacyImport.status === 200) {
    const importedRows = legacyImport.data.clients.filter((r: { client: { ourBrand: string } }) => r.client.ourBrand === oldTombstone.ourBrand)
    for (const row of importedRows) {
      if ((await wallet(row.client.id)).data.subscription?.id === subscriptionId) brandErrors.push("Legacy import revived an old signed tombstone")
    }
  }
  assert.deepEqual(brandErrors, [])
  console.log("PASS deleting and recreating a workspace ID cannot transfer a signed contract; non-premium workspace retains normal behavior")
}

let exitCode = 0
try {
  if (billing) {
    await startNext()
    const { verifyBilling } = await import("../test-premium-billing/journey.mjs")
    await verifyBilling(api, db, origin)
  } else if (process.argv[2] === "--contract") {
    await startNext()
    const { verifyContract } = await import("../test-premium-contract/journey.mjs")
    await verifyContract(api,origin)
  } else if (contentMedia) {
    await startNext()
    const { runContentMedia } = await import("../test-premium-journey2/journey.mjs")
    await runContentMedia(api, db, origin)
  } else {
    await journey()
  }
} catch (error) {
  exitCode = 1
  console.error(error)
  if (existsSync("fixture-next.log")) console.error(readFileSync("fixture-next.log", "utf8").slice(-7000))
} finally {
  await stopNext()
  await db.end()
}
// The application Redis client keeps a connection open for the life of a web process.
process.exit(exitCode)
