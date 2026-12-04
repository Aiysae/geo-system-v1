import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { unlink, writeFile } from "node:fs/promises"
import { setTimeout as delay } from "node:timers/promises"
import { save, until, type Fixture } from "./harness.mjs"
import type { GeoWorkflowInput, GeoWorkflowRun, GeoWorkflowStepKind } from "../../src/lib/geo-workflow/types"

const step = (run: GeoWorkflowRun, id: GeoWorkflowStepKind) => run.steps.find(item => item.id === id)!
const calls = (name: string, file = "workflow-provider.jsonl") => existsSync(file)
  ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(call => call.name === name) : []

export async function runRecoveryScenarios(f: Fixture, base: GeoWorkflowInput, pass: (message: string) => void) {
  const get = async (id: string, cookie = f.ownCookie) => (await f.api("/api/geo-workflows/" + id, { cookie })).data.run as GeoWorkflowRun
  const change = async (id: string, action: "pause" | "resume" | "cancel", cookie = f.ownCookie) =>
    (await f.api("/api/geo-workflows/" + id, { cookie, method: "PATCH", body: { action } })).data.run as GeoWorkflowRun
  const create = async (input: GeoWorkflowInput, cookie = f.ownCookie) =>
    (await f.api("/api/geo-workflows", { cookie, body: input, statuses: [200, 202] })).data.run as GeoWorkflowRun
  const wait = (id: string, predicate: (run: GeoWorkflowRun) => boolean, label: string, cookie = f.ownCookie) =>
    until(async () => { const run = await get(id, cookie); return predicate(run) ? run : false }, label, 180_000)
  const draftInput = (): GeoWorkflowInput => ({ ...base, requestId: randomUUID(), knowledge: { mode: "reuse" }, publishMode: "drafts",
    accountIds: [], publishAuthorized: false, retestDelayHours: 0 })

  const beforeCancel = await f.wallet()
  const draftCount = calls("article-draft", "billing-provider.jsonl").length
  await writeFile("billing-hold-article", "hold")
  const cancellationInput = draftInput()
  let cancelled: GeoWorkflowRun
  try {
    const run = await create(cancellationInput)
    await until(async () => {
      const current = await get(run.id)
      assert.ok(!["blocked", "failed"].includes(current.status), current.error)
      return calls("article-draft", "billing-provider.jsonl").length > draftCount
    }, "article cancellation hold", 180_000)
    const held = await f.wallet()
    assert.equal(held.credits.held, 8)
    await change(run.id, "cancel")
    cancelled = await wait(run.id, current => current.status === "cancelled", "workflow cancellation")
    const article = step(cancelled, "content").children.find(child => child.kind === "articleBatch")!
    const { getOwnedStoredArticleBatch } = await import("../../src/lib/article-batches/store")
    const batch = await getOwnedStoredArticleBatch(article.id, f.owner.id)
    assert.ok(batch?.items.length === 1)
    const rows = await f.db.query("SELECT action,credits,status FROM geo_premium_operations WHERE request_id=$1", [batch.items[0].requestId])
    assert.deepEqual(rows.rows, [{ action: "articleSelectionPitfallGuide", credits: 8, status: "released" }])
    const after = await f.wallet()
    assert.equal(after.credits.held, 0)
    assert.equal(after.credits.spent - beforeCancel.credits.spent, 1, "Only completed baseline (1) remains charged; existing writing topics skip strategy")
    assert.equal((await create(cancellationInput)).id, cancelled.id)
    assert.deepEqual(await f.wallet(), after)
    assert.equal(await f.getCredits(f.owner.id), 0)
    assert.equal(step(cancelled, "transfer").children.length, 0)
    await save("article-cancellation", { run: cancelled, held, after, receipt: rows.rows })
  } finally { await unlink("billing-hold-article").catch(() => {}) }
  pass("Cancel during real article generation releases its 8-credit reservation once; completed work stays charged and terminal replay creates no new work")

  // No child job exists for an unfunded reservation. A normal admin top-up then
  // resumes the same workflow/request, using the actual wallet path.
  const ordinaryInput = { ...draftInput(), clientId: f.ordinaryScope.clientId, questions: undefined }
  const premiumBeforeUnfunded = await f.wallet()
  const questionCalls = calls("query-generation").length
  const unfunded = await create(ordinaryInput, f.ordinaryCookie)
  const blocked = await wait(unfunded.id, run => run.status === "blocked", "ordinary wallet exhausted", f.ordinaryCookie)
  assert.equal(await f.getCredits(f.ordinary.id), 0)
  assert.match(blocked.error || "", /积分|余额|credits/i)
  assert.equal(step(blocked, "baseline").children.length, 0)
  assert.equal(step(blocked, "questions").children.length, 0)
  await delay(1_500)
  assert.deepEqual(await f.wallet(), premiumBeforeUnfunded, "Unfunded ordinary customer must not borrow the signed brand balance")
  assert.equal((await get(unfunded.id, f.ordinaryCookie)).updatedAt, blocked.updatedAt, "Blocked workflow must not spin retry")
  await f.adjustCreditsByAdmin({ userId: f.ordinary.id, operatorUserId: f.admin.id, operationId: randomUUID(), delta: 100 })
  await change(unfunded.id, "resume", f.ordinaryCookie)
  const recovered = await wait(unfunded.id, run => {
    assert.ok(!["blocked", "failed"].includes(run.status), run.error)
    return step(run, "baseline").status === "succeeded"
  }, "ordinary balance recovery", f.ordinaryCookie)
  assert.equal(step(recovered, "baseline").children.length, 1)
  assert.equal(step(recovered, "questions").children.length, 1)
  assert.ok(calls("query-generation").length > questionCalls)
  const { getStoredWorkflow } = await import("../../src/lib/geo-workflow/store")
  const storedRecovery = await getStoredWorkflow(recovered.id)
  assert.ok(storedRecovery)
  assert.equal(step(storedRecovery, "questions").data.resumeRequested, false, "A resume authorization must be consumed by the admitted attempt")
  assert.deepEqual((step(storedRecovery, "baseline").data.payload as { questions: string[] }).questions,
    step(recovered, "questions").data.questions, "Generated questions must feed the actual baseline payload")
  for (const question of step(recovered, "questions").data.questions as string[])
    assert.ok(calls("penetration-sample").some(call => call.question === question), "Generated question must reach actual model boundary")
  await change(unfunded.id, "cancel", f.ordinaryCookie)
  await wait(unfunded.id, run => run.status === "cancelled", "ordinary scenario cleanup", f.ordinaryCookie)
  await save("balance-recovery", { before: blocked, resumed: recovered, ordinaryBalance: await f.getCredits(f.ordinary.id), premium: await f.wallet() })
  pass("Zero ordinary balance blocks without borrowing premium credits or retry spin; top-up resumes the same query generation and its questions feed one real baseline child")

  const { createTeam, saveTeamMember, saveTeamClientShare } = await import("../../src/lib/team-store")
  const { ALL_TEAM_PERMISSIONS } = await import("../../src/lib/team-permissions")
  const { kv } = await import("../../src/lib/kv")
  // Team execution is an existing VIP4 capability. Seed only that entitlement
  // in this empty test database, as the premium-site-team fixture does.
  const now = Date.now()
  await kv.set("geo:membership:" + f.ordinary.id, { version: 2, userId: f.ordinary.id, tier: "vip4", status: "active",
    source: "admin", activatedAt: now, updatedAt: now, paidCents: 0, qualifyingOrderCount: 0 })
  const team = await createTeam({ ownerUserId: f.ordinary.id, name: "工作流权限隔离验收" })
  const memberInput = { teamId: team.id, userId: f.member.id, role: "member" as const,
    permissionKeys: ALL_TEAM_PERMISSIONS, operatorUserId: f.ordinary.id }
  await saveTeamMember({ ...memberInput, status: "active" })
  await saveTeamClientShare({ teamId: team.id, clientOwnerUserId: f.ordinary.id, clientId: f.ordinaryScope.clientId,
    clientName: "隔离探针", operatorUserId: f.ordinary.id })
  await f.stopService("worker")
  const permissionRun = await create({ ...ordinaryInput, requestId: randomUUID(), teamId: team.id }, f.memberCookie)
  await saveTeamMember({ ...memberInput, status: "suspended" })
  f.startWorker()
  const revoked = await wait(permissionRun.id, run => run.status === "blocked", "revoked member permission", f.ordinaryCookie)
  assert.equal(revoked.steps.flatMap(entry => entry.children).length, 0)
  await f.api("/api/geo-workflows/" + permissionRun.id, { cookie: f.memberCookie, statuses: [403] })
  await saveTeamMember({ ...memberInput, status: "active" })
  await change(permissionRun.id, "resume", f.memberCookie)
  const authorized = await wait(permissionRun.id, run => step(run, "baseline").children.length === 1, "restored member permission", f.memberCookie)
  await change(permissionRun.id, "cancel", f.memberCookie)
  await wait(permissionRun.id, run => run.status === "cancelled", "team scenario cleanup", f.memberCookie)
  await save("permission-recovery", { revoked, restored: authorized })
  pass("Revoked team permission blocks queued work before child creation and denies reads; restoring membership resumes the original workflow")

  const newsBefore = await f.wallet()
  const channels = []
  for (let index = 0; index < 20; index++) channels.push((await f.api("/api/admin/premium/media", { cookie: f.adminCookie, body: {
    action: "channel", kind: "news", name: "工作流新闻" + String(index + 1).padStart(2, "0"), hostname: "press.workflow.fixture.invalid",
  } })).data.channel.id)
  const newsInput: GeoWorkflowInput = { ...base, requestId: randomUUID(), knowledge: { mode: "reuse" }, publishMode: "news",
    accountIds: [], mediaIds: channels, maxNewsPublishes: 20, publishAuthorized: true, retestDelayHours: 0 }
  const news = await create(newsInput)
  const queued = await wait(news.id, run => {
    assert.ok(!["failed", "blocked"].includes(run.status), run.error)
    return step(run, "publishing").children.some(child => child.kind === "mediaOrder") && run.status === "waiting"
  }, "twenty local news orders")
  const orderId = step(queued, "publishing").children.find(child => child.kind === "mediaOrder")!.id
  const orderPath = "/api/account/premium/" + f.scope.clientId + "/media?order=" + orderId
  const order = (await f.api(orderPath, { cookie: f.ownCookie })).data.order
  assert.equal(order.items.length, 20)
  assert.ok(order.items.every((item: { state: string }) => item.state === "queued"))
  assert.match(order.body, /FIXTURE-SIGNED-4731/)
  assert.deepEqual((await f.wallet()).news, { granted: 200, available: 180, held: 20, spent: 0, expired: 0 })
  const receipts = async (rows: unknown[]) => {
    const results = (await f.api("/api/admin/premium/media", { cookie: f.adminCookie, body: { action: "receipts", rows } })).data.results
    assert.ok(results.every((row: { ok: boolean }) => row.ok), JSON.stringify(results))
    return results
  }
  await receipts(order.items.map((item: { id: string }, index: number) => ({ itemId: item.id, state: "submitted", supplierRef: "WORKFLOW-SUP-" + index })))
  const terminalRows = order.items.slice(0, 17).map((item: { id: string }, index: number) => index < 12
    ? { itemId: item.id, state: "published", verified: true, url: "https://press.workflow.fixture.invalid/news/" + item.id }
    : { itemId: item.id, state: "rejected", verified: true, note: "隔离运营已确认退稿且未见刊" })
  await receipts([...terminalRows, ...order.items.slice(17).map((item: { id: string }, index: number) => ({ itemId: item.id, state: "unknown", supplierRef: "WORKFLOW-SUP-" + (17 + index) }))])
  const partial = await wait(news.id, run => run.status === "waiting" && step(run, "publishing").outputRefs.filter(ref => ref.status === "published").length === 12, "partial news receipts")
  assert.equal(partial.status, "waiting")
  assert.equal(step(partial, "retest").children.length, 0)
  assert.equal(step(partial, "report").children.length, 0)
  assert.deepEqual((await f.wallet()).news, { granted: 200, available: 185, held: 3, spent: 12, expired: 0 })
  for (const replay of await Promise.all(Array.from({ length: 5 }, () => receipts(terminalRows))))
    assert.ok(replay.every((row: { changed: boolean }) => !row.changed))
  assert.deepEqual((await f.wallet()).commercial, newsBefore.commercial)
  const partialOrder = (await f.api(orderPath, { cookie: f.ownCookie })).data.order
  for (const [index, original] of order.items.entries()) {
    const item = partialOrder.items.find((entry: { id: string }) => entry.id === original.id)
    assert.equal(item.state, index < 12 ? "published" : index < 17 ? "rejected" : "unknown")
    assert.equal(Boolean(item.url), index < 12)
  }
  await save("news-12-5-3", { run: partial, order: partialOrder, wallet: await f.wallet(), duplicateReplays: 5 })
  await change(news.id, "cancel")
  await delay(1_200)
  assert.equal((await get(news.id)).status, "cancelling")
  assert.equal((await f.wallet()).news.held, 3)
  await receipts(order.items.slice(17).map((item: { id: string }) => ({ itemId: item.id, state: "rejected", verified: true, note: "待决项已核对未见刊并退稿" })))
  const stopped = await wait(news.id, run => run.status === "cancelled", "news cancellation after final operations receipts")
  assert.deepEqual((await f.wallet()).news, { granted: 200, available: 188, held: 0, spent: 12, expired: 0 })
  assert.deepEqual((await f.wallet()).commercial, newsBefore.commercial)
  assert.equal(step(stopped, "retest").children.length, 0)
  await save("news-cancel-settled", { run: stopped, wallet: await f.wallet() })
  pass("News 20 orders: 12 verified/5 rejected/3 pending settle 12, release 5 and hold 3; five receipt replays change nothing; commercial quota stays 7200; cancellation waits for real operations receipts")

  const tomorrow = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date(Date.now() + 86_400_000))
  const scheduled = await create({ ...base, requestId: randomUUID(), knowledge: { mode: "reuse" }, dateFrom: tomorrow })
  const future = await wait(scheduled.id, run => {
    assert.ok(!["blocked", "failed"].includes(run.status), run.error)
    return run.status === "waiting" && step(run, "publishing").status === "waiting"
  }, "future publication window")
  assert.equal(step(future, "content").status, "succeeded")
  assert.equal(step(future, "publishing").children.length, 0)
  assert.equal(step(future, "publishing").data.dueAt, new Date(tomorrow + "T00:00:00+08:00").toISOString())
  await change(scheduled.id, "cancel")
  const cancelledFuture = await wait(scheduled.id, run => run.status === "cancelled", "cancel future publication")
  await save("future-publication-window", { waiting: future, cancelled: cancelledFuture })
  pass("Future dateFrom completes its real article but creates no publishing child before Shanghai midnight; the scheduled workflow remains cancellable")
}
