import assert from "node:assert/strict"
import { chmodSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { Pool } from "pg"

const root = path.resolve(process.cwd(), "..")
assert.equal(process.cwd(), path.join(root, "app"))
assert.equal(process.env.LIVE_SITE_PRIVATE_DIR, path.join(root, "private"))
assert.equal(new URL(process.env.DATABASE_URL!).hostname, "127.0.0.1")
assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/geo_site_oneclick_live")
assert.equal(new URL(process.env.REDIS_URL!).hostname, "127.0.0.1")
const baseline = JSON.parse(readFileSync(path.join(root, "private/baseline.json"), "utf8"))
assert.equal(baseline.mode, "LOCAL-REAL-MODEL-DEMO")
assert.equal(baseline.brand.id, "mingkang-oneclick-local")
const scope = { ownerUserId: String(baseline.ownerUserId), clientId: "mingkang-oneclick-local" }
const db = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 })
const { kv } = await import("../../src/lib/kv")
const save = (name: string, value: unknown) => {
  const file = path.join(root, "evidence", name)
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 })
  chmodSync(file, 0o600)
}
const redact = (value: unknown) => {
  let text = String(value ?? "").replace(/sk-[A-Za-z0-9_.-]{6,}/g, "[redacted]").replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, "Bearer [redacted]")
  if (process.env.DEEPSEEK_API_KEY) text = text.replaceAll(process.env.DEEPSEEK_API_KEY, "[redacted]")
  return text
}

async function audit() {
  const client = await db.connect()
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
    const balances = (await client.query(`SELECT b.resource,b.granted,b.held,b.spent,b.granted-b.held-b.spent AS available
      FROM geo_premium_balances b JOIN geo_premium_subscriptions s ON s.id=b.subscription_id
      WHERE s.owner_user_id=$1 AND s.client_id=$2 ORDER BY s.started_at DESC,b.resource`, [scope.ownerUserId, scope.clientId])).rows
    const operations = (await client.query(`SELECT id,request_id,action,credits,status,created_at,finished_at
      FROM geo_premium_operations WHERE owner_user_id=$1 AND client_id=$2 ORDER BY created_at,id`, [scope.ownerUserId, scope.clientId])).rows
    const usageInstalled = (await client.query("SELECT to_regclass('geo_ai_usage_v1') IS NOT NULL AS installed")).rows[0].installed
    const usage = usageInstalled ? (await client.query(`SELECT u.provider_key,u.model_id,u.prompt_tokens,u.completion_tokens,u.total_tokens,
      u.cached_prompt_tokens,u.reasoning_tokens,u.usage_reported,u.latency_ms,u.success,u.used_fallback,u.error,u.created_at,
      CASE WHEN u.user_id=$1 THEN 'account' ELSE 'local-import-time-window' END AS attribution
      FROM geo_ai_usage_v1 u WHERE u.user_id=$1 OR (u.user_id='unattributed' AND u.task='pool:keywordStrategy'
        AND EXISTS (SELECT 1 FROM geo_premium_operations o WHERE o.owner_user_id=$1 AND o.client_id=$2 AND o.action='knowledge_import'
          AND u.created_at BETWEEN o.created_at AND COALESCE(o.finished_at,statement_timestamp())))
      ORDER BY u.created_at,u.id`, [scope.ownerUserId, scope.clientId])).rows.map(row => ({ ...row, error: row.error ? redact(row.error) : null })) : []
    const sites = (await client.query(`SELECT p.id AS site_id,p.enabled,p.revision AS config_revision,d.version AS draft_version,d.published_version,l.revision AS live_revision
      FROM geo_premium_public_sites_v1 p LEFT JOIN geo_premium_site_builder_drafts d ON d.site_id=p.id
      LEFT JOIN geo_premium_site_layouts l ON l.site_id=p.id WHERE p.owner_user_id=$1 AND p.client_id=$2`, [scope.ownerUserId, scope.clientId])).rows
    await client.query("COMMIT")
    const ordinary = await kv.get<number>("user_credits:" + scope.ownerUserId)
    assert.notEqual(ordinary, null, "The initialized ordinary balance is missing")
    const output = { createdAt: new Date().toISOString(), mode: "LOCAL-REAL-MODEL-DEMO", realPayment: false, brand: baseline.brand,
      ordinary, balances, operations, sites, usage,
      usageNote: "知识提炼的原始 usage 未记录用户 ID，按本机独立品牌的导入回执时间窗关联；原始记录未改写。",
      usageSummary: { calls: usage.length, successful: usage.filter(row => row.success).length, failed: usage.filter(row => !row.success).length,
        promptTokens: usage.reduce((total, row) => total + row.prompt_tokens, 0), completionTokens: usage.reduce((total, row) => total + row.completion_tokens, 0), totalTokens: usage.reduce((total, row) => total + row.total_tokens, 0) } }
    save("audit.json", output)
    return output
  } catch (error) {
    await client.query("ROLLBACK")
    throw error
  } finally { client.release() }
}

async function refund() {
  const { generateSiteDraft, getBuilderView } = await import("../../src/lib/premium-site/builder")
  const { randomUUID } = await import("node:crypto")
  const before = await getBuilderView(scope)
  assert.ok(before.draft, "Complete a real successful generation first")
  const results: unknown[] = []
  for (const field of [undefined, "about"] as const) {
    const input: Record<string, unknown> = { requestId: randomUUID(), version: before.draft.version, ...(field ? {field} : {}) }
    let calls = 0
    let held: unknown
    const failed = await generateSiteDraft(scope, input, async () => {
      calls++
      held = (await getBuilderView(scope)).credits
      assert.equal((held as {held:number}).held, field ? 5 : 20)
      throw new Error("Local acceptance: provider interrupted")
    })
    const job: import("../../src/lib/premium-site/builder-types").BuilderJob = failed.jobs.find(j => j.requestId === input.requestId)!
    assert.equal(job.status, "failed")
    assert.equal(job.receipt.status, "released")
    assert.equal(job.receipt.credits, field ? 5 : 20)
    assert.deepEqual(failed.credits, before.credits)
    assert.deepEqual(failed.draft, before.draft)
    const replay = await generateSiteDraft(scope, input, async () => {calls++;throw new Error("must never run")})
    assert.equal(calls, 1)
    assert.deepEqual(replay.credits,before.credits)
    results.push({field:field||"whole",reserved:held,after:failed.credits,job,replaySameOperation:replay.jobs.find(j=>j.requestId===input.requestId)?.receipt.operationId===job.receipt.operationId})
  }
  save("refund.json", {checkedAt:new Date().toISOString(), source:"local injected model interruption; real application reservation and refund", before:before.credits, results})
}

try {
  if (process.argv[2] === "refund") await refund()
  else assert.equal(process.argv[2], "audit")
  const result = await audit()
  console.log(JSON.stringify({ status: "passed", action: process.argv[2], ordinary: result.ordinary, balances: result.balances, usage: result.usageSummary }))
  await db.end()
  process.exit(0)
} catch (error) {
  console.error(redact(error instanceof Error ? error.message : error))
  await db.end()
  process.exit(1)
}
