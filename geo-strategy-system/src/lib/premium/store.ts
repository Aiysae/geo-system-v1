import "server-only"

import { randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { paymentStorePool } from "@/lib/payment-store"
import { postgresJson } from "@/lib/postgres-json"
import { workspaceStoreBackend } from "@/lib/workspace-store"
import { PREMIUM_SCHEMA_SQL } from "./schema"
import { PREMIUM_ACTION_CREDITS } from "./pricing"
import { PremiumStoreError, type ActivatePremiumInput, type PremiumAction, type PremiumOperation,
  type PremiumOperationRef, type PremiumResource, type PremiumScope, type PremiumSubscription } from "./types"

export * from "./types"

let schemaReady: Promise<void> | undefined
function requirePremiumBackend() {
  if (workspaceStoreBackend() !== "postgres") throw new PremiumStoreError("INACTIVE", "高级版需要启用 PostgreSQL 工作区")
}
export function ensurePremiumSchema(): Promise<void> {
  requirePremiumBackend()
  return schemaReady ??= paymentStorePool().query(PREMIUM_SCHEMA_SQL).then(() => undefined).catch(error => {
    schemaReady = undefined
    throw error
  })
}

function invalid(message: string): never { throw new PremiumStoreError("INVALID_INPUT", message) }
function conflict(message: string): never { throw new PremiumStoreError("CONFLICT", message) }
function identifier(value: unknown): string {
  if (typeof value !== "string" || !value || value !== value.trim() || value.length > 160
    || Array.from(value).some(ch => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)) {
    return invalid("标识为空、过长或含有无效字符")
  }
  return value
}
function checkScope(scope: PremiumScope) {
  identifier(scope?.ownerUserId)
  identifier(scope?.clientId)
}
function checkOperationId(id: string) {
  if (typeof id !== "string" || !/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) invalid("操作编号无效")
}

// The scope must come from the authenticated workspace or the server-side site
// binding. The transaction-local scope also fences low-level quota moves.
// Only DB work belongs inside fn; never hold this lock across a model call.
export async function withPremiumBrandTransaction<T>(scope: PremiumScope, fn: (db: PoolClient) => Promise<T>): Promise<T> {
  checkScope(scope)
  await ensurePremiumSchema()
  const db = await paymentStorePool().connect()
  let discard = false
  // pg removes the pool's idle error listener during checkout. A broken
  // socket rejects the query AND emits on the client; discard that connection.
  const onDisconnect = () => { discard = true }
  db.on("error", onDisconnect)
  try {
    await db.query("BEGIN")
    await db.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0)),
      set_config('geo_premium.owner_user_id', $2, true), set_config('geo_premium.client_id', $3, true)`,
    [JSON.stringify(["geo_premium_brand", scope.ownerUserId, scope.clientId]), scope.ownerUserId, scope.clientId])
    const result = await fn(db)
    await db.query("COMMIT")
    return result
  } catch (error) {
    try { await db.query("ROLLBACK") } catch { discard = true }
    throw error
  } finally {
    db.release(discard)
    db.off("error", onDisconnect)
  }
}

type SubscriptionRow = {
  id: string; owner_user_id: string; client_id: string; active: boolean
  contract_ref: string | null; payment_reference: string | null;
  activation_kind: PremiumSubscription["activationKind"]; activation_note: string | null; terms_version: PremiumSubscription["termsVersion"]
  pricing_version: string; paid_cents: number; verified_by_user_id: string
  started_at: Date; expires_at: Date | null; balances: PremiumSubscription["balances"]
}

async function readSubscription(db: Pool | PoolClient, scope: PremiumScope, id?: string): Promise<PremiumSubscription | null> {
  const { rows: [row] } = await db.query<SubscriptionRow>(`
    SELECT s.*, active, (
      SELECT jsonb_object_agg(resource, jsonb_build_object(
        'granted', granted, 'held', held, 'spent', spent,
        'available', CASE WHEN active THEN granted - held - spent ELSE 0 END,
        'expired', CASE WHEN active THEN 0 ELSE granted - held - spent END))
      FROM geo_premium_balances b WHERE b.subscription_id = s.id
    ) AS balances
    FROM geo_premium_subscriptions s
    CROSS JOIN LATERAL (SELECT s.expires_at IS NULL OR s.expires_at > statement_timestamp() AS active) eligibility
    WHERE s.owner_user_id = $1 AND s.client_id = $2 AND ($3::uuid IS NULL OR s.id = $3)
    ORDER BY s.started_at DESC LIMIT 1`, [scope.ownerUserId, scope.clientId, id ?? null])
  return row ? {
    id: row.id, scope: { ownerUserId: row.owner_user_id, clientId: row.client_id },
    activationKind: row.activation_kind ?? "paid-contract", activationNote: row.activation_note ?? null,
    status: row.active ? "active" : "expired", contractRef: row.contract_ref, paymentReference: row.payment_reference,
    termsVersion: row.terms_version, pricingVersion: row.pricing_version, paidCents: row.paid_cents,
    verifiedByUserId: row.verified_by_user_id, startedAt: row.started_at.toISOString(),
    expiresAt: row.expires_at?.toISOString() ?? null, balances: row.balances,
  } : null
}

export async function getPremiumSubscription(scope: PremiumScope): Promise<PremiumSubscription | null> {
  checkScope(scope)
  requirePremiumBackend()
  try {
    return await readSubscription(paymentStorePool(), scope)
  } catch (error) {
    // Checking funding for an ordinary workspace must not install a ledger.
    if (error instanceof Error && "code" in error && error.code === "42P01") return null
    throw error
  }
}

// Both sources use the same brand ledger. Internal activation records zero
// payment and a purpose note; it never creates a bank receipt or recharge.
export async function activatePremiumSubscription(input: ActivatePremiumInput): Promise<PremiumSubscription> {
  const { scope, termsVersion, paidCents } = input
  const internal = input.activationKind === "internal"
  if (internal ? paidCents !== 0 || termsVersion !== "internal" : paidCents !== 930000) invalid("开通来源与金额不一致")
  if (!internal && termsVersion !== "signed-9300" && termsVersion !== "signed-supplement") invalid("签约版本无效")
  const reference = (value: unknown) => identifier(typeof value === "string" ? value.normalize("NFKC").trim() : value)
  const contractRef = internal ? null : reference(input.contractRef)
  const paymentReference = internal ? null : reference(input.paymentReference)
  const requestId = internal ? reference(input.requestId) : null
  const note = internal ? input.activationNote?.trim() : null
  if (internal && (!note || note.length > 500 || input.contractRef != null || input.paymentReference != null)) invalid("请填写内部开通用途，内部开通不登记合同或到账流水")
  const admin = identifier(input.verifiedByUserId)
  let expiresAt: string | null = null
  if (input.expiresAt != null) {
    if (termsVersion === "signed-9300") invalid("原合同未约定到期日")
    if (typeof input.expiresAt !== "string" || !/(?:Z|[+-]\d\d:\d\d)$/i.test(input.expiresAt)
      || !Number.isFinite(Date.parse(input.expiresAt))) invalid("截止时间无效")
    expiresAt = new Date(input.expiresAt).toISOString()
  }
  return withPremiumBrandTransaction(scope, async db => {
    const workspace = await db.query("SELECT to_regclass('geo_workspace_clients') IS NOT NULL AS installed")
    if (!workspace.rows[0].installed) throw new PremiumStoreError("NOT_FOUND", "签约品牌不存在")
    const live = await db.query(`SELECT id FROM geo_workspace_clients
      WHERE user_id=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE`, [scope.ownerUserId, scope.clientId])
    if (!live.rowCount) throw new PremiumStoreError("NOT_FOUND", "签约品牌不存在或已删除")
    const { rows: [prior] } = internal
      ? await db.query<{id: string; matches: boolean}>(`
        SELECT id, activation_note=$4 AND expires_at IS NOT DISTINCT FROM $5::timestamptz AS matches
        FROM geo_premium_subscriptions WHERE owner_user_id=$1 AND client_id=$2
          AND activation_kind='internal' AND activation_request_id=$3`,
        [scope.ownerUserId, scope.clientId, requestId, note, expiresAt])
      : await db.query<{id: string; matches: boolean}>(`
        SELECT id, lower(contract_ref) = lower($3) AND lower(payment_reference) = lower($4)
          AND terms_version = $5 AND expires_at IS NOT DISTINCT FROM $6::timestamptz AS matches
        FROM geo_premium_subscriptions WHERE owner_user_id=$1 AND client_id=$2
          AND activation_kind='paid-contract' AND (lower(contract_ref)=lower($3) OR lower(payment_reference)=lower($4))`,
        [scope.ownerUserId, scope.clientId, contractRef, paymentReference, termsVersion, expiresAt])
    if (prior) {
      if (!prior.matches) conflict("提交信息与原开通记录不一致")
      return (await readSubscription(db, scope, prior.id))!
    }
    const current = await readSubscription(db, scope)
    if (current?.status === "active") conflict("该品牌已有有效的高级版订阅")
    if (expiresAt && (await db.query("SELECT $1::timestamptz <= statement_timestamp() AS expired", [expiresAt])).rows[0].expired) {
      invalid("签约截止时间已过")
    }
    const id = randomUUID()
    const inserted = await db.query(`INSERT INTO geo_premium_subscriptions
      (id,owner_user_id,client_id,contract_ref,payment_reference,terms_version,paid_cents,verified_by_user_id,expires_at,
       activation_kind,activation_note,activation_request_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING`,
    [id,scope.ownerUserId,scope.clientId,contractRef,paymentReference,termsVersion,paidCents,admin,expiresAt,
      internal ? "internal" : "paid-contract",note,requestId])
    if (!inserted.rowCount) conflict("合同或到账流水已被使用")
    await db.query(`INSERT INTO geo_premium_balances (subscription_id,resource,granted) VALUES
      ($1,'credits',60000), ($1,'news',200), ($1,'commercial',7200)`, [id])
    return (await readSubscription(db, scope, id))!
  })
}

// The caller changes its specific operation/order item in the SAME brand
// transaction. Releases and late receipts always name the original subscription.
export async function movePremiumQuota(db: PoolClient, input: {
  subscriptionId: string; resource: PremiumResource; transition: "reserve" | "settle" | "release"; amount: number
}): Promise<void> {
  const { subscriptionId, resource, transition, amount } = input
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 2147483647) invalid("额度数量无效")
  if (!["reserve","release","settle"].includes(transition)) invalid("额度操作无效")
  const { rows: [row] } = await db.query<{ active: boolean; live: boolean; available: number; held: number }>(`
    SELECT s.expires_at IS NULL OR s.expires_at > statement_timestamp() AS active,
      EXISTS (SELECT 1 FROM geo_workspace_clients w WHERE w.user_id=s.owner_user_id
        AND w.id=s.client_id AND w.deleted_at IS NULL) AS live,
      b.granted-b.spent-b.held AS available, b.held
    FROM geo_premium_balances b JOIN geo_premium_subscriptions s ON s.id=b.subscription_id
    WHERE b.subscription_id=$1 AND b.resource=$2 AND s.owner_user_id=current_setting('geo_premium.owner_user_id', true)
      AND s.client_id=current_setting('geo_premium.client_id', true) FOR UPDATE OF b`, [subscriptionId,resource])
  if (!row) throw new PremiumStoreError("NOT_FOUND", "品牌额度不存在")
  if (transition === "reserve") {
    if (!row.active || !row.live) throw new PremiumStoreError("INACTIVE", "签约品牌已删除或订阅已到期")
    if (row.available < amount) throw new PremiumStoreError("INSUFFICIENT", "品牌套餐余额不足")
  } else if (row.held < amount) conflict("该订阅的待结算额度不足")
  await db.query(`UPDATE geo_premium_balances SET held=held+$3, spent=spent+$4
    WHERE subscription_id=$1 AND resource=$2`,
  [subscriptionId, resource, transition === "reserve" ? amount : -amount, transition === "settle" ? amount : 0])
}

type OperationRow = {
  id: string; subscription_id: string; request_id: string; action: PremiumAction; credits: number
  pricing_version: string; input_digest: string; status: PremiumOperation["status"]; result: PremiumOperation["result"]
  created_at: Date; finished_at: Date | null
}
function asOperation(row: OperationRow): PremiumOperation {
  return {
    id: row.id, subscriptionId: row.subscription_id, requestId: row.request_id, action: row.action,
    credits: row.credits, pricingVersion: row.pricing_version, inputDigest: row.input_digest, status: row.status,
    result: row.result, createdAt: row.created_at.toISOString(), finishedAt: row.finished_at?.toISOString() ?? null,
  }
}

const operationByRequestSql = `SELECT * FROM geo_premium_operations
  WHERE owner_user_id=$1 AND client_id=$2 AND actor_key=$3 AND request_id=$4`

export async function getPremiumOperationByRequest(input: {
  scope: PremiumScope; actorKey: string; requestId: string
}): Promise<PremiumOperation | null> {
  checkScope(input.scope)
  const identity = [input.scope.ownerUserId, input.scope.clientId, identifier(input.actorKey), identifier(input.requestId)]
  requirePremiumBackend()
  try {
    const { rows: [row] } = await paymentStorePool().query<OperationRow>(operationByRequestSql, identity)
    return row ? asOperation(row) : null
  } catch (error) {
    // A first status check on an unused database must not create the ledger.
    if (error instanceof Error && "code" in error && error.code === "42P01") return null
    throw error
  }
}

type ReservePremiumInput = {
  scope: PremiumScope; actorKey: string; requestId: string; action: PremiumAction; inputDigest: string; units?: number
}

export function reservePremiumOperation(input: ReservePremiumInput) {
  return withPremiumBrandTransaction(input.scope, db => reservePremiumOperationInTransaction(db, input))
}

// The batch creator reserves every article in one brand transaction. Each
// article still has its own receipt and can finish, fail or be cancelled alone.
export async function reservePremiumOperationInTransaction(db: PoolClient, input: ReservePremiumInput): Promise<{
  created: boolean; operation: PremiumOperation
}> {
  const { scope, action } = input
  const actor = identifier(input.actorKey), requestId = identifier(input.requestId)
  const price = PREMIUM_ACTION_CREDITS.get(action)
  if (!price) invalid("不支持此计费动作")
  const units = input.units ?? 1
  // Detection permits 600 questions × 3 samples × 7 models per submission.
  if (!Number.isSafeInteger(units) || units < 1 || units > (action === "penetrationSlot" ? 12600 : action === "keywordQuestionUnit" ? 600 : 1)) invalid("计费数量无效")
  const credits = price * units
  if (typeof input.inputDigest !== "string" || !/^[a-f0-9]{64}$/i.test(input.inputDigest)) invalid("输入摘要无效")
  const digest = input.inputDigest.toLowerCase()
  const transactionScope = ` AND owner_user_id=current_setting('geo_premium.owner_user_id', true)
    AND client_id=current_setting('geo_premium.client_id', true)`
  const identity = [scope.ownerUserId, scope.clientId, actor, requestId]
  const { rows: [prior] } = await db.query<OperationRow>(operationByRequestSql + transactionScope, identity)
  if (prior) {
    if (prior.action !== action || prior.input_digest !== digest || (prior.status === "reserved" && prior.credits !== credits)) conflict("同一请求号的输入或计费动作已改变")
    return { created: false, operation: asOperation(prior) }
  }
  const { rows: [sub] } = await db.query(`SELECT id, pricing_version, public_daily_limit, public_concurrency_limit,
    (statement_timestamp() AT TIME ZONE 'Asia/Shanghai')::date::text AS day FROM geo_premium_subscriptions
    WHERE owner_user_id=$1 AND client_id=$2 ${transactionScope} AND (expires_at IS NULL OR expires_at>statement_timestamp())
    ORDER BY started_at DESC LIMIT 1`, identity.slice(0,2))
  if (!sub) throw new PremiumStoreError("INACTIVE", "品牌尚未开通或订阅已到期")
  if (action === "public_text_answer" || action === "employee_voice_answer") {
    const { rows: [usage] } = await db.query(`SELECT
      (SELECT count(*)::int FROM geo_premium_operations WHERE owner_user_id=$1 AND client_id=$2
        AND action IN ('public_text_answer','employee_voice_answer') AND status<>'released' AND budget_day=$3) AS today,
      (SELECT count(*)::int FROM geo_premium_operations WHERE owner_user_id=$1 AND client_id=$2
        AND action IN ('public_text_answer','employee_voice_answer') AND status='reserved') AS pending`, [...identity.slice(0,2),sub.day])
    if (usage.today + credits > sub.public_daily_limit) throw new PremiumStoreError("PUBLIC_DAILY_LIMIT", "今日公开问答预算已用完")
    if (usage.pending >= sub.public_concurrency_limit) throw new PremiumStoreError("PUBLIC_CONCURRENCY_LIMIT", "当前公开问答繁忙")
  }
  await movePremiumQuota(db, { subscriptionId: sub.id, resource: "credits", transition: "reserve", amount: credits })
  const inserted = await db.query<OperationRow>(`INSERT INTO geo_premium_operations
    (owner_user_id,client_id,actor_key,request_id,id,subscription_id,input_digest,action,credits,pricing_version,status,budget_day)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'reserved',$11) RETURNING *`,
  [...identity,randomUUID(),sub.id,digest,action,credits,sub.pricing_version,sub.day])
  return { created: true, operation: asOperation(inserted.rows[0]) }
}

async function readOperation(db: Pool | PoolClient, ref: PremiumOperationRef, inBrandTransaction = false): Promise<OperationRow | undefined> {
  checkScope(ref.scope)
  checkOperationId(ref.operationId)
  const { rows } = await db.query<OperationRow>(`SELECT * FROM geo_premium_operations
    WHERE id=$1 AND owner_user_id=$2 AND client_id=$3 AND actor_key=$4
      AND (NOT $5::boolean OR (owner_user_id=current_setting('geo_premium.owner_user_id', true)
        AND client_id=current_setting('geo_premium.client_id', true)))`,
  [ref.operationId,ref.scope.ownerUserId,ref.scope.clientId,identifier(ref.actorKey),inBrandTransaction])
  return rows[0]
}
export async function getPremiumOperation(ref: PremiumOperationRef): Promise<PremiumOperation | null> {
  await ensurePremiumSchema()
  const row = await readOperation(paymentStorePool(), ref)
  return row ? asOperation(row) : null
}

async function finishOperationInTransaction(db: PoolClient, ref: PremiumOperationRef, result: string | null, usedCredits?: number): Promise<PremiumOperation> {
  const status = result === null ? "released" : "settled"
  const prior = await readOperation(db, ref, true)
  if (!prior) throw new PremiumStoreError("NOT_FOUND", "操作不存在")
  const charged = usedCredits ?? prior.credits
  if (!Number.isSafeInteger(charged) || charged < 1 || charged > prior.credits || (charged !== prior.credits && prior.action !== "keywordQuestionUnit" && prior.action !== "penetrationSlot")) invalid("实际交付数量无效")
  if (prior.status === status) {
    if (result && (prior.credits !== charged || !(await db.query("SELECT result = $2::jsonb AS same FROM geo_premium_operations WHERE id=$1", [prior.id,result])).rows[0].same)) {
      conflict("已交付的结果与本次结算不一致")
    }
    return asOperation(prior)
  }
  if (prior.status !== "reserved") conflict("该操作已结束")
  await movePremiumQuota(db, {
    subscriptionId: prior.subscription_id, resource: "credits",
    transition: status === "settled" ? "settle" : "release", amount: charged,
  })
  if (charged < prior.credits) await movePremiumQuota(db, { subscriptionId: prior.subscription_id,
    resource: "credits", transition: "release", amount: prior.credits - charged })
  const updated = await db.query<OperationRow>(`UPDATE geo_premium_operations
    SET status=$2, result=$3::jsonb, credits=$4, finished_at=statement_timestamp() WHERE id=$1 RETURNING *`, [prior.id,status,result,charged])
  return asOperation(updated.rows[0])
}

type PremiumSettlement = PremiumOperationRef & { result: Record<string, unknown>; usedCredits?: number }

export async function settlePremiumOperationInTransaction(db: PoolClient, input: PremiumSettlement): Promise<PremiumOperation> {
  if (!input.result || typeof input.result !== "object" || Array.isArray(input.result) || !Object.keys(input.result).length) {
    invalid("结算前需保存已完成的交付结果")
  }
  const result = postgresJson(input.result)
  if (Buffer.byteLength(result) > 64 * 1024 || !result.startsWith("{") || result === "{}") invalid("交付结果格式无效或过大")
  return finishOperationInTransaction(db, input, result, input.usedCredits)
}

export function settlePremiumOperation(input: PremiumSettlement): Promise<PremiumOperation> {
  return withPremiumBrandTransaction(input.scope, db => settlePremiumOperationInTransaction(db, input))
}

// For staff reconciliation: write the verification evidence and release the
// original hold in one withPremiumBrandTransaction callback.
export function releasePremiumOperationInTransaction(db: PoolClient, ref: PremiumOperationRef): Promise<PremiumOperation> {
  return finishOperationInTransaction(db, ref, null)
}

export function releasePremiumOperation(ref: PremiumOperationRef): Promise<PremiumOperation> {
  return withPremiumBrandTransaction(ref.scope, db => releasePremiumOperationInTransaction(db, ref))
}

export async function listPremiumUsage(scope: PremiumScope, limit = 25): Promise<
  Pick<PremiumOperation,"id"|"action"|"status"|"credits"|"createdAt">[]
> {
  checkScope(scope)
  await ensurePremiumSchema()
  const { rows } = await paymentStorePool().query<Pick<OperationRow,"id"|"action"|"status"|"credits"|"created_at">>(
    `SELECT id,action,status,credits,created_at FROM geo_premium_operations
     WHERE owner_user_id=$1 AND client_id=$2 ORDER BY created_at DESC, id LIMIT $3`,
    [scope.ownerUserId,scope.clientId,Number.isFinite(limit) ? Math.max(1,Math.min(100,Math.floor(limit))) : 25])
  return rows.map(row => ({ id: row.id, action: row.action, status: row.status, credits: row.credits, createdAt: row.created_at.toISOString() }))
}
