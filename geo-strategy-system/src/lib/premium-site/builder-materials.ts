import "server-only"
import { createHash, randomUUID } from "node:crypto"
import { paymentStorePool } from "@/lib/payment-store"
import { withPremiumBrandTransaction } from "@/lib/premium/store"
import { getManageSite, materialCatalog, PublicSiteError } from "@/lib/premium-public/sites"
import type { SourceOption, SourceVersion } from "@/lib/premium-public/types"
import { getWorkspaceClientSections } from "@/lib/workspace-store"
import type { GeoKnowledgeAsset } from "@/types/geo-methodology"
import { ensureSiteSchema } from "./schema"
import { resolveSiteFeatures, type SiteKind, type SiteScope } from "./types"

type Catalog = NonNullable<Awaited<ReturnType<typeof materialCatalog>>>
export type BuilderStrategyContext = {
  siteKind?: SiteKind
  official: string
  thirdParty: { name: string; prompt: string; positioning: string; content: string }[]
  cities: string[]
  constraints: string[]
  officialUrl: string
  version: number
}
export type BuilderMaterials = { site_revision: number; sources: SourceVersion[] }
const privateMaterial = /内部|保密|不对外|勿公开|private|confidential|internal/i
const publicKinds = new Set(["identity", "product", "service", "advantage", "credential", "case", "quote", "media", "report"])
const priority: Partial<Record<GeoKnowledgeAsset["kind"], number>> = {
  identity: 10, product: 9, credential: 8, case: 7, service: 6, advantage: 5,
}
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value)
  ? value as Record<string, unknown> : {}
const text = (value: unknown, max = 4000) => typeof value === "string" ? value.trim().slice(0, max) : ""

export function builderSourceOptions(catalog: Catalog, refs?: SourceVersion[]): SourceOption[] {
  const wanted = refs ? new Map(refs.map(ref => [ref.assetId, ref.version])) : null
  return catalog.kb.assets.filter(asset => {
    const option = catalog.options.get(asset.id)
    return option && (wanted ? wanted.get(asset.id) === option.version
      : publicKinds.has(asset.kind) && !privateMaterial.test([asset.title, ...asset.tags, asset.content].join(" ")))
  }).sort((a, b) => (priority[b.kind] ?? 0) - (priority[a.kind] ?? 0)).map(asset => ({
    ...catalog.options.get(asset.id)!, text: asset.content.slice(0, 1800), kind: asset.kind,
  }))
}

export async function readBuilderMaterials(siteId: string | null): Promise<BuilderMaterials | null> {
  if (!siteId) return null
  await ensureSiteSchema()
  return (await paymentStorePool().query<BuilderMaterials>(
    "SELECT site_revision,sources FROM geo_premium_site_builder_materials WHERE site_id=$1", [siteId],
  )).rows[0] ?? null
}

export async function readBuilderStrategy(scope: SiteScope, catalog: Catalog, options = builderSourceOptions(catalog)): Promise<BuilderStrategyContext> {
  const snapshot = await getWorkspaceClientSections(scope.ownerUserId, scope.clientId, ["keywordStrategy"])
  if (!snapshot) throw new PublicSiteError(404, "客户资料已移除。")
  const keyword = object(snapshot.sections.keywordStrategy?.keywordStrategy)
  const plan = object(keyword.strategyPlan), prompts = object(plan.website_prompts)
  const official = text(prompts.official, 18_000)
  const thirdPrompts = object(prompts.third_party)
  const rawSites = Array.isArray(plan.third_party_site_strategy) ? plan.third_party_site_strategy : []
  const siteKeys = [...new Set([...rawSites.map((_, index) => String(index)), ...Object.keys(thirdPrompts)])].slice(0, 5)
  const thirdParty = siteKeys.map(key => {
    const site = object(rawSites[Number(key)])
    return { name: text(site.suggested_name, 100) || `行业专题 ${Number(key) + 1}`,
      prompt: text(thirdPrompts[key], 6000), positioning: text(site.positioning, 500), content: text(site.content_pillars, 1000) }
  }).filter(site => site.prompt || site.positioning || site.content)
  const regions = [
    ...catalog.kb.regions,
    ...catalog.kb.entities.filter(entity => entity.type === "location").map(entity => entity.name),
    ...text(keyword.locationTerms, 500).split(/[、,，;；\n]/),
    text(object(plan.generation_settings).target_region, 80),
  ].map(item => item.trim()).filter(item => item && !/不限|全国|全球|中国大陆/.test(item)).slice(0, 8)
  // Match only locations actually present in this customer's factual material.
  const factualText = options.map(option => option.title + " " + option.text).join("\n")
  const cityMatches = factualText.match(/北京|天津|上海|重庆|杭州|宁波|温州|嘉兴|绍兴|湖州|金华|台州|南京|苏州|无锡|常州|合肥|芜湖|福州|厦门|广州|深圳|武汉|长沙|成都|西安|济南|青岛|郑州|昆明|南昌|沈阳|大连|萧县/g) ?? []
  const cities = [...new Set([...regions, ...cityMatches])].slice(0, 8)
  const constraints = catalog.kb.assets.filter(asset => asset.kind === "boundary"
    && !privateMaterial.test(asset.title + " " + asset.tags.join(" "))).slice(0, 10).map(asset => asset.content.slice(0, 1000))
  const candidateUrl = text(snapshot.sections.core?.website, 500)
  const officialUrl = candidateUrl && URL.canParse(candidateUrl) && /^https?:$/.test(new URL(candidateUrl).protocol)
    && !new URL(candidateUrl).username && !new URL(candidateUrl).password ? candidateUrl : ""
  if (scope.siteId) {
    await ensureSiteSchema()
    const site = (await paymentStorePool().query<{ site_kind: SiteKind; display_name: string; source_page_slug: string | null; layout: unknown }>(
      `SELECT p.site_kind,p.display_name,p.source_page_slug,d.layout FROM geo_premium_public_sites_v1 p
        LEFT JOIN geo_premium_site_builder_drafts d ON d.site_id=p.id
        WHERE p.id=$1 AND p.owner_user_id=$2 AND p.client_id=$3`, [scope.siteId, scope.ownerUserId, scope.clientId],
    )).rows[0]
    if (!site) throw new PublicSiteError(404, "官网不存在或不属于当前客户。")
    if (site.site_kind !== "primary") {
      const layout = object(site.layout)
      const pages = Array.isArray(layout.pages) ? layout.pages.map(object) : []
      const source = pages.find(page => page.slug === site.source_page_slug) ?? pages[0] ?? {}
      const context = { intro: text(layout.intro, 300), products: text(layout.products, 1600),
        page: { title: text(source.title, 100), description: text(source.description, 240), body: text(source.body, 2400) } }
      const related = site.site_kind === "third-party"
        ? thirdParty.filter(plan => plan.name === site.display_name || plan.name === source.title
          || site.display_name.includes(plan.name) || plan.name.includes(site.display_name)) : []
      const strategyNotes = site.site_kind === "third-party" ? JSON.stringify(related.length ? related : thirdParty).slice(0, 6000) : ""
      return {
        siteKind: site.site_kind,
        official: `${official}\n本次为独立${site.site_kind === "city" ? "城市服务" : "行业专题"}网站“${site.display_name}”重生成内容，原页面标识为${site.source_page_slug}。围绕该站主题组织整站，不扩展城市站或第三方站清单；保持真实品牌归属，勿虚构当地机构或中立第三方身份。\n当前站点主题上下文（仅决定选题，事实仍以sources为准）：${JSON.stringify(context)}${strategyNotes ? `\n已保存的相关第三方网站策略：${strategyNotes}` : ""}`,
        thirdParty: [], cities: [], constraints, officialUrl, version: snapshot.versions.keywordStrategy,
      }
    }
  }
  return { official, thirdParty, cities, constraints, officialUrl, version: snapshot.versions.keywordStrategy, siteKind: "primary" }
}

/** Preparing a site selects generation material, without granting public KB access. */
export async function prepareBuilderMaterials(scope: SiteScope) {
  const [view, catalog] = await Promise.all([getManageSite(scope), materialCatalog(scope), ensureSiteSchema()])
  if (!catalog) throw new PublicSiteError(404, "客户资料已移除。")
  const automatic = view.config.approvedSources.length === 0
  const options = builderSourceOptions(catalog, automatic ? undefined : view.config.approvedSources).slice(0, 24)
  if (!options.length) throw new PublicSiteError(409, "客户知识库暂无可用于官网的企业、服务或案例资料，请先补充资料。")
  const { officialUrl } = await readBuilderStrategy(scope, catalog, options)
  const contact = officialUrl.length <= 200 ? officialUrl : new URL(officialUrl).origin
  await withPremiumBrandTransaction(scope, async db => {
    const current = (await db.query<{ version: number }>(
      "SELECT version FROM geo_workspace_clients WHERE user_id=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE", [scope.ownerUserId, scope.clientId],
    )).rows[0]
    const knowledge = (await db.query<{ version: number }>(
      "SELECT version FROM geo_workspace_sections WHERE user_id=$1 AND client_id=$2 AND section='knowledgeBase' FOR SHARE", [scope.ownerUserId, scope.clientId],
    )).rows[0]
    if (!current || current.version !== catalog.versions.core || (knowledge?.version ?? 0) !== catalog.versions.knowledgeBase) {
      throw new PublicSiteError(409, "客户资料已更新，请重新生成。")
    }
    const site = (await db.query<{ id: string; revision: number; contact: string }>(
      `SELECT id,revision,contact FROM geo_premium_public_sites_v1 WHERE owner_user_id=$1 AND client_id=$2
        AND (($3::text IS NULL AND parent_site_id IS NULL) OR id=$3) FOR UPDATE`,
      [scope.ownerUserId, scope.clientId, scope.siteId ?? null],
    )).rows[0]
    if (scope.siteId && !site) throw new PublicSiteError(404, "官网不存在或不属于当前客户。")
    // A concurrent first prepare may already have created the same site's snapshot.
    if (site && !view.config.siteId) return
    if (site && site.revision !== view.config.revision) throw new PublicSiteError(409, "官网设置已更新，请刷新后重试。")
    const siteId = site?.id ?? randomUUID().replaceAll("-", "")
    let revision = site?.revision ?? 1
    if (!site) await db.query(`INSERT INTO geo_premium_public_sites_v1
      (id,owner_user_id,client_id,revision,enabled,display_name,contact,approvals) VALUES($1,$2,$3,1,false,$4,$5,'[]')`,
    [siteId, scope.ownerUserId, scope.clientId, catalog.name || "企业官网", contact])
    else if (!site.contact && contact) {
      revision += 1
      await db.query("UPDATE geo_premium_public_sites_v1 SET contact=$2,revision=$3 WHERE id=$1", [siteId, contact, revision])
    }
    if (automatic) await db.query(`INSERT INTO geo_premium_site_builder_materials(site_id,site_revision,sources)
      VALUES($1,$2,$3) ON CONFLICT(site_id) DO UPDATE SET site_revision=EXCLUDED.site_revision,
      sources=EXCLUDED.sources,updated_at=now() WHERE geo_premium_site_builder_materials.site_revision<>EXCLUDED.site_revision
      OR geo_premium_site_builder_materials.sources<>EXCLUDED.sources`,
    [siteId, revision, JSON.stringify(options.map(({ assetId, version }) => ({ assetId, version })))])
  })
}

/** Public chat may use published website copy, never the original automatic KB selection. */
export async function readPublishedWebsiteSources(siteId: string, allowed: ReadonlyMap<string, SourceVersion>): Promise<SourceOption[]> {
  await ensureSiteSchema()
  const published = (await paymentStorePool().query(`SELECT 1 FROM geo_premium_site_builder_publications b
    JOIN geo_premium_public_sites_v1 p ON p.id=b.site_id WHERE b.site_id=$1 AND p.enabled`, [siteId])).rowCount
  if (!published) return []
  const { readPublishedLayout } = await import("./builder")
  const { layout } = await readPublishedLayout(siteId, allowed)
  if (!resolveSiteFeatures(layout).chat) return []
  const features = resolveSiteFeatures(layout)
  const entries = [
    { slug: "intro", title: "企业介绍", text: layout.intro },
    { slug: "products", title: "产品与服务", text: layout.products },
    { slug: "cases", title: "项目案例", text: layout.cases },
    { slug: "about", title: "关于企业", text: layout.about },
    ...(layout.pages ?? []).filter(item => (item.kind !== "city" || features.cities)
      && (item.kind !== "third-party" || features.thirdParty)).map(item => ({ slug: "page_" + item.slug, title: item.title, text: item.body })),
  ]
  return entries.filter(item => item.text).map(item => ({ assetId: `website_${siteId}_${item.slug}`,
    title: item.title, text: item.text.slice(0, 6000),
    version: createHash("sha256").update(JSON.stringify([siteId, item.slug, item.text])).digest("hex") }))
}
