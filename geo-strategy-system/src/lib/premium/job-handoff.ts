import "server-only"

import type { PoolClient } from "pg"
import { kv } from "@/lib/kv"
import { jobIdFromRequest } from "@/lib/job-request-idempotency"
import { paymentStorePool } from "@/lib/payment-store"
import { workspaceStoreBackend } from "@/lib/workspace-store"
import { contentJobActors } from "./content-billing"
import { ensurePremiumSchema, PremiumStoreError, releasePremiumOperationInTransaction, withPremiumBrandTransaction,
  type PremiumOperationRef } from "./store"

type ContentKind = keyof typeof contentJobActors
const kindByActor = new Map<string, ContentKind>(Object.entries(contentJobActors).map(([kind, actor]) => [actor, kind as ContentKind]))

function jobLocation(ref: PremiumOperationRef, requestId: string) {
  const kind = kindByActor.get(ref.actorKey)
  if (!kind) throw new Error("未知的品牌任务类型")
  const { ownerUserId, clientId } = ref.scope
  if (kind === "penetration") {
    const id = jobIdFromRequest("pjob", ownerUserId, requestId)
    return { id, record: "geo:penetration-jobs:" + id, pending: "geo:penetration-jobs:pending", pointer: null }
  }
  if (kind === "questions") {
    const id = jobIdFromRequest("qjob", ownerUserId, requestId)
    return { id, record: "geo:question-jobs:" + id, pending: "geo:question-jobs:pending", pointer: null }
  }
  const id = jobIdFromRequest("bgjob", ownerUserId, JSON.stringify([kind, clientId, requestId]))
  return { id, record: "geo:background-jobs:" + id, pending: "geo:background-jobs:pending",
    pointer: (actorUserId: string) => `geo:background-job-requests:${actorUserId}:${kind}:${requestId}` }
}

type HandoffJob = {
  ownerUserId: string
  workspaceOwnerUserId?: string
  clientId: string
  reservation?: { premium?: PremiumOperationRef }
  premiumReservation?: PremiumOperationRef
}

async function handoff(db: PoolClient, ref: PremiumOperationRef, initialWrite?: () => Promise<void>) {
  const { rows: [row] } = await db.query(`SELECT request_id,status,job_handed_off FROM geo_premium_operations
    WHERE id=$1 AND owner_user_id=$2 AND client_id=$3 AND actor_key=$4`,
  [ref.operationId, ref.scope.ownerUserId, ref.scope.clientId, ref.actorKey])
  if (!row || row.status !== "reserved") {
    if (initialWrite) throw new PremiumStoreError("CONFLICT", "该笔任务预占已结束")
    return
  }
  const location = jobLocation(ref, row.request_id)
  // A failed Redis read is never evidence of an absent job. Do not use a
  // process-local cache to decide whether a real paid reservation can be released.
  let existing = await kv.get<HandoffJob>(location.record)
  if (!existing && row.job_handed_off) {
    if (initialWrite) throw new PremiumStoreError("CONFLICT", "已交接任务暂未查到，请稍后重试")
    return
  }
  if (!existing && initialWrite) {
    await initialWrite()
    existing = await kv.get<HandoffJob>(location.record)
    if (!existing) throw new Error("品牌任务尚未写入共享存储")
  }
  if (!existing) {
    // The age filter exceeds the creator's 120-second Redis lease. Legacy
    // creators that are still holding a live lease are allowed to finish.
    const pointer = location.pointer && await kv.get<string>(location.pointer(ref.scope.ownerUserId))
    if (pointer?.startsWith("pending:")) return
    await releasePremiumOperationInTransaction(db, ref)
    return
  }
  const linked = existing.premiumReservation || existing.reservation?.premium
  if (!existing.ownerUserId || (existing.workspaceOwnerUserId || existing.ownerUserId) !== ref.scope.ownerUserId
    || existing.clientId !== ref.scope.clientId || linked?.operationId !== ref.operationId
    || linked.actorKey !== ref.actorKey || linked.scope.ownerUserId !== ref.scope.ownerUserId
    || linked.scope.clientId !== ref.scope.clientId) {
    throw new Error("已有任务与品牌预占不一致")
  }
  await kv.sadd(location.pending, location.id)
  if (location.pointer) await kv.set(location.pointer(existing.ownerUserId), location.id, { ex: 7 * 24 * 3600 })
  if (!row.job_handed_off) await db.query("UPDATE geo_premium_operations SET job_handed_off=true WHERE id=$1", [ref.operationId])
  return { id: location.id, ownerUserId: existing.ownerUserId }
}

// Both initial publication and reconciliation hold the same brand lock. A slow
// creator that lost to reconciliation cannot enqueue a previously released job.
export async function handoffPremiumContentJob(ref: PremiumOperationRef, initialWrite: () => Promise<void>) {
  return (await withPremiumBrandTransaction(ref.scope, db => handoff(db, ref, initialWrite)))?.id
}

export async function reconcilePremiumContentHandoffs() {
  if (!process.env.DATABASE_URL || workspaceStoreBackend() !== "postgres") return
  const pool = paymentStorePool()
  if (!(await pool.query("SELECT to_regclass('geo_premium_operations') AS ledger")).rows[0].ledger) return
  await ensurePremiumSchema()
  let cursor: string | null = null
  do {
    const { rows }: { rows: { id: string; owner_user_id: string; client_id: string; actor_key: string }[] } = await pool.query(
      `SELECT id,owner_user_id,client_id,actor_key FROM geo_premium_operations
       WHERE status='reserved' AND (NOT job_handed_off OR actor_key='workspace:penetration') AND actor_key=ANY($1::text[])
         AND created_at < statement_timestamp()-interval '3 minutes' AND ($2::uuid IS NULL OR id > $2)
       ORDER BY id LIMIT 100`, [[...kindByActor.keys()], cursor])
    for (const row of rows) {
      const ref = { scope: { ownerUserId: row.owner_user_id, clientId: row.client_id }, actorKey: row.actor_key, operationId: row.id }
      try {
        const job = await withPremiumBrandTransaction(ref.scope, db => handoff(db, ref))
        if (job?.id.startsWith("pjob_")) await (await import("@/lib/penetration/jobs")).getPenetrationJob(job.id, job.ownerUserId)
        else if (job?.id.startsWith("qjob_")) await (await import("@/lib/geo-strategy/question-jobs")).getQuestionJob(job.id, job.ownerUserId)
        else if (job) await (await import("@/lib/background-jobs")).getBackgroundJob(job.id, job.ownerUserId)
      }
      catch (error) { console.error("[premium-job-handoff]", row.id, error instanceof Error ? error.message : error) }
    }
    cursor = rows.length === 100 ? rows[rows.length - 1].id : null
  } while (cursor)
}

let interval: ReturnType<typeof setInterval> | undefined
let sweep: Promise<void> | undefined
export function startPremiumContentReconciliation() {
  if (!process.env.DATABASE_URL || workspaceStoreBackend() !== "postgres") return
  const run = () => sweep ??= reconcilePremiumContentHandoffs()
    .catch(error => console.error("[premium-job-handoff] reconciliation failed", error instanceof Error ? error.message : error))
    .finally(() => { sweep = undefined })
  if (!interval) {
    interval = setInterval(run, 60_000)
    interval.unref()
  }
  return run()
}
