import "server-only"
import { createHash, randomUUID } from "node:crypto"
import { paymentStorePool } from "@/lib/payment-store"
import type { PremiumScope } from "@/lib/premium/types"
import { PublicSiteError } from "@/lib/premium-public/sites"
import { ensureSiteSchema } from "./schema"
import type { SiteLead } from "./types"

type VisitInput = {
  scope: PremiumScope
  source: "site" | "card"
  sourceId: string
  visitorKey: string
  entry?: string
}

function visitIdentity(input: VisitInput) {
  if (!input.sourceId || !input.visitorKey) throw new PublicSiteError(401, "请重新进入访客页面。")
  const hash = createHash("sha256").update(input.visitorKey).digest("hex")
  return [
    randomUUID(),
    input.scope.ownerUserId,
    input.scope.clientId,
    input.source,
    input.sourceId,
    hash,
    input.entry?.trim().slice(0, 200) || (input.source === "site" ? "官网首页" : "员工名片"),
  ]
}
const visitCols = "id, owner_user_id, client_id, source, source_id, visitor_hash, entry"
const sessionKey = "(owner_user_id, client_id, source, source_id, visitor_hash)"

// Callers resolve the public entry and validate the signed visitor before recording an event.
export async function recordPremiumVisit(input: VisitInput & { event: "view" | "inquiry" | "material" }) {
  await ensureSiteSchema()
  const column =
    input.event === "inquiry" ? "last_inquiry" : input.event === "material" ? "last_material" : null
  await paymentStorePool().query(
    column
      ? `INSERT INTO geo_premium_site_visits(${visitCols},${column}) VALUES ($1,$2,$3,$4,$5,$6,$7,now())
       ON CONFLICT ${sessionKey} DO UPDATE SET ${column}=now()`
      : `INSERT INTO geo_premium_site_visits(${visitCols}) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT ${sessionKey} DO NOTHING`,
    visitIdentity(input),
  )
}

export async function recordPremiumLead(input: VisitInput & { contact: string; message?: string }) {
  if (
    typeof input.contact !== "string" ||
    !input.contact.trim() ||
    input.contact.length > 160 ||
    (input.message !== undefined && (typeof input.message !== "string" || input.message.length > 1000))
  ) {
    throw new PublicSiteError(400, "请填写联系方式，留言请控制在 1000 字以内。")
  }
  await ensureSiteSchema()
  await paymentStorePool().query(
    `INSERT INTO geo_premium_site_visits(${visitCols},contact,message,consent_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
    ON CONFLICT ${sessionKey} DO UPDATE SET contact=EXCLUDED.contact,message=EXCLUDED.message,
    consent_at=COALESCE(geo_premium_site_visits.consent_at,now())`,
    [...visitIdentity(input), input.contact.trim(), (input.message || "").trim()],
  )
}

export const pageSize = 20
export async function listPremiumLeads(scope: PremiumScope, page: number): Promise<SiteLead[]> {
  await ensureSiteSchema()
  const { rows } = await paymentStorePool().query<SiteLead>(
    `SELECT id, source, source_id AS "sourceId", entry, contact,
    message, stage, consent_at::text AS "createdAt", last_inquiry IS NOT NULL AS inquiry, last_material IS NOT NULL AS material
    FROM geo_premium_site_visits WHERE owner_user_id=$1 AND client_id=$2 AND consent_at IS NOT NULL
    ORDER BY consent_at DESC, id LIMIT $3 OFFSET $4`,
    [scope.ownerUserId, scope.clientId, pageSize, (page - 1) * pageSize],
  )
  return rows
}

export async function updateLeadStage(scope: PremiumScope, id: string, stage: unknown) {
  if (
    !["new", "following", "closed"].some((s) => s === stage) ||
    !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)
  ) {
    throw new PublicSiteError(400, "线索或跟进阶段不正确。")
  }
  const { rowCount } = await paymentStorePool().query(
    `UPDATE geo_premium_site_visits SET stage=$4
    WHERE owner_user_id=$1 AND client_id=$2 AND id=$3 AND consent_at IS NOT NULL`,
    [scope.ownerUserId, scope.clientId, id, stage],
  )
  if (!rowCount) throw new PublicSiteError(404, "未找到该品牌的线索。")
}
