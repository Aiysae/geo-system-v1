import "server-only"
import type { PoolClient } from "pg"
import { paymentStorePool } from "@/lib/payment-store"
import { withPremiumBrandTransaction } from "@/lib/premium/store"
import { getManageSite, PublicSiteError } from "@/lib/premium-public/sites"
import type { SourceVersion } from "@/lib/premium-public/types"
import { listSystemOutputRecords } from "@/lib/system-output/store"
import { ensureSiteSchema } from "./schema"
import { listPremiumLeads, pageSize } from "./leads"
import { defaultLayout, type SiteArticle, type SiteLayout, type SiteScope } from "./types"
import { domainDnsTarget, readSiteDomain } from "./domains"
import type { SiteWorkbenchOptions } from "./permissions"

export const beijingDay = "(statement_timestamp() AT TIME ZONE 'Asia/Shanghai')::date"
export const uuidPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
export const articleColumns = `id,title,CASE WHEN status='deferred' THEN '' ELSE body END AS body,
  version,status,origin,scheduled_on::text AS "scheduledOn",published_at::text AS "publishedAt",issue`

export async function activeSiteId(db: PoolClient, scope: SiteScope, enabled = true): Promise<string> {
  const {
    rows: [site],
  } = await db.query<{ id: string; enabled: boolean }>(
    `
    SELECT p.id,p.enabled FROM geo_premium_public_sites_v1 p JOIN geo_workspace_clients w
      ON w.user_id=p.owner_user_id AND w.id=p.client_id AND w.deleted_at IS NULL
    WHERE p.owner_user_id=$1 AND p.client_id=$2
      AND (($3::text IS NULL AND p.parent_site_id IS NULL) OR p.id=$3) AND EXISTS (SELECT 1 FROM geo_premium_subscriptions s
      WHERE s.owner_user_id=w.user_id AND s.client_id=w.id AND (s.expires_at IS NULL OR s.expires_at>statement_timestamp()))
    FOR SHARE OF p,w`,
    [scope.ownerUserId, scope.clientId, scope.siteId ?? null],
  )
  if (!site || (enabled && !site.enabled))
    throw new PublicSiteError(409, "请先完成该品牌的公开设置并开启官网。")
  return site.id
}

export function boundedText(value: unknown, max: number, required = false): string {
  if (
    typeof value !== "string" ||
    value.length > max ||
    (required && !value.trim()) ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
  ) {
    throw new PublicSiteError(400, "文字为空、超出长度或含无效字符。")
  }
  return value.trim()
}

export async function readSiteLayout(
  siteId: string | null,
): Promise<{ revision: number; layout: SiteLayout }> {
  if (!siteId) return { revision: 0, layout: defaultLayout }
  await ensureSiteSchema()
  const { rows } = await paymentStorePool().query<{ revision: number; layout: SiteLayout }>(
    "SELECT revision,layout FROM geo_premium_site_layouts WHERE site_id=$1",
    [siteId],
  )
  return rows[0] || { revision: 0, layout: defaultLayout }
}

export async function saveSiteLayout(scope: SiteScope, revision: unknown, raw: unknown) {
  if (!Number.isSafeInteger(revision) || !raw || typeof raw !== "object")
    throw new PublicSiteError(400, "版式版本无效。")
  const { validateBuilderLayout } = await import("./builder-generation")
  const layout = validateBuilderLayout(raw)
  await ensureSiteSchema()
  const { assertSiteImages } = await import("./images")
  await assertSiteImages(scope, layout)
  return withPremiumBrandTransaction(scope, async (db) => {
    const siteId = await activeSiteId(db, scope, false)
    const result =
      revision === 0
        ? await db.query("INSERT INTO geo_premium_site_layouts VALUES($1,1,$2) ON CONFLICT DO NOTHING", [
            siteId,
            layout,
          ])
        : await db.query(
            "UPDATE geo_premium_site_layouts SET revision=revision+1, layout=$2 WHERE site_id=$1 AND revision=$3",
            [siteId, layout, revision],
          )
    if (!result.rowCount) throw new PublicSiteError(409, "版式已更新，请刷新后再发布。")
  })
}

export function sourcesStillApproved(refs: SourceVersion[], allowed: ReadonlyMap<string, SourceVersion>) {
  return refs.every((ref) => allowed.get(ref.assetId)?.version === ref.version)
}

export async function getPublicArticles(
  siteId: string,
  allowed: ReadonlyMap<string, SourceVersion>,
  id?: string,
) {
  if (id !== undefined && !uuidPattern.test(id)) return []
  await ensureSiteSchema()
  const admitted = [...allowed.values()].map(({ assetId, version }) => ({ assetId, version }))
  const { rows } = await paymentStorePool().query<{
    id: string
    title: string
    body: string
    publishedAt: string
  }>(
    `
    SELECT id,title,CASE WHEN $3::uuid IS NULL THEN left(body,120) ELSE body END AS body,published_at::text AS "publishedAt"
    FROM geo_premium_site_articles WHERE site_id=$1 AND status='published' AND sources <@ $2::jsonb
    AND ($3::uuid IS NULL OR id=$3) ORDER BY published_at DESC,id`,
    [siteId, JSON.stringify(admitted), id ?? null],
  )
  return rows
}

export async function getPremiumSiteMetrics(scope: SiteScope) {
  await ensureSiteSchema()
  const {
    rows: [counts],
  } = await paymentStorePool().query<{
    businessDate: string
    generated: number
    published: number
    uniqueArticles: number
    generationReserved: number
    visitors: number
    inquiries: number
    leads: number
  }>(
    `WITH daily AS (
    SELECT t.stage, a.id, a.status FROM geo_premium_public_sites_v1 p JOIN geo_premium_site_slots t ON t.site_id=p.id
    JOIN geo_premium_site_articles a ON a.id=t.article_id WHERE p.owner_user_id=$1 AND p.client_id=$2
    AND t.business_date=${beijingDay}
  ) SELECT ${beijingDay}::text AS "businessDate",
    (SELECT count(*)::int FROM daily WHERE stage='generate' AND status<>'generating') AS generated,
    (SELECT count(*)::int FROM daily WHERE stage='generate' AND status='generating') AS "generationReserved",
    (SELECT count(*)::int FROM daily WHERE stage='publish') AS published,
    (SELECT count(DISTINCT id)::int FROM daily WHERE status<>'generating') AS "uniqueArticles",
    count(*)::int AS visitors,count(last_inquiry)::int AS inquiries,count(consent_at)::int AS leads
    FROM geo_premium_site_visits WHERE owner_user_id=$1 AND client_id=$2`,
    [scope.ownerUserId, scope.clientId],
  )
  return counts
}

export async function getSiteWorkbench(scope: SiteScope, articlePage = 1, leadPage = 1, options: SiteWorkbenchOptions = {}) {
  const [{ config }] = await Promise.all([getManageSite(scope), ensureSiteSchema()])
  const [look, articles, metrics, leads, outputs, domain] = await Promise.all([
    readSiteLayout(config.siteId),
    paymentStorePool().query<SiteArticle>(
      `SELECT ${articleColumns} FROM geo_premium_site_articles
      WHERE site_id=$1 ORDER BY created_at DESC,id LIMIT $2 OFFSET $3`,
      [config.siteId, pageSize, (articlePage - 1) * pageSize],
    ),
    getPremiumSiteMetrics(scope),
    options.includeManagement === false ? [] : listPremiumLeads(scope, leadPage),
    options.includeOutputs === false ? { items: [] } : listSystemOutputRecords(scope.ownerUserId, {
      clientId: scope.clientId,
      kind: "article_generation",
      status: "succeeded",
      pageSize: 20,
    }),
    options.includeManagement === false ? null : readSiteDomain(config.siteId),
  ])
  return {
    config,
    domain,
    domainDnsTarget: options.includeManagement === false ? null : domainDnsTarget(),
    ...look,
    articles: articles.rows,
    metrics,
    leads,
    outputs: outputs.items.map((o) => ({
      id: o.id,
      title: o.summary.title,
      at: o.completedAt || o.createdAt,
    })),
  }
}
