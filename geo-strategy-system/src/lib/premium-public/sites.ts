import "server-only"

import { createHash, randomUUID } from "node:crypto"
import { normalizeClientKnowledgeBase, selectKnowledgeAssets } from "@/lib/client-knowledge-base"
import { paymentStorePool } from "@/lib/payment-store"
import { ensurePremiumSchema, getPremiumSubscription } from "@/lib/premium/store"
import type { SiteScope } from "@/lib/premium-site/types"
import { getWorkspaceClientSections } from "@/lib/workspace-store"
import type { GeoKnowledgeAsset } from "@/types/geo-methodology"
import type { ManageSiteView, SiteSettings, SourceOption, SourceVersion } from "./types"

type StoredSite = SiteSettings & { siteId: string; scope: SiteScope }

export class PublicSiteError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

const validSiteId = /^[a-f0-9]{32}$/
const maxSources = 100
const siteColumns = `id AS "siteId", revision, enabled, display_name AS "displayName", contact,
  approvals AS "approvedSources", json_build_object('ownerUserId',owner_user_id,'clientId',client_id,'siteId',id) AS scope`
const schemaGlobal = globalThis as typeof globalThis & { __premiumPublicSchema?: Promise<void> }

export function ensurePremiumPublicSchema(): Promise<void> {
  // This simple-query batch holds the schema lock through its implicit transaction.
  return schemaGlobal.__premiumPublicSchema ??= ensurePremiumSchema().then(() => paymentStorePool().query(`
    SELECT pg_advisory_xact_lock(hashtext('geo_premium_public_sites_v1'));
    CREATE TABLE IF NOT EXISTS geo_premium_public_sites_v1 (
      id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, client_id TEXT NOT NULL,
      revision INTEGER NOT NULL, enabled BOOLEAN NOT NULL, display_name TEXT NOT NULL,
      contact TEXT NOT NULL, approvals JSONB NOT NULL
    );
    ALTER TABLE geo_premium_public_sites_v1 ADD COLUMN IF NOT EXISTS parent_site_id TEXT REFERENCES geo_premium_public_sites_v1(id);
    ALTER TABLE geo_premium_public_sites_v1 ADD COLUMN IF NOT EXISTS site_kind TEXT NOT NULL DEFAULT 'primary'
      CHECK(site_kind IN ('primary','city','third-party'));
    ALTER TABLE geo_premium_public_sites_v1 ADD COLUMN IF NOT EXISTS source_page_slug TEXT;
    ALTER TABLE geo_premium_public_sites_v1 DROP CONSTRAINT IF EXISTS geo_premium_public_sites_v1_owner_user_id_client_id_key;
    CREATE UNIQUE INDEX IF NOT EXISTS geo_premium_primary_site ON geo_premium_public_sites_v1(owner_user_id,client_id)
      WHERE parent_site_id IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS geo_premium_satellite_source ON geo_premium_public_sites_v1(parent_site_id,source_page_slug)
      WHERE parent_site_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS geo_premium_public_reviews_v1 (
      operation_id UUID PRIMARY KEY REFERENCES geo_premium_operations(id),
      operator_user_id TEXT NOT NULL, database_role TEXT NOT NULL DEFAULT session_user,
      reason TEXT NOT NULL, reviewed_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp()
    )
  `)).then(() => undefined).catch(error => {
    delete schemaGlobal.__premiumPublicSchema
    throw error
  })
}

/** Site selection never changes the workspace owner, customer or subscription. */
export async function selectedSiteScope(scope: SiteScope, siteId?: unknown): Promise<SiteScope> {
  if (siteId === undefined) return { ownerUserId: scope.ownerUserId, clientId: scope.clientId }
  if (typeof siteId !== "string" || !validSiteId.test(siteId)) throw new PublicSiteError(400, "官网编号无效。")
  await ensurePremiumPublicSchema()
  const result = await paymentStorePool().query(
    "SELECT 1 FROM geo_premium_public_sites_v1 WHERE id=$1 AND owner_user_id=$2 AND client_id=$3",
    [siteId, scope.ownerUserId, scope.clientId],
  )
  if (!result.rowCount) throw new PublicSiteError(404, "官网不存在或不属于当前客户。")
  return { ownerUserId: scope.ownerUserId, clientId: scope.clientId, siteId }
}

export async function materialCatalog(scope: SiteScope) {
  const snapshot = await getWorkspaceClientSections(scope.ownerUserId, scope.clientId, ["knowledgeBase"])
  if (!snapshot) return null
  const core = snapshot.sections.core || {}
  const name = String(core.ourBrand || core.name || "").slice(0, 80)
  const kb = normalizeClientKnowledgeBase(snapshot.sections.knowledgeBase?.knowledgeBase, {
    subjectName: name, subjectType: core.subjectType === "person" ? "person" : "brand",
  })
  const eligible = kb.assets.filter(asset => asset.content && asset.kind !== "competitor"
    && ["provided", "sourceLinked", "reviewed", "verified"].includes(asset.status))
  // Legacy knowledge records can contain repeated IDs. Never grant an ambiguous ID.
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const asset of eligible) {
    if (seen.has(asset.id)) duplicates.add(asset.id)
    seen.add(asset.id)
  }
  kb.assets = eligible.filter(asset => !duplicates.has(asset.id))
  const options = new Map(kb.assets.map(asset => [asset.id, sourceOption(scope, asset)]))
  return { name, kb, options, versions: snapshot.versions }
}

function sourceOption(scope: SiteScope, asset: GeoKnowledgeAsset): SourceOption {
  const version = createHash("sha256").update(JSON.stringify([
    scope.ownerUserId, scope.clientId, asset.id, asset.title, asset.content, asset.status, asset.updatedAt,
  ])).digest("hex")
  return { assetId: asset.id, version, title: asset.title.slice(0, 100), text: asset.content.slice(0, 600) }
}

async function managerCatalog(scope: SiteScope) {
  const [catalog, subscription] = await Promise.all([materialCatalog(scope), getPremiumSubscription(scope)])
  if (!catalog || subscription?.status !== "active") {
    throw new PublicSiteError(403, "当前账号没有该品牌的公开问答管理权限。")
  }
  return catalog
}

export async function getManageSite(scope: SiteScope): Promise<ManageSiteView> {
  const [catalog] = await Promise.all([managerCatalog(scope), ensurePremiumPublicSchema()])
  const { rows } = await paymentStorePool().query<StoredSite>(
    `SELECT ${siteColumns} FROM geo_premium_public_sites_v1 WHERE owner_user_id=$1 AND client_id=$2
      AND (($3::text IS NULL AND parent_site_id IS NULL) OR id=$3)`,
    [scope.ownerUserId, scope.clientId, scope.siteId ?? null],
  )
  const site = rows[0]
  if (scope.siteId && !site) throw new PublicSiteError(404, "官网不存在或不属于当前客户。")
  return {
    config: {
      siteId: site?.siteId ?? null,
      revision: site?.revision ?? 0,
      enabled: site?.enabled ?? false,
      displayName: site?.displayName ?? catalog.name,
      contact: site?.contact ?? "",
      approvedSources: (site?.approvedSources || []).filter(ref => catalog.options.get(ref.assetId)?.version === ref.version),
    },
    sources: [...catalog.options.values()],
  }
}

function hasOnly(data: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(data).every(key => keys.includes(key))
}

function validLabel(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length <= limit && !/[\u0000-\u001f\u007f]/.test(value)
}

function parseSettings(data: Record<string, unknown>): SiteSettings {
  if (!hasOnly(data, ["revision", "enabled", "displayName", "contact", "approvedSources"])
    || !Number.isSafeInteger(data.revision) || Number(data.revision) < 0
    || typeof data.enabled !== "boolean" || !validLabel(data.displayName, 80) || !data.displayName.trim()
    || !validLabel(data.contact, 200) || (data.enabled && !data.contact.trim())
    || !Array.isArray(data.approvedSources) || data.approvedSources.length > maxSources) {
    throw new PublicSiteError(400, "请填写对外名称、人工联系方式，并检查所选资料。")
  }
  const selected = new Set<string>()
  const approvedSources: SourceVersion[] = []
  for (const ref of data.approvedSources) {
    if (!ref || typeof ref !== "object" || !hasOnly(ref, ["assetId", "version"])
      || !validLabel(ref.assetId, 140) || typeof ref.version !== "string"
      || !/^[a-f0-9]{64}$/.test(ref.version) || selected.has(ref.assetId)) {
      throw new PublicSiteError(400, "所选资料编号或版本无效。")
    }
    selected.add(ref.assetId)
    approvedSources.push({ assetId: ref.assetId, version: ref.version })
  }
  return { revision: Number(data.revision), enabled: data.enabled, displayName: data.displayName.trim(),
    contact: data.contact.trim(), approvedSources }
}

export async function saveManageSite(scope: SiteScope, data: Record<string, unknown>) {
  const settings = parseSettings(data)
  const [catalog] = await Promise.all([managerCatalog(scope), ensurePremiumPublicSchema()])
  if (!settings.approvedSources.every(ref => catalog.options.get(ref.assetId)?.version === ref.version)) {
    throw new PublicSiteError(409, "资料已更新或已移除，请重新载入后确认公开版本。")
  }
  const values = [scope.ownerUserId, scope.clientId, settings.enabled, settings.displayName, settings.contact,
    JSON.stringify(settings.approvedSources)]
  const db = paymentStorePool()
  if (scope.siteId && settings.revision === 0) throw new PublicSiteError(409, "官网设置版本已变化，请重新载入。")
  const saved = settings.revision === 0
    ? await db.query(`INSERT INTO geo_premium_public_sites_v1
        (owner_user_id,client_id,enabled,display_name,contact,approvals,revision,id)
        VALUES ($1,$2,$3,$4,$5,$6,1,$7) ON CONFLICT (owner_user_id,client_id) WHERE parent_site_id IS NULL DO NOTHING`,
      [...values, randomUUID().replaceAll("-", "")])
    : await db.query(`UPDATE geo_premium_public_sites_v1 SET enabled=$3, display_name=$4, contact=$5,
        approvals=$6, revision=revision+1 WHERE owner_user_id=$1 AND client_id=$2 AND revision=$7
        AND (($8::text IS NULL AND parent_site_id IS NULL) OR id=$8)`,
      [...values, settings.revision, scope.siteId ?? null])
  if (!saved.rowCount) throw new PublicSiteError(409, "设置已在另一处更新，请重新载入后确认。")
  return getManageSite(scope)
}

export async function loadOpenSite(siteId: string) {
  if (!validSiteId.test(siteId)) return null
  await ensurePremiumPublicSchema()
  const { rows } = await paymentStorePool().query<StoredSite>(
    `SELECT ${siteColumns} FROM geo_premium_public_sites_v1 WHERE id=$1 AND enabled`, [siteId],
  )
  const site = rows[0]
  if (!site) return null
  const [catalog, subscription] = await Promise.all([materialCatalog(site.scope), getPremiumSubscription(site.scope)])
  if (!catalog || subscription?.status !== "active") return null
  const allowed = new Map<string, SourceOption>()
  for (const ref of site.approvedSources) {
    const option = catalog.options.get(ref.assetId)
    if (option?.version === ref.version) allowed.set(ref.assetId, option)
  }
  // Automatic website preparation grants access to the published copy only.
  // Keep the original knowledge assets out of the public answer catalog.
  const { readPublishedWebsiteSources } = await import("@/lib/premium-site/builder-materials")
  const websiteSources = await readPublishedWebsiteSources(siteId, allowed)
  for (const source of websiteSources) allowed.set(source.assetId, source)
  return {
    site, allowed, knowledgeRevision: catalog.kb.revision,
    retrieve(question: string) {
      const assets = catalog.kb.assets.filter(asset => allowed.has(asset.id))
      const websiteAssets = websiteSources.map(source => ({
        id: source.assetId, title: source.title, content: source.text,
        kind: "service" as const, status: "verified" as const,
      }))
      const knowledgeBase = normalizeClientKnowledgeBase({ ...catalog.kb, assets: [...assets, ...websiteAssets] }, {
        subjectName: catalog.name, subjectType: catalog.kb.subjectType,
      })
      return selectKnowledgeAssets({ knowledgeBase, query: question, limit: 5 }).map(asset => allowed.get(asset.id)!)
    },
  }
}
