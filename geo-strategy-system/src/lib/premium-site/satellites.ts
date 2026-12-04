import "server-only"
import { randomUUID } from "node:crypto"
import { paymentStorePool } from "@/lib/payment-store"
import { withPremiumBrandTransaction } from "@/lib/premium/store"
import { getManageSite, loadOpenSite, materialCatalog, PublicSiteError } from "@/lib/premium-public/sites"
import type { SourceVersion } from "@/lib/premium-public/types"
import { builderFields } from "./builder-types"
import { validateBuilderLayout, type BuilderFieldSources } from "./builder-generation"
import { siteImageIds } from "./image-references"
import { ensureSiteSchema } from "./schema"
import { activeSiteId, sourcesStillApproved } from "./store"
import { resolveSiteFeatures, type SiteLayout, type SitePage, type SiteScope, type SiteSummary } from "./types"

type DraftSource = { version: number; layout: SiteLayout; sources: SourceVersion[]; field_sources: BuilderFieldSources }
type SatelliteView = { sites: SiteSummary[]; sourceVersion: number }

/** A copied draft keeps its factual references and never fabricates a new company. */
export function satelliteDraft(parent: DraftSource, page: SitePage) {
  if (page.kind !== "city" && page.kind !== "third-party") throw new PublicSiteError(400, "请选择城市或第三方网站页面。")
  const refs = parent.field_sources.pages?.[page.slug] ?? parent.sources
  if (!refs.length) throw new PublicSiteError(409, "独立站页面缺少资料依据，请先生成并保存主站草稿。")
  const features = { ...resolveSiteFeatures(parent.layout), cities: false, thirdParty: false }
  const images = {
    ...(parent.layout.images?.logo ? { logo: parent.layout.images.logo } : {}),
    ...(page.image ? { hero: page.image } : {}),
    ...(parent.layout.images?.about ? { about: parent.layout.images.about } : {}),
  }
  const layout = validateBuilderLayout({
    ...parent.layout, features, chat: features.chat,
    intro: page.description || page.title,
    products: page.body.slice(0, 3000), cases: "", images,
    nav: parent.layout.nav.map(item => ({ ...item,
      visible: item.key === "cases" ? false : item.key === "products" ? true : item.visible })),
    // The full article remains available even when its body exceeds a homepage section.
    pages: [{ ...page, kind: page.kind === "city" ? "service" : "faq" }],
  })
  const fieldSources: BuilderFieldSources = { intro: refs, products: refs, cases: [],
    about: parent.field_sources.about ?? [], pages: { [page.slug]: refs } }
  const sources = [...new Map([...builderFields.flatMap(key => fieldSources[key]), ...refs]
    .map(ref => [ref.assetId + ":" + ref.version, ref])).values()]
  return { layout, fieldSources, sources }
}

export async function listSiteSatellites(scope: SiteScope): Promise<SatelliteView> {
  await Promise.all([getManageSite(scope), ensureSiteSchema()])
  const sites = (await paymentStorePool().query<SiteSummary>(
    `SELECT id AS "siteId",site_kind AS kind,display_name AS "displayName",enabled,
      parent_site_id AS "parentSiteId",source_page_slug AS "sourcePageSlug"
      FROM geo_premium_public_sites_v1 WHERE owner_user_id=$1 AND client_id=$2
      ORDER BY (parent_site_id IS NULL) DESC,site_kind,source_page_slug,id`, [scope.ownerUserId, scope.clientId],
  )).rows
  const primary = sites.find(site => site.kind === "primary")
  const draft = primary ? (await paymentStorePool().query<{ version: number }>(
    "SELECT version FROM geo_premium_site_builder_drafts WHERE site_id=$1", [primary.siteId],
  )).rows[0] : undefined
  return { sites, sourceVersion: draft?.version ?? 0 }
}

export async function listPublishedSatelliteLinks(siteId: string) {
  const parent = await loadOpenSite(siteId)
  if (!parent) return []
  const { readPublishedLayout } = await import("./builder")
  const { layout } = await readPublishedLayout(siteId, parent.allowed)
  const features = resolveSiteFeatures(layout)
  const slugs = (layout.pages ?? []).filter(page => page.kind === "city" ? features.cities : page.kind === "third-party" && features.thirdParty)
    .map(page => page.slug)
  if (!slugs.length) return []
  const children = (await paymentStorePool().query<{ sourcePageSlug: string; siteId: string; title: string; kind: "city" | "third-party" }>(
    `SELECT p.source_page_slug AS "sourcePageSlug",p.id AS "siteId",p.display_name AS title,p.site_kind AS kind
      FROM geo_premium_public_sites_v1 p JOIN geo_premium_site_layouts l ON l.site_id=p.id
      JOIN geo_premium_site_builder_publications b ON b.site_id=p.id
      WHERE p.parent_site_id=$1 AND p.owner_user_id=$2 AND p.client_id=$3 AND p.enabled
      AND p.source_page_slug=ANY($4::text[]) ORDER BY p.source_page_slug`,
    [siteId, parent.site.scope.ownerUserId, parent.site.scope.clientId, slugs],
  )).rows
  const visible = await Promise.all(children.map(async child => {
    const open = await loadOpenSite(child.siteId)
    if (!open || !(await readPublishedLayout(child.siteId, open.allowed)).layout.intro) return null
    return child
  }))
  return visible.filter((child): child is NonNullable<typeof child> => child !== null)
}

export async function syncSiteSatellites(scope: SiteScope, input: Record<string, unknown>) {
  if (input.action !== "sync" || Object.keys(input).some(key => !["action", "version"].includes(key))
    || !Number.isSafeInteger(input.version) || Number(input.version) < 1) {
    throw new PublicSiteError(400, "请从已保存的官网草稿创建独立站。")
  }
  const [catalog] = await Promise.all([materialCatalog(scope), getManageSite(scope), ensureSiteSchema()])
  if (!catalog) throw new PublicSiteError(404, "客户资料已移除。")
  const createdSiteIds: string[] = [], existingSiteIds: string[] = []
  await withPremiumBrandTransaction(scope, async db => {
    const parentId = await activeSiteId(db, scope, false)
    const parent = (await db.query<{ site_kind: string; revision: number; contact: string; approvals: SourceVersion[] }>(
      "SELECT site_kind,revision,contact,approvals FROM geo_premium_public_sites_v1 WHERE id=$1 FOR UPDATE", [parentId],
    )).rows[0]
    if (parent.site_kind !== "primary") throw new PublicSiteError(409, "请切回品牌主站创建城市站和第三方站。")
    const draft = (await db.query<DraftSource>(
      "SELECT version,layout,sources,field_sources FROM geo_premium_site_builder_drafts WHERE site_id=$1 FOR SHARE", [parentId],
    )).rows[0]
    if (!draft || draft.version !== input.version) throw new PublicSiteError(409, "主站草稿已变化，请刷新后再创建独立站。")
    const current = (await db.query<{ version: number }>(
      "SELECT version FROM geo_workspace_clients WHERE user_id=$1 AND id=$2 AND deleted_at IS NULL", [scope.ownerUserId, scope.clientId],
    )).rows[0]
    const knowledge = (await db.query<{ version: number }>(
      "SELECT version FROM geo_workspace_sections WHERE user_id=$1 AND client_id=$2 AND section='knowledgeBase' FOR SHARE", [scope.ownerUserId, scope.clientId],
    )).rows[0]
    if (!current || current.version !== catalog.versions.core || (knowledge?.version ?? 0) !== catalog.versions.knowledgeBase) {
      throw new PublicSiteError(409, "客户资料已变化，请刷新后再创建独立站。")
    }
    const materials = (await db.query<{ site_revision: number; sources: SourceVersion[] }>(
      "SELECT site_revision,sources FROM geo_premium_site_builder_materials WHERE site_id=$1 FOR SHARE", [parentId],
    )).rows[0]
    const automatic = materials?.site_revision === parent.revision ? materials.sources : []
    const allowed = new Map([...parent.approvals, ...automatic].filter(ref => catalog.options.get(ref.assetId)?.version === ref.version)
      .map(ref => [ref.assetId, ref]))
    const layout = validateBuilderLayout(draft.layout), features = resolveSiteFeatures(layout)
    const pages = (layout.pages ?? []).filter(page => page.kind === "city" ? features.cities : page.kind === "third-party" && features.thirdParty)
    for (const page of pages) {
      const existing = (await db.query<{ id: string }>(
        "SELECT id FROM geo_premium_public_sites_v1 WHERE parent_site_id=$1 AND source_page_slug=$2", [parentId, page.slug],
      )).rows[0]
      if (existing) { existingSiteIds.push(existing.id); continue }
      const child = satelliteDraft({ ...draft, layout }, page)
      if (!sourcesStillApproved(child.sources, allowed)) throw new PublicSiteError(409, "页面引用的资料已更新或撤回，请重新生成后再创建独立站。")
      const imageIds = siteImageIds(child.layout)
      const images = (await db.query<{ source_refs: SourceVersion[] }>(
        "SELECT source_refs FROM geo_premium_site_images WHERE site_id=$1 AND asset_id=ANY($2::text[]) FOR SHARE", [parentId, imageIds],
      )).rows
      if (images.length !== imageIds.length) throw new PublicSiteError(409, "页面图片已变化，请重新保存主站草稿。")
      const imageRefs = images.flatMap(image => image.source_refs)
      if (!sourcesStillApproved(imageRefs, allowed)) throw new PublicSiteError(409, "页面图片引用的资料已更新或撤回，请重新确认。")
      const siteId = randomUUID().replaceAll("-", "")
      const selected = new Map([...child.sources, ...imageRefs].map(ref => [ref.assetId, ref.version]))
      const approvals = parent.approvals.filter(ref => selected.get(ref.assetId) === ref.version)
      const materialRefs = automatic.filter(ref => selected.get(ref.assetId) === ref.version)
      await db.query(`INSERT INTO geo_premium_public_sites_v1
        (id,owner_user_id,client_id,revision,enabled,display_name,contact,approvals,parent_site_id,site_kind,source_page_slug)
        VALUES($1,$2,$3,1,false,$4,$5,$6,$7,$8,$9)`,
      [siteId, scope.ownerUserId, scope.clientId, page.title.slice(0, 80), parent.contact,
        JSON.stringify(approvals), parentId, page.kind, page.slug])
      await db.query(`INSERT INTO geo_premium_site_builder_drafts(site_id,version,layout,sources,field_sources)
        VALUES($1,1,$2,$3,$4)`, [siteId, JSON.stringify(child.layout), JSON.stringify(child.sources), JSON.stringify(child.fieldSources)])
      if (materialRefs.length) await db.query(`INSERT INTO geo_premium_site_builder_materials(site_id,site_revision,sources)
        VALUES($1,1,$2)`, [siteId, JSON.stringify(materialRefs)])
      const copied = await db.query(`INSERT INTO geo_premium_site_images(site_id,asset_id,size_bytes,source_refs)
        SELECT $1,asset_id,size_bytes,source_refs FROM geo_premium_site_images WHERE site_id=$2 AND asset_id=ANY($3::text[])`,
      [siteId, parentId, imageIds])
      if (copied.rowCount !== imageIds.length) throw new PublicSiteError(409, "页面图片已变化，请重新保存主站草稿。")
      createdSiteIds.push(siteId)
    }
  })
  return { ...await listSiteSatellites(scope), createdSiteIds, existingSiteIds }
}
