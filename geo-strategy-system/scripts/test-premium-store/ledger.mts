import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { createClient } from "redis"
import { Pool } from "pg"
import type { PremiumAction, PremiumScope } from "../../src/lib/premium/types"

// Always own the two fixtures. Never load .env.local, use an ambient DB, or
// pull/start a production image. Run with --conditions=react-server.
const prefix = "geo-premium-test-" + randomUUID().slice(0,8)
const pgName = prefix + "-pg", redisName = prefix + "-redis", password = randomUUID()
const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore","pipe","pipe"], timeout: 20_000 }).trim()
const created: string[] = []
function cleanup() {
  if (created.length) docker("rm","-f",...created.splice(0))
}
process.once("exit", cleanup)

async function waitFor(fn: () => boolean | Promise<boolean>, what: string) {
  for (let i = 0; i < 120; i++) {
    if (await fn()) return
    await delay(100)
  }
  throw new Error("Timed out waiting for " + what)
}
const code = (wanted: string) => (err: unknown) => err instanceof Error && "code" in err && err.code === wanted

try {
  docker("run","-d","--rm","--pull=never","--name",pgName,"-p","127.0.0.1::5432",
    "--tmpfs","/var/lib/postgresql/data","-e","POSTGRES_DB=premium_test","-e","POSTGRES_PASSWORD=" + password,"postgres:16-alpine")
  created.push(pgName)
  docker("run","-d","--rm","--pull=never","--name",redisName,"-p","127.0.0.1::6379","redis:7-alpine","redis-server","--save","","--appendonly","no")
  created.push(redisName)
  await waitFor(() => {
    try { return docker("exec",pgName,"pg_isready","-q","-h","127.0.0.1","-U","postgres") === "" } catch { return false }
  }, "disposable PostgreSQL")
  const dbUrl = "postgresql://postgres:" + password + "@" + docker("port",pgName,"5432/tcp") + "/premium_test"
  const redisUrl = "redis://" + docker("port",redisName,"6379/tcp")
  Object.assign(process.env, { DATABASE_URL: dbUrl, DATABASE_SSL: "false", WORKSPACE_STORE: "postgres", PAYMENT_DB_POOL_MAX: "8", KV_BACKEND: "redis", REDIS_URL: redisUrl })
  const store = await import("../../src/lib/premium/store")
  const workspace = await import("../../src/lib/workspace-store")
  const { getCredits } = await import("../../src/lib/credits")
  const { paymentStorePool } = await import("../../src/lib/payment-store")
  const control = new Pool({ connectionString: dbUrl })
  const legacy = createClient({ url: redisUrl })
  await legacy.connect()
  try {
    const a = { ownerUserId: "owner-a", clientId: "brand-1" }
    const b = { ownerUserId: "owner-b", clientId: a.clientId } // same client ID, different owner
    const sibling = { ownerUserId: a.ownerUserId, clientId: "brand-2" }
    const createBrand = (scope: PremiumScope) =>
      workspace.createWorkspaceClient(scope.ownerUserId, { id: scope.clientId, name: "测试品牌" })
    await createBrand(a)
    await createBrand(b)
    await createBrand(sibling)
    const contract = (scope: PremiumScope, key: string) => ({
      scope, contractRef: "contract-" + key, paymentReference: "bank-" + key,
      termsVersion: "signed-9300" as const, paidCents: 930000, verifiedByUserId: "fixture-admin",
    })
    const actorKey = "visitor-a"
    const booking = (scope: PremiumScope, requestId: string, action: PremiumAction = "public_text_answer") => ({
      scope, requestId, action, actorKey, inputDigest: createHash("sha256").update(requestId).digest("hex"),
    })
    const ref = (scope: PremiumScope, operationId: string) => ({ scope, operationId, actorKey })
    const balance = async (scope: PremiumScope) => (await store.getPremiumSubscription(scope))!.balances
    await legacy.set("user_credits:" + a.ownerUserId, "718")
    assert.equal(await getCredits(a.ownerUserId),718)
    const oldKeys = (await legacy.keys("*")).sort()

    const ca = contract(a,"a")
    const statusRef = { scope: a, actorKey, requestId: "one-reply" }
    assert.equal(await store.getPremiumOperationByRequest(statusRef), null)
    assert.equal((await control.query("SELECT to_regclass('geo_premium_operations') AS ledger")).rows[0].ledger, null)
    await assert.rejects(store.activatePremiumSubscription(contract({ ...a, clientId: "missing" }, "missing")),code("NOT_FOUND"))
    await assert.rejects(store.activatePremiumSubscription({ ...ca, paidCents: 929999 }),code("INVALID_INPUT"))
    await assert.rejects(store.activatePremiumSubscription({ ...ca, expiresAt: new Date(Date.now()+300_000).toISOString() }),code("INVALID_INPUT"))
    const opens = await Promise.all(Array.from({ length: 20 }, () => store.activatePremiumSubscription(ca)))
    assert.equal(new Set(opens.map(s => s.id)).size,1)
    const sub = opens[0]
    assert.equal(sub.expiresAt,null)
    assert.deepEqual(Object.values(sub.balances).map(v => v.granted).sort((x,y) => x-y),[200,7200,60000])
    assert.equal((await control.query("SELECT count(*)::int AS n FROM geo_premium_balances")).rows[0].n,3)
    await assert.rejects(store.activatePremiumSubscription({ ...contract(b,"b"), paymentReference: ca.paymentReference.toUpperCase() }),code("CONFLICT"))
    await assert.rejects(store.activatePremiumSubscription({ ...ca, contractRef: "different" }),code("CONFLICT"))
    await assert.rejects(store.activatePremiumSubscription(contract(a,"extra")),code("CONFLICT"))
    assert.equal(await store.getPremiumSubscription(b),null)
    const subB = await store.activatePremiumSubscription(contract(b,"b"))
    await store.activatePremiumSubscription(contract(sibling,"sibling"))
    await assert.rejects(workspace.deleteWorkspaceClient(a.ownerUserId,a.clientId),workspace.SignedWorkspaceError)
    // A tombstone left by an older deployment cannot be replaced through either writer.
    await control.query("UPDATE geo_workspace_clients SET deleted_at=NOW() WHERE user_id=$1 AND id=$2",[sibling.ownerUserId,sibling.clientId])
    await assert.rejects(createBrand(sibling),workspace.SignedWorkspaceError)
    await assert.rejects(workspace.importLegacyWorkspaceClients(sibling.ownerUserId,"old-import",[{id:sibling.clientId,name:"新品牌"}]),workspace.SignedWorkspaceError)
    await assert.rejects(store.reservePremiumOperation(booking(sibling,"archived")),code("INACTIVE"))
    console.log("PASS 20 parallel activations => one paid contract, three grants; reused bank receipts and conflicting contracts rejected")

    const q = booking(a,"one-reply")
    const holds = await Promise.all(Array.from({ length: 20 }, () => store.reservePremiumOperation(q)))
    assert.equal(holds.filter(x => x.created).length,1)
    assert.equal(new Set(holds.map(x => x.operation.id)).size,1)
    const qa = ref(a,holds[0].operation.id)
    assert.equal((await balance(a)).credits.held,1)
    assert.deepEqual(await store.getPremiumOperationByRequest(statusRef), holds[0].operation)
    for (const other of [{ ...statusRef, scope: b }, { ...statusRef, scope: sibling },
      { ...statusRef, actorKey: "visitor-b" }, { ...statusRef, requestId: "never-submitted" }]) {
      assert.equal(await store.getPremiumOperationByRequest(other), null)
    }
    assert.equal((await control.query("SELECT count(*)::int AS n FROM geo_premium_operations")).rows[0].n, 1)
    await assert.rejects(store.withPremiumBrandTransaction(b, db => store.releasePremiumOperationInTransaction(db,qa)),code("NOT_FOUND"))
    await assert.rejects(store.withPremiumBrandTransaction(a, async db => {
      await store.releasePremiumOperationInTransaction(db,qa)
      throw new Error("staff evidence was not recorded")
    }), /staff evidence/)
    assert.equal((await store.getPremiumOperation(qa))!.status,"reserved")
    await assert.rejects(store.reservePremiumOperation({ ...q,inputDigest:"a".repeat(64) }),code("CONFLICT"))
    for (const foreign of [{ ...qa,scope:b },{ ...qa,scope:sibling },{ ...qa,actorKey:"visitor-b" }]) {
      assert.equal(await store.getPremiumOperation(foreign),null)
      await assert.rejects(store.releasePremiumOperation(foreign),code("NOT_FOUND"))
      await assert.rejects(store.settlePremiumOperation({ ...foreign,result:{answer:"foreign"} }),code("NOT_FOUND"))
    }
    await assert.rejects(store.withPremiumBrandTransaction(a, db => store.movePremiumQuota(db,{
      subscriptionId:subB.id,resource:"news",transition:"reserve",amount:1,
    })),code("NOT_FOUND"))
    const answer = { answer: "甲品牌的公开答复", references: ["approved-v1"] }
    await Promise.all(Array.from({ length: 20 }, () => store.settlePremiumOperation({ ...qa, result:answer })))
    const past = await Promise.all(Array.from({ length: 20 }, () => store.getPremiumOperationByRequest(statusRef)))
    assert.ok(past.every(op => op?.id === qa.operationId && op.status === "settled"))
    assert.deepEqual(past[0]?.result,answer)
    assert.deepEqual((await store.reservePremiumOperation(q)).operation.result,answer)
    await assert.rejects(store.settlePremiumOperation({ ...qa,result:{answer:"different"} }),code("CONFLICT"))
    await assert.rejects(store.releasePremiumOperation(qa),code("CONFLICT"))
    assert.equal((await balance(a)).credits.available,59999)
    assert.equal((await balance(b)).credits.available,60000)
    assert.deepEqual(await store.listPremiumUsage(b),[])
    console.log("PASS read-only status: cold or unknown request produces no ledger mutation; owner, brand and visitor isolation; 20 replays return original answer")
    console.log("PASS same-input replay charges once; conflicting digest, sibling brand, other owner and other visitor fenced")

    // Interrupt the real PG backend *after* its wallet update, while the
    // matching result row is waiting to commit. Rollback must restore the hold.
    const interruptedKey = booking(a,"disconnect-during-settle")
    const held = await store.reservePremiumOperation(interruptedKey)
    const interrupted = ref(a,held.operation.id)
    const gate = await control.connect()
    try {
      await gate.query(`CREATE FUNCTION pause_fixture_settle() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.request_id='disconnect-during-settle' AND NEW.status='settled' THEN
          PERFORM pg_advisory_xact_lock(731349); END IF; RETURN NEW; END $$;
        CREATE TRIGGER pause_fixture BEFORE UPDATE ON geo_premium_operations FOR EACH ROW EXECUTE FUNCTION pause_fixture_settle()`)
      await gate.query("SELECT pg_advisory_lock(731349)")
      const lost = store.settlePremiumOperation({ ...interrupted,result:answer }).then(() => false,() => true)
      let blocked = 0
      await waitFor(async () => {
        blocked = (await gate.query("SELECT pid FROM pg_locks WHERE locktype='advisory' AND objid=731349 AND NOT granted")).rows[0]?.pid
        return Boolean(blocked)
      }, "settlement blocked immediately before recording its result")
      await gate.query("SELECT pg_terminate_backend($1)",[blocked])
      assert.equal(await lost,true)
      await gate.query("SELECT pg_advisory_unlock(731349)")
      await gate.query("DROP TRIGGER pause_fixture ON geo_premium_operations; DROP FUNCTION pause_fixture_settle()")
    } finally { gate.release() }
    assert.equal((await store.reservePremiumOperation(interruptedKey)).created,false)
    assert.equal((await store.getPremiumOperation(interrupted))!.status,"reserved")
    assert.deepEqual((await balance(a)).credits,{granted:60000,held:1,spent:1,available:59998,expired:0})
    await store.settlePremiumOperation({ ...interrupted,result:answer })
    assert.equal((await balance(a)).credits.spent,2)
    console.log("PASS pg_terminate_backend between wallet and answer writes => no partial deduction; original operation settles once after reconnect")

    const flood = await Promise.allSettled(Array.from({length:20},(_,i) => store.reservePremiumOperation(booking(b,"flood-" + i))))
    const reserved = flood.flatMap(x => x.status === "fulfilled" ? [x.value.operation] : [])
    assert.equal(reserved.length,5)
    assert.equal(flood.filter(x => x.status === "rejected" && code("PUBLIC_CONCURRENCY_LIMIT")(x.reason)).length,15)
    await Promise.all(reserved.flatMap(op => [1,2].map(() => store.releasePremiumOperation(ref(b,op.id)))))
    assert.deepEqual((await balance(b)).credits,{granted:60000,held:0,spent:0,available:60000,expired:0})
    // Populate the real default of 300 with actual reservations and commits.
    for (let i=0; i<299; i+=5) {
      await Promise.all(Array.from({length:Math.min(5,299-i)},async (_,j) => {
        const op = await store.reservePremiumOperation(booking(b,"daily-" + (i+j)))
        await store.settlePremiumOperation({ ...ref(b,op.operation.id), result:answer })
      }))
    }
    const last = await store.reservePremiumOperation(booking(b,"daily-hold"))
    await assert.rejects(store.reservePremiumOperation(booking(b,"budget-retry")),code("PUBLIC_DAILY_LIMIT"))
    await store.releasePremiumOperation(ref(b,last.operation.id))
    const retry = await store.reservePremiumOperation(booking(b,"budget-retry"))
    await store.settlePremiumOperation({ ...ref(b,retry.operation.id),result:answer })
    await assert.rejects(store.reservePremiumOperation(booking(b,"too-many")),code("PUBLIC_DAILY_LIMIT"))
    assert.equal((await balance(b)).credits.spent,300)
    assert.equal((await control.query(`SELECT count(*)::int AS n FROM geo_premium_operations
      WHERE owner_user_id=$1 AND budget_day<>(statement_timestamp() AT TIME ZONE 'Asia/Shanghai')::date`,[b.ownerUserId])).rows[0].n,0)
    console.log("PASS 5 concurrent public holds, Beijing daily budget of 300 including in-flight work, and released budget reusable")

    // Near exhaustion and an expired term are synthetic historical balances;
    // all disputed reservations, settlements, releases and renewals use the API.
    const exp = { ownerUserId:"owner-a",clientId:"expiring" }
    await createBrand(exp)
    const old = await store.activatePremiumSubscription({
      ...contract(exp,"old"),termsVersion:"signed-supplement",expiresAt:new Date(Date.now()+3600000).toISOString(),
    })
    const oldA = await store.reservePremiumOperation(booking(exp,"late-success"))
    const oldB = await store.reservePremiumOperation(booking(exp,"late-refund"))
    await control.query(`UPDATE geo_premium_subscriptions SET started_at=statement_timestamp()-interval '2 days',
      expires_at=statement_timestamp()-interval '1 day' WHERE id=$1`,[old.id])
    assert.equal((await balance(exp)).credits.available,0)
    await assert.rejects(store.reservePremiumOperation(booking(exp,"after-expiry")),code("INACTIVE"))
    const fresh = await store.activatePremiumSubscription(contract(exp,"new"))
    await store.settlePremiumOperation({ ...ref(exp,oldA.operation.id),result:answer })
    await store.releasePremiumOperation(ref(exp,oldB.operation.id))
    assert.equal((await store.reservePremiumOperation(booking(exp,"late-success"))).operation.subscriptionId,old.id)
    assert.equal((await balance(exp)).credits.available,60000)
    const original = await control.query("SELECT held,spent FROM geo_premium_balances WHERE subscription_id=$1 AND resource='credits'",[old.id])
    assert.deepEqual(original.rows[0],{held:0,spent:1})
    await control.query("UPDATE geo_premium_balances SET spent=59995 WHERE subscription_id=$1 AND resource='credits'",[fresh.id])
    const articleFlood = await Promise.allSettled(Array.from({length:12},(_,i) => store.reservePremiumOperation(booking(exp,"article-"+i,"standard_article"))))
    const articles = articleFlood.flatMap(x => x.status==="fulfilled" ? [x.value.operation] : [])
    assert.equal(articles.length,1)
    assert.equal(articleFlood.filter(x => x.status==="rejected" && code("INSUFFICIENT")(x.reason)).length,11)
    await assert.rejects(store.reservePremiumOperation(booking(exp,"fallback")),code("INSUFFICIENT"))
    await store.settlePremiumOperation({ ...ref(exp,articles[0].id), result:{articleId:"draft-1",version:1} })
    assert.equal((await balance(exp)).credits.available,0)
    assert.equal(await getCredits(a.ownerUserId),718)
    assert.deepEqual((await legacy.keys("*")).sort(),oldKeys)
    console.log("PASS late settlement/refund stays in old term; 12 concurrent 5-credit requests cannot overspend; original Redis wallet and keys unchanged")

    await control.query(`ALTER TABLE geo_premium_operations DROP CONSTRAINT geo_premium_operation_price_v6,
      ADD CHECK ((action='public_text_answer' AND credits=1) OR (action='standard_article' AND credits=5))`)
    const oldRows = () => control.query("SELECT * FROM geo_premium_operations ORDER BY id")
    const beforeUpgrade = (await oldRows()).rows
    const { PREMIUM_SCHEMA_SQL } = await import("../../src/lib/premium/schema")
    await control.query(PREMIUM_SCHEMA_SQL)
    await control.query(PREMIUM_SCHEMA_SQL)
    assert.deepEqual((await oldRows()).rows,beforeUpgrade)
    assert.deepEqual((await store.reservePremiumOperation(q)).operation.result,answer)
    await store.reservePremiumOperation(booking(a,"v1-article-after-upgrade","standard_article"))
    console.log("PASS v1 unnamed CHECK migration twice; every receipt preserved and historical actions still book")

    await control.query(`ALTER TABLE geo_premium_operations DROP CONSTRAINT geo_premium_operation_price_v6,
      ADD CONSTRAINT geo_premium_operation_price_v4 CHECK
      ((action='public_text_answer' AND credits=1) OR (action='standard_article' AND credits=5))`)
    const beforeBuilderUpgrade = (await oldRows()).rows
    await control.query(PREMIUM_SCHEMA_SQL)
    await control.query(PREMIUM_SCHEMA_SQL)
    assert.deepEqual((await oldRows()).rows, beforeBuilderUpgrade)
    const build = await store.reservePremiumOperation(booking(a,"v5-whole-site","site_build"))
    const section = await store.reservePremiumOperation(booking(a,"v5-site-section","site_section"))
    assert.equal(build.operation.credits,20)
    assert.equal(section.operation.credits,5)
    await store.settlePremiumOperation({ ...ref(a,build.operation.id),result:{ draftVersion:1 } })
    await store.releasePremiumOperation(ref(a,section.operation.id))
    console.log("PASS v4 to v6 migration preserves receipts; site20 settles and section5 releases")

    const { PREMIUM_ACTION_CREDITS } = await import("../../src/lib/premium/pricing")
    const previousPrices = [...PREMIUM_ACTION_CREDITS]
      .filter(([action]) => action !== "imageTextGeneration" && action !== "imageTextImage")
      .map(([action, credits]) => `(action='${action}' AND credits=${credits})`).join(" OR ")
    await control.query(`ALTER TABLE geo_premium_operations DROP CONSTRAINT geo_premium_operation_price_v6,
      ADD CONSTRAINT geo_premium_operation_price_v5 CHECK (${previousPrices})`)
    const beforeImageTextUpgrade = (await oldRows()).rows
    await control.query(PREMIUM_SCHEMA_SQL)
    await control.query(PREMIUM_SCHEMA_SQL)
    assert.deepEqual((await oldRows()).rows, beforeImageTextUpgrade)
    for (const action of ["imageTextGeneration", "imageTextImage"] as const) {
      const operation = await store.reservePremiumOperation(booking(a, "v6-" + action, action))
      assert.equal(operation.operation.credits, action === "imageTextGeneration" ? 5 : 1)
      await store.releasePremiumOperation(ref(a, operation.operation.id))
    }
    console.log("PASS v5 to v6 migration preserves receipts and adds image-text generation/image prices")

    const content = { ownerUserId: "content-owner", clientId: "signed-content-brand" }
    await createBrand(content)
    await store.activatePremiumSubscription(contract(content, "content"))
    const extraction = await store.reservePremiumOperation(booking(content,"materials","knowledge_import"))
    assert.equal(extraction.operation.credits,2)
    await store.settlePremiumOperation({ ...ref(content,extraction.operation.id), result:{ jobId:"materials" } })
    const items = [booking(content,"expert","articlePitfallGuide"),booking(content,"rewrite","articleRewrite")]
    const reserveBatch = () => store.withPremiumBrandTransaction(content, async db => {
      const results = []
      for (const item of items) results.push(await store.reservePremiumOperationInTransaction(db,item))
      return results
    })
    const batch = await reserveBatch()
    assert.deepEqual(batch.map(item => item.operation.credits),[5,8])
    assert.ok((await reserveBatch()).every(item => !item.created))
    await store.settlePremiumOperation({ ...ref(content,batch[0].operation.id), result:{ jobId:"expert" } })
    await store.releasePremiumOperation(ref(content,batch[1].operation.id))
    assert.deepEqual((await balance(content)).credits,{ granted:60000, available:59993, held:0, spent:7, expired:0 })
    await assert.rejects(store.withPremiumBrandTransaction(content, db =>
      store.reservePremiumOperationInTransaction(db,booking(b,"mismatched-brand","articlePitfallGuide"))))
    const contentSubscription = await store.getPremiumSubscription(content)
    await control.query("UPDATE geo_premium_balances SET spent=59990 WHERE subscription_id=$1 AND resource='credits'",[contentSubscription!.id])
    await assert.rejects(store.withPremiumBrandTransaction(content, async db => {
      for (const id of ["first","second"]) await store.reservePremiumOperationInTransaction(db,booking(content,id,"articleRewrite"))
    }),code("INSUFFICIENT"))
    assert.equal((await balance(content)).credits.held,0)
    assert.equal(await store.getPremiumOperationByRequest({scope:content,actorKey,requestId:"first"}),null)
    console.log("PASS existing content prices, mixed articles, per-item original-source refunds and all-or-none batch holds")

    const jobs = await import("../../src/lib/background-jobs")
    const { kv } = await import("../../src/lib/kv")
    const set = kv.set.bind(kv)
    let interruptedId = "", modelCalls = 0
    const requestId = "fixture_knowledge_link_interrupted"
    const originFetch = globalThis.fetch
    try {
      globalThis.fetch = async () => { modelCalls++; throw new Error("unexpected provider call in isolated fixture") }
      kv.set = async (key, value, options) => {
        if (!interruptedId && key.endsWith(requestId) && typeof value === "string" && value.startsWith("bgjob_")) {
          interruptedId = value
          throw new Error("fixture request index failure after persisting job")
        }
        return set(key,value,options)
      }
      await assert.rejects(jobs.createBackgroundJob({ ...content, requestId, kind:"knowledgeImport", payload:{files:[]} }),
        /fixture request index failure/)
      assert.ok(interruptedId)
      assert.equal((await balance(content)).credits.held,0)
      const stored = await kv.get<{status:string}>("geo:background-jobs:" + interruptedId)
      assert.ok(!stored || stored.status === "cancelled" || stored.status === "failed", "a released job must not remain runnable")
      await jobs.runBackgroundJobFromWorker(interruptedId)
      if (stored) {
        // A stale queue writer can resurrect its old snapshot after cancellation.
        await kv.set("geo:background-jobs:" + interruptedId,{ ...stored, status:"queued" })
        await jobs.runBackgroundJobFromWorker(interruptedId)
      }
      assert.equal(modelCalls,0)
      console.log("PASS failing after job save, before dispatch, returns original hold and worker cannot run the refunded task")
      // Use a real BullMQ enqueue without starting a provider worker.
      process.env.TASK_QUEUE_BACKEND = "bullmq"
      process.env.DASHSCOPE_API_KEY = "fixture-only"
      await control.query("UPDATE geo_premium_balances SET spent=59980 WHERE subscription_id=$1 AND resource='credits'",[contentSubscription!.id])
      const articleBatch = await jobs.createBackgroundJobsBatch({ ...content, kind:"articleGeneration", batchId:"fixture-articles",
        items: ["pitfallGuide","thirdPartyObservation"].map(promptKey => ({
          requestId:"fixture_mixed_batch_" + promptKey, payload:{ promptKey, modelProvider:"qwen", model:"qwen-plus" },
        })),
      })
      assert.ok(articleBatch.ok, articleBatch.ok ? "" : await articleBatch.response.text())
      assert.equal((await balance(content)).credits.held,13)
      await Promise.all(articleBatch.jobs.map(job => jobs.cancelBackgroundJob(job.id,content.ownerUserId)))
      assert.equal((await balance(content)).credits.held,0)
      assert.equal((await balance(content)).credits.available,20)
      assert.equal(modelCalls,0)
      console.log("PASS real two-article task creation into isolated BullMQ; 5+8 held and both cancelled to original source")
      const { verifyNewBilling } = await import("./billing.mjs")
      await verifyNewBilling(content, control)
    } finally {
      kv.set = set
      globalThis.fetch = originFetch
      await (await import("../../src/lib/task-queue")).closeDurableTaskQueue()
      await (await import("../../src/lib/ai-credential-store")).closeAiCredentialStoreConnection()
    }
  } finally {
    await Promise.all([control.end(),paymentStorePool().end(),legacy.close()])
    const processRedis = globalThis as typeof globalThis & { __geoSystemRedisClient?: { close():Promise<void> } }
    await processRedis.__geoSystemRedisClient?.close()
    await (globalThis as typeof globalThis & { __geoWorkspacePool?: Pool }).__geoWorkspacePool?.end()
    await (globalThis as typeof globalThis & { __geoTaskCenterPool?: Pool }).__geoTaskCenterPool?.end()
  }
} finally {
  cleanup()
}
