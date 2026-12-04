import "server-only"

import { paymentStorePool } from "@/lib/payment-store"
import { releasePremiumOperationInTransaction, withPremiumBrandTransaction, type PremiumScope } from "@/lib/premium/store"
import { ensurePremiumPublicSchema } from "./sites"

const reviewColumns = `operator_user_id AS "operatorUserId", database_role AS "databaseRole",
  reason, reviewed_at AS "reviewedAt"`

export async function inspectPublicOperations(scope: PremiumScope, operationId?: string) {
  // Inspection also works on a fresh database, without migrating or writing it.
  const db = paymentStorePool()
  const { rows: [tables] } = await db.query(`SELECT to_regclass('geo_premium_operations') AS ledger,
    to_regclass('geo_premium_public_reviews_v1') AS reviews`)
  if (!tables.ledger) return []
  const { rows } = await db.query(`SELECT id, status, request_id AS "requestId", created_at AS "createdAt",
    finished_at AS "finishedAt", (result IS NOT NULL) AS "hasResult"
    FROM geo_premium_operations WHERE owner_user_id=$1 AND client_id=$2 AND action='public_text_answer'
    AND CASE WHEN $3::uuid IS NULL THEN status='reserved' ELSE id=$3 END
    ORDER BY created_at, id LIMIT 100`, [scope.ownerUserId, scope.clientId, operationId || null])
  if (rows[0] && operationId && tables.reviews) {
    const review = await db.query(`SELECT ${reviewColumns} FROM geo_premium_public_reviews_v1 WHERE operation_id=$1`, [operationId])
    rows[0].review = review.rows[0] || null
  }
  return rows
}

export async function releaseReviewedPublicOperation(input: {
  scope: PremiumScope; operationId: string; operatorUserId: string; reason: string
}) {
  const { scope, operationId, operatorUserId } = input
  const reason = input.reason.trim()
  if (!operatorUserId || reason.length < 4 || reason.length > 500 || reason.includes("\0")) {
    throw new Error("人工结案需要核实记录及操作者。")
  }
  await ensurePremiumPublicSchema()
  return withPremiumBrandTransaction(scope, async db => {
    const { rows: [op] } = await db.query(`SELECT actor_key, status, result IS NOT NULL AS delivered
      FROM geo_premium_operations WHERE id=$1 AND owner_user_id=$2 AND client_id=$3 AND action='public_text_answer'`,
    [operationId, scope.ownerUserId, scope.clientId])
    if (!op) throw new Error("该品牌没有此问答操作。")
    if (op.status === "settled" || op.delivered) throw new Error("该问题已有已交付答复。")
    if (op.status === "reserved") {
      await releasePremiumOperationInTransaction(db, { scope, operationId, actorKey: op.actor_key })
      await db.query(`INSERT INTO geo_premium_public_reviews_v1 (operation_id,operator_user_id,reason)
        VALUES ($1,$2,$3)`, [operationId, operatorUserId, reason])
    }
    const review = await db.query(`SELECT ${reviewColumns} FROM geo_premium_public_reviews_v1 WHERE operation_id=$1`, [operationId])
    return { id: operationId, status: "released", changed: op.status === "reserved", review: review.rows[0] || null }
  })
}
