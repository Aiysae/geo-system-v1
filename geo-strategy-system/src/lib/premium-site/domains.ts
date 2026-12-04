import "server-only"
import { randomBytes, randomUUID } from "node:crypto"
import { resolveTxt } from "node:dns/promises"
import { paymentStorePool } from "@/lib/payment-store"
import { withPremiumBrandTransaction, type PremiumScope } from "@/lib/premium/store"
import { PublicSiteError } from "@/lib/premium-public/sites"
import { isAppHostname, isPlatformHostname, normalizeDomain, platformHostname } from "./domain-host"
import { ensureSiteSchema } from "./schema"
import { activeSiteId } from "./store"

export type SiteDomain = {
  id: string
  hostname: string
  token: string
  verifiedAt: string | null
  checkedAt: string | null
}
const columns = 'id,hostname,token,verified_at::text AS "verifiedAt",checked_at::text AS "checkedAt"'
export const domainTxtName = (hostname: string) => "_geo-verify." + hostname
export const domainTxtValue = (token: string) => "shitu-geo=" + token

export function domainDnsTarget(): string | null {
  return normalizeDomain(process.env.PREMIUM_DOMAIN_CNAME_TARGET)
}

export async function readSiteDomain(siteId: string | null): Promise<SiteDomain | null> {
  if (!siteId) return null
  await ensureSiteSchema()
  const { rows } = await paymentStorePool().query<SiteDomain>(
    `SELECT ${columns} FROM geo_premium_site_domains WHERE site_id=$1`, [siteId],
  )
  return rows[0] || null
}

function expectedBinding(raw: unknown): string | null {
  if (raw === null || (typeof raw === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(raw))) return raw
  throw new PublicSiteError(400, "域名版本无效，请刷新页面。")
}

export async function bindSiteDomain(scope: PremiumScope, input: Record<string, unknown>) {
  const hostname = normalizeDomain(input.hostname), expected = expectedBinding(input.bindingId)
  if (!hostname || isAppHostname(hostname) || isPlatformHostname(hostname)) throw new PublicSiteError(400, "请填写客户自有的完整域名，不含协议、端口或路径；平台托管域名由系统分配。")
  await ensureSiteSchema()
  try {
    return await withPremiumBrandTransaction(scope, async db => {
      const siteId = await activeSiteId(db, scope, false)
      const { rows: [current] } = await db.query<SiteDomain>(
        `SELECT ${columns} FROM geo_premium_site_domains WHERE site_id=$1 FOR UPDATE`, [siteId],
      )
      // A repeated save must preserve its challenge and verification, not rotate it.
      if (current?.hostname === hostname) return current
      if ((current?.id || null) !== expected) throw new PublicSiteError(409, "域名已变更，请刷新后再操作。")
      if ((await db.query("SELECT 1 FROM geo_premium_site_domains WHERE hostname=$1 AND verified_at IS NOT NULL", [hostname])).rowCount)
        throw new PublicSiteError(409, "该域名已通过验证，请先在原品牌中解绑。")
      const { rows: [saved] } = await db.query<SiteDomain>(`
        INSERT INTO geo_premium_site_domains (site_id,id,hostname,token) VALUES($1,$2,$3,$4)
        ON CONFLICT (site_id) DO UPDATE SET id=excluded.id,hostname=excluded.hostname,token=excluded.token,
          verified_at=NULL,checked_at=NULL RETURNING ${columns}`,
      [siteId, randomUUID(), hostname, randomBytes(32).toString("hex")])
      return saved
    })
  } catch (error) {
    if ((error as { code?: string }).code === "23505") throw new PublicSiteError(409, "该域名已有绑定，请先在原品牌中解绑。")
    throw error
  }
}

export async function removeSiteDomain(scope: PremiumScope, bindingId: unknown) {
  const expected = expectedBinding(bindingId)
  await ensureSiteSchema()
  await withPremiumBrandTransaction(scope, async db => {
    const siteId = await activeSiteId(db, scope, false)
    const { rows: [current] } = await db.query<SiteDomain>(
      `SELECT ${columns} FROM geo_premium_site_domains WHERE site_id=$1 FOR UPDATE`, [siteId],
    )
    if (!current) return
    if (current.id !== expected) throw new PublicSiteError(409, "域名已变更，请刷新后再操作。")
    await db.query("DELETE FROM geo_premium_site_domains WHERE site_id=$1 AND id=$2", [siteId, expected])
  })
}

export async function verifySiteDomain(
  scope: PremiumScope, bindingId: unknown,
  lookup: (hostname: string) => Promise<string[][]> = resolveTxt,
) {
  const expected = expectedBinding(bindingId)
  await ensureSiteSchema()
  const current = await withPremiumBrandTransaction(scope, async db => {
    const siteId = await activeSiteId(db, scope, false)
    const { rows: [row] } = await db.query<SiteDomain>(
      `UPDATE geo_premium_site_domains SET verified_at=NULL,checked_at=statement_timestamp()
       WHERE site_id=$1 AND id=$2 RETURNING ${columns}`, [siteId, expected],
    )
    if (!row) throw new PublicSiteError(409, "域名已变更，请刷新后再验证。")
    return row
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  let verified = false
  try {
    const records = await Promise.race([
      lookup(domainTxtName(current.hostname)),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("DNS timeout")), 5000) }),
    ])
    verified = records.some(chunks => chunks.join("") === domainTxtValue(current.token))
  } catch { /* DNS errors and timeouts leave the binding unverified, including a recheck. */ }
  finally { clearTimeout(timer) }

  try { return await withPremiumBrandTransaction(scope, async db => {
    const siteId = await activeSiteId(db, scope, false)
    const { rows: [saved] } = await db.query<SiteDomain>(`
      UPDATE geo_premium_site_domains SET verified_at=CASE WHEN $3 THEN statement_timestamp() ELSE NULL END,
        checked_at=statement_timestamp() WHERE site_id=$1 AND id=$2 AND checked_at=$4::timestamptz RETURNING ${columns}`,
    [siteId, current.id, verified, current.checkedAt])
    // Verify/remove or verify/replace races cannot resurrect a revoked binding.
    if (!saved) throw new PublicSiteError(409, "域名已变更，请刷新后再验证。")
    return saved
  }) } catch (error) {
    if ((error as { code?: string }).code === "23505") throw new PublicSiteError(409, "该域名已通过验证，请先在原品牌中解绑。")
    throw error
  }
}

export async function siteForCustomHostname(hostname: string): Promise<string | null> {
  await ensureSiteSchema()
  if (isPlatformHostname(hostname)) {
    const siteId = /^s-([a-f0-9]{32})\./.exec(hostname)?.[1]
    if (!siteId || platformHostname(siteId) !== hostname) return null
    const { rows } = await paymentStorePool().query<{ siteId: string }>(`
      SELECT p.id AS "siteId" FROM geo_premium_site_deployments d
      JOIN geo_premium_public_sites_v1 p ON p.id=d.site_id AND p.enabled
      JOIN geo_workspace_clients w ON w.user_id=p.owner_user_id AND w.id=p.client_id AND w.deleted_at IS NULL
      JOIN geo_premium_site_layouts l ON l.site_id=p.id AND l.revision>0
      WHERE d.site_id=$1 AND d.hostname=$2 AND EXISTS (
        SELECT 1 FROM geo_premium_subscriptions s WHERE s.owner_user_id=p.owner_user_id AND s.client_id=p.client_id
        AND (s.expires_at IS NULL OR s.expires_at>statement_timestamp()))`, [siteId, hostname])
    return rows[0]?.siteId || null
  }
  const { rows } = await paymentStorePool().query<{ siteId: string }>(`
    SELECT p.id AS "siteId" FROM geo_premium_site_domains d
    JOIN geo_premium_public_sites_v1 p ON p.id=d.site_id AND p.enabled
    JOIN geo_workspace_clients w ON w.user_id=p.owner_user_id AND w.id=p.client_id AND w.deleted_at IS NULL
    WHERE d.hostname=$1 AND d.verified_at IS NOT NULL AND EXISTS (
      SELECT 1 FROM geo_premium_subscriptions s WHERE s.owner_user_id=p.owner_user_id AND s.client_id=p.client_id
      AND (s.expires_at IS NULL OR s.expires_at>statement_timestamp()))`, [hostname])
  return rows[0]?.siteId || null
}
