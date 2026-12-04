import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import pg from "pg"

// Exercise the audit and refund in an actual transaction, on a locally owned
// throwaway database. Never read app credentials or pull an image for a test.
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", timeout: 20_000 }).trim()
const ctx = docker("context", "show")
assert.match(docker("context", "inspect", ctx, "--format", "{{.Endpoints.docker.Host}}"), /^unix:\/\//)
const local = (...args: string[]) => docker("--context", ctx, ...args)
const container = "geo-public-review-" + randomUUID().slice(0, 8)
const scratch = await mkdtemp(join(tmpdir(), "geo-public-review-"))
const password = randomUUID()
let started = false
try {
  local("run", "--detach", "--rm", "--pull=never", "--name", container, "--tmpfs", "/var/lib/postgresql/data",
    "-p", "127.0.0.1::5432", "-e", "POSTGRES_DB=review_fixture", "-e", "POSTGRES_PASSWORD=" + password, "postgres:16-alpine")
  started = true
  for (let i = 0; i < 60; i++) {
    try { local("exec", container, "pg_isready", "-q", "-h", "127.0.0.1", "-U", "postgres"); break }
    catch { await delay(150) }
  }
  const endpoint = local("port", container, "5432/tcp")
  assert.match(endpoint, /^127\.0\.0\.1:\d+$/)
  Object.assign(process.env, {
    DATABASE_URL: "postgresql://postgres:" + password + "@" + endpoint + "/review_fixture",
    DATABASE_SSL: "false", WORKSPACE_STORE: "postgres", KV_BACKEND: "file", LOCAL_KV_FILE: join(scratch, "kv.json"),
  })
  const store = await import("../../src/lib/premium/store")
  const { paymentStorePool } = await import("../../src/lib/payment-store")
  const { createWorkspaceClient } = await import("../../src/lib/workspace-store")
  const { ensurePremiumPublicSchema, getManageSite, saveManageSite } = await import("../../src/lib/premium-public/sites")
  const { askPublicQuestion, readPublicReceipt } = await import("../../src/lib/premium-public/answers")
  const { inspectPublicOperations, releaseReviewedPublicOperation } = await import("../../src/lib/premium-public/reconciliation")
  const db = paymentStorePool()
  try {
    const scope = { ownerUserId: "fixture-owner", clientId: "fixture-brand" }
    const actorKey = "fixture-visitor"
    const hold = (requestId: string) => store.reservePremiumOperation({
      scope, requestId, actorKey, action: "public_text_answer", inputDigest: "a".repeat(64),
    })
    const ref = (operationId: string) => ({ scope, operationId, actorKey })
    const review = (operationId: string) => ({ scope, operationId, operatorUserId: "fixture-staff", reason: "已核实无交付" })
    assert.deepEqual(await inspectPublicOperations(scope), [])
    assert.equal((await db.query("SELECT to_regclass('geo_premium_operations') AS ledger")).rows[0].ledger, null)
    const quote = "合成探针的外壳厚度为七毫米。"
    await createWorkspaceClient(scope.ownerUserId, { id: scope.clientId, name: "fixture-brand", knowledgeBase: { assets: [
      { id: "probe", title: "合成探针外壳", content: quote, kind: "product", status: "verified", evidenceLevel: "primary" },
    ] } })
    await store.activatePremiumSubscription({ scope, contractRef: "fixture-contract", paymentReference: "fixture-receipt",
      termsVersion: "signed-9300", paidCents: 930000, verifiedByUserId: "fixture-staff" })
    await ensurePremiumPublicSchema()
    const { operation: first } = await hold("audit-rollback")
    await db.query("ALTER TABLE geo_premium_public_reviews_v1 ADD CONSTRAINT fixture_failure CHECK(reason <> '审计写入错误')")
    await assert.rejects(releaseReviewedPublicOperation({ ...review(first.id), reason: "审计写入错误" }))
    assert.equal((await store.getPremiumOperation(ref(first.id)))?.status, "reserved")
    assert.equal((await store.getPremiumSubscription(scope))?.balances.credits.held, 1)
    const released = await releaseReviewedPublicOperation(review(first.id))
    assert.equal(released.review.operatorUserId, "fixture-staff")
    assert.deepEqual(await releaseReviewedPublicOperation(review(first.id)), { ...released, changed: false })
    const foreign = { ...scope, clientId: "other-brand" }
    assert.deepEqual(await inspectPublicOperations(foreign, first.id), [])
    await assert.rejects(releaseReviewedPublicOperation({ ...review(first.id), scope: foreign }))
    await assert.rejects(store.settlePremiumOperation({ ...ref(first.id), result: { answer: "late" } }))
    for (let i = 0; i < 8; i++) {
      const { operation } = await hold("race-" + i)
      const settle = () => store.settlePremiumOperation({ ...ref(operation.id), result: { answer: "fixture" } })
      const release = () => releaseReviewedPublicOperation(review(operation.id))
      const results = await Promise.allSettled(i % 2 ? [settle(), release()] : [release(), settle()])
      assert.equal(results.filter(result => result.status === "fulfilled").length, 1)
      const [actual] = await inspectPublicOperations(scope, operation.id)
      assert.equal(Boolean(actual.review), actual.status === "released")
      assert.equal(actual.hasResult, actual.status === "settled")
    }
    const balance = (await store.getPremiumSubscription(scope))!.balances.credits
    assert.equal(balance.held, 0)
    assert.equal(balance.available + balance.spent, 60000)
    console.log("PASS read-only inspection, audit rollback, scoped/idempotent resolution, eight real concurrent settle/release races")

    const { sources: [source] } = await getManageSite(scope)
    const { config } = await saveManageSite(scope, { revision: 0, displayName: "虚构品牌", contact: "夹具联系人", enabled: true,
      approvedSources: [{ assetId: source.assetId, version: source.version }] })
    const site = config.siteId!
    const question = "合成探针的外壳厚度是多少？"
    const run = (requestId: string, generate: () => Promise<string>) =>
      askPublicQuestion(site, actorKey + requestId, { requestId, question }, generate)
    const op = (requestId: string) => store.getPremiumOperationByRequest({ scope, actorKey: actorKey + requestId, requestId })
    const read = (requestId: string) => readPublicReceipt(site, actorKey + requestId, requestId)
    let modelCalls = 0
    const answer = async () => { modelCalls++; return JSON.stringify({ quotes: [{ source: 1, text: quote }] }) }
    for (const outcome of ["empty-body", "timeout-fixture"]) {
      assert.equal((await run(outcome, async () => {
        if (outcome === "timeout-fixture") throw new DOMException("fixture", "TimeoutError")
        return ""
      })).status, "handoff")
      assert.equal((await op(outcome))?.status, "released")
    }
    // Disappear the site table immediately after its caller's reservation commits.
    await db.query(`
      CREATE FUNCTION fixture_drop_catalog() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN ALTER TABLE geo_premium_public_sites_v1 RENAME TO fixture_hidden_sites; RETURN NEW; END $$;
      CREATE TRIGGER fixture_drop_catalog AFTER INSERT ON geo_premium_operations
        FOR EACH ROW WHEN (NEW.request_id = 'predispatch-fault') EXECUTE FUNCTION fixture_drop_catalog()`)
    await assert.rejects(run("predispatch-fault", answer), { code: "42P01" })
    await db.query("ALTER TABLE fixture_hidden_sites RENAME TO geo_premium_public_sites_v1")
    assert.equal((await op("predispatch-fault"))?.status, "released")
    assert.equal(modelCalls, 0)

    // Drop the pg acknowledgement on either side of actual COMMIT. The application
    // sees the identical error; the read-only receipt must reflect the real ledger.
    for (const committed of [false, true]) {
      const id = committed ? "lost-commit-ack" : "lost-before-commit"
      const realQuery = pg.Client.prototype.query
      const settling = new WeakSet<pg.Client>()
      const intercept = mock.method(pg.Client.prototype, "query", function (this: pg.Client, ...args: unknown[]) {
        const [sql, values] = args
        if (typeof sql === "string" && sql.includes("UPDATE geo_premium_operations")
          && Array.isArray(values) && values[1] === "settled") settling.add(this)
        if (sql === "COMMIT" && settling.delete(this)) {
          const write = committed ? Reflect.apply(realQuery, this, args) : undefined
          return Promise.resolve(write).then(() => { throw new Error("lost commit acknowledgement") })
        }
        return Reflect.apply(realQuery, this, args)
      })
      try { await assert.rejects(run(id, answer), /lost commit acknowledgement/) } finally { intercept.mock.restore() }
      const operation = (await op(id))!
      if (committed) {
        assert.equal(operation.status, "settled")
        assert.deepEqual(await read(id), { status: "answered", answer: quote, sources: [{ title: source.title }] })
        await assert.rejects(releaseReviewedPublicOperation(review(operation.id)))
      } else {
        assert.equal(operation.status, "reserved")
        assert.equal((await read(id)).status, "pending")
        await releaseReviewedPublicOperation(review(operation.id))
        assert.equal((await read(id)).status, "handoff")
      }
    }
    assert.equal(modelCalls, 2)
    const final = (await store.getPremiumSubscription(scope))!.balances.credits
    assert.equal(final.held, 0)
    assert.equal(final.spent, balance.spent + 1)
    console.log("PASS empty/timeout returned to source, pre-dispatch DB error released, COMMIT acknowledgement lost before/after durable write, original receipt recovery")
  } finally {
    const fixture = globalThis as typeof globalThis & { __geoWorkspacePool?: { end(): Promise<void> } }
    await Promise.all([db.end(), fixture.__geoWorkspacePool?.end()])
  }
} finally {
  if (started) local("stop", "--time", "1", container)
  await rm(scratch, { recursive: true, force: true })
}
