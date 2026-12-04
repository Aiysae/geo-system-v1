import "server-only"
import {
  createArticleMediaAsset, getOwnedArticleMediaAsset, getOwnedArticleMediaAssets,
  readArticleMediaAssetBuffer, type StoredArticleMediaAsset,
} from "@/lib/article-media/assets"
import { paymentStorePool } from "@/lib/payment-store"
import { withPremiumBrandTransaction } from "@/lib/premium/store"
import { getManageSite, loadOpenSite, materialCatalog, PublicSiteError } from "@/lib/premium-public/sites"
import type { SourceVersion } from "@/lib/premium-public/types"
import { prepareBuilderMaterials } from "./builder-materials"
import { siteImageIdPattern, siteImageIds, visibleSiteImageIds } from "./image-references"
import { ensureSiteSchema } from "./schema"
import { activeSiteId, sourcesStillApproved } from "./store"
import type { SiteImage, SiteLayout, SiteScope } from "./types"

const unavailable = () => new PublicSiteError(404, "图片不存在或尚未公开。")

async function associatedIds(scope: SiteScope, ids: string[]): Promise<Set<string>> {
  await ensureSiteSchema()
  const { rows } = await paymentStorePool().query<{ asset_id: string }>(
    `SELECT i.asset_id FROM geo_premium_site_images i JOIN geo_premium_public_sites_v1 s ON s.id=i.site_id
      WHERE s.owner_user_id=$1 AND s.client_id=$2
        AND (($3::text IS NULL AND s.parent_site_id IS NULL) OR s.id=$3) AND i.asset_id=ANY($4::text[])`,
    [scope.ownerUserId, scope.clientId, scope.siteId ?? null, ids],
  )
  return new Set(rows.map(row => row.asset_id))
}

/** Shared media deduplicates per owner, so website ownership uses this explicit site association. */
export async function assertSiteImages(scope: SiteScope, layout: SiteLayout): Promise<void> {
  const ids = siteImageIds(layout)
  if (!ids.length) return
  const [associated, assets] = await Promise.all([
    associatedIds(scope, ids), getOwnedArticleMediaAssets(ids, scope.ownerUserId),
  ])
  if (ids.some(id => !associated.has(id)) || assets.length !== ids.length) {
    throw new PublicSiteError(400, "请使用当前客户官网中上传的图片。")
  }
}

export type SiteImageAssetSource = { asset: StoredArticleMediaAsset; sourceRefs: SourceVersion[] }

/** The caller has verified the current-client upload or source file; owner-level hash dedupe may retain an older clientId. */
export async function associateSiteImageAssets(scope: SiteScope, entries: SiteImageAssetSource[]): Promise<void> {
  if (!entries.length) return
  if (entries.some(({ asset }) => asset.ownerUserId !== scope.ownerUserId)) throw unavailable()
  await ensureSiteSchema()
  await withPremiumBrandTransaction(scope, async db => {
    const siteId = await activeSiteId(db, scope, false)
    for (const { asset, sourceRefs } of entries) {
      await db.query(`INSERT INTO geo_premium_site_images(site_id,asset_id,size_bytes,source_refs) VALUES($1,$2,$3,$4)
        ON CONFLICT(site_id,asset_id) DO UPDATE SET source_refs=CASE
          WHEN geo_premium_site_images.source_refs='[]'::jsonb OR EXCLUDED.source_refs='[]'::jsonb THEN '[]'::jsonb
          ELSE EXCLUDED.source_refs END`, [siteId, asset.id, asset.sizeBytes, JSON.stringify(sourceRefs)])
    }
  })
}

/** Existing website registrations preserve client ownership even when the media store deduplicated another client's identical upload. */
export async function listClientSiteImageAssets(scope: SiteScope): Promise<SiteImageAssetSource[]> {
  await ensureSiteSchema()
  const { rows } = await paymentStorePool().query<{ asset_id: string; source_refs: SourceVersion[] }>(
    `SELECT i.asset_id,i.source_refs FROM geo_premium_site_images i JOIN geo_premium_public_sites_v1 s ON s.id=i.site_id
      WHERE s.owner_user_id=$1 AND s.client_id=$2 ORDER BY i.created_at DESC`, [scope.ownerUserId, scope.clientId],
  )
  const assets = new Map((await getOwnedArticleMediaAssets(rows.map(row => row.asset_id), scope.ownerUserId)).map(asset => [asset.id, asset]))
  return rows.flatMap(row => assets.has(row.asset_id) && Array.isArray(row.source_refs)
    ? [{ asset: assets.get(row.asset_id)!, sourceRefs: row.source_refs }] : [])
}

/** The raw article library has no cross-client fallback: only canonical rows for this owner and client qualify. */
export async function listClientArticleImageAssets(scope: SiteScope): Promise<StoredArticleMediaAsset[]> {
  if (process.env.ARTICLE_MEDIA_STORE === "kv") return []
  const { rows: [table] } = await paymentStorePool().query<{ present: boolean }>("SELECT to_regclass('geo_article_media_assets_v1') IS NOT NULL AS present")
  if (!table.present) return []
  const { rows } = await paymentStorePool().query<{ id: string }>(
    "SELECT id FROM geo_article_media_assets_v1 WHERE owner_user_id=$1 AND client_id=$2 ORDER BY created_at DESC LIMIT 150",
    [scope.ownerUserId, scope.clientId],
  )
  return getOwnedArticleMediaAssets(rows.map(row => row.id), scope.ownerUserId)
}

export async function uploadSiteImage(scope: SiteScope, originalName: string, buffer: Buffer): Promise<SiteImage> {
  if (!(await getManageSite(scope)).config.siteId) await prepareBuilderMaterials(scope)
  await ensureSiteSchema()
  let asset: StoredArticleMediaAsset
  try {
    asset = await createArticleMediaAsset({ ownerUserId: scope.ownerUserId, clientId: scope.clientId, originalName, buffer })
  } catch (error) {
    if (error instanceof Error && /Input (buffer|image|file)|Vips|(?:png|jpeg|webp)load|仅支持|无法读取|图片压缩后/.test(error.message)) {
      throw new PublicSiteError(415, "图片内容无效，请使用小于 12MB 的 JPG、PNG 或 WebP 图片。")
    }
    throw error
  }
  await associateSiteImageAssets(scope, [{ asset, sourceRefs: [] }])
  return { assetId: asset.id, alt: originalName.replace(/\.[^.]+$/, "").trim().slice(0, 160) || "企业图片" }
}

export async function readSiteImage(scope: SiteScope, assetId: string): Promise<StoredArticleMediaAsset> {
  if (!siteImageIdPattern.test(assetId) || !(await associatedIds(scope, [assetId])).has(assetId)) throw unavailable()
  const asset = await getOwnedArticleMediaAsset(assetId, scope.ownerUserId)
  if (!asset) throw unavailable()
  return asset
}

export async function readPublicSiteImage(siteId: string, assetId: string): Promise<StoredArticleMediaAsset> {
  if (!siteImageIdPattern.test(assetId)) throw unavailable()
  const current = await loadOpenSite(siteId)
  if (!current) throw unavailable()
  const { readPublishedLayout } = await import("./builder")
  const { layout } = await readPublishedLayout(siteId, current.allowed)
  if (!visibleSiteImageIds(layout).includes(assetId)) throw unavailable()
  const { rows: [association] } = await paymentStorePool().query<{ source_refs: SourceVersion[] }>(
    "SELECT source_refs FROM geo_premium_site_images WHERE site_id=$1 AND asset_id=$2", [siteId, assetId],
  )
  if (!association || !Array.isArray(association.source_refs)) throw unavailable()
  if (association.source_refs.length) {
    // Match readPublishedLayout's published automatic-source boundary without exposing raw KB text to public chat.
    const allowed = new Map<string, SourceVersion>(current.allowed)
    const { rows: [materials] } = await paymentStorePool().query<{ published_revision: number | null; published_sources: SourceVersion[] }>(
      "SELECT published_revision,published_sources FROM geo_premium_site_builder_materials WHERE site_id=$1", [siteId],
    )
    if (materials?.published_revision === current.site.revision && materials.published_sources.length) {
      const catalog = await materialCatalog(current.site.scope)
      for (const ref of materials.published_sources) {
        if (catalog?.options.get(ref.assetId)?.version === ref.version) allowed.set(ref.assetId, ref)
      }
    }
    if (!sourcesStillApproved(association.source_refs, allowed)) throw unavailable()
  }
  return readSiteImage({ ...current.site.scope, siteId }, assetId)
}

export async function siteImageResponse(asset: StoredArticleMediaAsset): Promise<Response> {
  let buffer: Buffer
  try { buffer = await readArticleMediaAssetBuffer(asset) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw unavailable()
    throw error
  }
  return new Response(new Uint8Array(buffer), { headers: {
    "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
    "Content-Type": asset.mimeType, "Content-Length": String(buffer.length),
    "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(asset.fileName).replace(/'/g, "%27")}`,
  } })
}
