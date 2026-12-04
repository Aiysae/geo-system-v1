// Run only through the loopback-only oneclick runner's `auto-images` action.
import assert from "node:assert/strict"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { rm } from "node:fs/promises"
import path from "node:path"
import sharp from "sharp"
import type { BuilderView } from "../../src/lib/premium-site/builder-types"
import type { AutomaticSiteImagesResult } from "../../src/lib/premium-site/auto-images"
import type { StoredArticleMediaAsset } from "../../src/lib/article-media/assets"
import type { SiteLayout, SiteScope } from "../../src/lib/premium-site/types"

const root = path.resolve(process.cwd(), ".."), privateDir = path.join(root, "private")
assert.equal(process.cwd(), path.join(root, "app"))
assert.equal(process.env.LIVE_SITE_PRIVATE_DIR, privateDir)
assert.equal(new URL(process.env.DATABASE_URL!).hostname, "127.0.0.1")
assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/geo_site_oneclick_live")
assert.equal(new URL(process.env.REDIS_URL!).hostname, "127.0.0.1")
assert.ok(!process.env.DASHSCOPE_API_KEY && !existsSync(".env.local"))
const browser = JSON.parse(readFileSync(path.join(privateDir, "browser.json"), "utf8"))
const baseline = JSON.parse(readFileSync(path.join(privateDir, "baseline.json"), "utf8"))
const origin = process.env.PUBLIC_APP_URL!
assert.equal(new URL(origin).hostname, "127.0.0.1")
assert.equal(browser.origin, origin)
const ownerUserId = String(baseline.ownerUserId)
const runId = randomUUID().slice(0, 8), mainId = `auto-image-fixture-${runId}`, foreignId = `auto-image-other-${runId}`
const clientIds = [mainId, foreignId], scope = { ownerUserId, clientId: mainId }
const { paymentStorePool } = await import("../../src/lib/payment-store")
const { createWorkspaceClient, mutateWorkspaceClientLatest } = await import("../../src/lib/workspace-store")
const { activatePremiumSubscription, getPremiumSubscription } = await import("../../src/lib/premium/store")
const { createKnowledgeImportRecord } = await import("../../src/lib/knowledge-import/store")
const { createArticleMediaAsset } = await import("../../src/lib/article-media/assets")
const { getManageSite, saveManageSite, loadOpenSite } = await import("../../src/lib/premium-public/sites")
const { prepareBuilderMaterials } = await import("../../src/lib/premium-site/builder-materials")
const { getBuilderView } = await import("../../src/lib/premium-site/builder")
const { uploadSiteImage } = await import("../../src/lib/premium-site/images")
const { defaultLayout, defaultSiteFeatures } = await import("../../src/lib/premium-site/types")
const db = paymentStorePool()
const passed: string[] = [], checks: Record<string, unknown> = { mode: "isolated-local-fixtures", paidModelCalls: 0 }
const pass = (label: string) => { passed.push(label); console.log("PASS", label) }
const base = (clientId = mainId) => `/api/account/premium/${clientId}/site`
const query = (siteId?: string) => siteId ? `?siteId=${siteId}` : ""
async function request(route: string, body?: unknown, status = 200, guest = false) {
  const response = await fetch(origin + route, { method: body === undefined ? "GET" : "POST", signal: AbortSignal.timeout(20_000),
    headers: { Origin: origin, ...(guest ? {} : { Cookie: browser.cookies.owner }), "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body) })
  assert.equal(response.status, status, `${route}: ${response.status} ${status === 200 && response.status !== 200 ? (await response.text()).slice(0, 300) : ""}`)
  return response
}
async function json<T>(route: string, body?: unknown): Promise<T> { return (await request(route, body)).json() }
const read = (siteId?: string) => json<BuilderView>(base() + "/builder" + query(siteId))
const match = (version: number, siteId?: string) => json<AutomaticSiteImagesResult>(base() + "/auto-images" + query(siteId), { version })
async function publish(view: BuilderView, siteId?: string) {
  return json<BuilderView>(base() + "/builder" + query(siteId), { action: "builderPublish", version: view.draft!.version, liveRevision: view.liveRevision })
}
const publicImage = (siteId: string, assetId: string) => `/api/premium-public/sites/${siteId}/images/${assetId}`
async function pixels(width = 900, height = 600) {
  // Synthetic pixels exist only in disposable fixtures, never in the real customer's material library.
  const color = randomBytes(3)
  return sharp({ create: { width, height, channels: 3, background: { r: color[0], g: color[1], b: color[2] } } }).png().toBuffer()
}
async function seedDraft(target: SiteScope, layout: SiteLayout) {
  await prepareBuilderMaterials(target)
  const prepared = await getManageSite(target)
  await saveManageSite(target, { revision: prepared.config.revision, enabled: false, displayName: "仅供本机自动配图验收", contact: "fixture@local.invalid", approvedSources: [] })
  await prepareBuilderMaterials(target)
  const view = await getBuilderView(target)
  const refs = view.sources.map(({ assetId, version }) => ({ assetId, version }))
  const fact = refs.filter(ref => ref.assetId === "text")
  const fields = { intro: fact, products: fact, cases: [], about: fact,
    pages: Object.fromEntries((layout.pages ?? []).map(page => [page.slug, refs])) }
  await db.query(`INSERT INTO geo_premium_site_builder_drafts(site_id,version,layout,sources,field_sources)
    VALUES($1,1,$2,$3,$4)`, [view.config.siteId, JSON.stringify(layout), JSON.stringify(refs), JSON.stringify(fields)])
  return String(view.config.siteId)
}
async function usageCount() {
  const installed = (await db.query("SELECT to_regclass('geo_ai_usage_v1') IS NOT NULL AS installed")).rows[0].installed
  return installed ? (await db.query("SELECT count(*)::int AS total FROM geo_ai_usage_v1 WHERE user_id=$1", [ownerUserId])).rows[0].total : 0
}
async function cleanup() {
  // Every mutation is limited to the two random, explicitly created fixture customer IDs.
  assert.ok(clientIds.every(id => /^auto-image-(?:fixture|other)-[a-f0-9]{8}$/.test(id)))
  const sites = (await db.query("SELECT id FROM geo_premium_public_sites_v1 WHERE owner_user_id=$1 AND client_id=ANY($2::text[])", [ownerUserId, clientIds])).rows.map(row => row.id)
  await db.query("UPDATE geo_premium_public_sites_v1 SET enabled=false WHERE id=ANY($1::text[])", [sites])
  const assets = (await db.query<{ data: StoredArticleMediaAsset }>("SELECT data FROM geo_article_media_assets_v1 WHERE owner_user_id=$1 AND client_id=ANY($2::text[])", [ownerUserId, clientIds])).rows
  const imports = (await db.query<{ data: { storagePaths: Record<string, string> } }>("SELECT data FROM geo_knowledge_imports_v1 WHERE workspace_owner_user_id=$1 AND client_id=ANY($2::text[])", [ownerUserId, clientIds])).rows
  for (const file of [...assets.map(row => row.data.storagePath), ...imports.flatMap(row => Object.values(row.data.storagePaths))]) {
    assert.ok(path.resolve(file).startsWith(privateDir + path.sep))
    await rm(file, { force: true })
  }
  for (const table of ["geo_premium_site_images", "geo_premium_site_builder_publications", "geo_premium_site_layouts", "geo_premium_site_builder_drafts", "geo_premium_site_builder_materials"]) {
    await db.query(`DELETE FROM ${table} WHERE site_id=ANY($1::text[])`, [sites])
  }
  await db.query("DELETE FROM geo_premium_public_sites_v1 WHERE id=ANY($1::text[]) AND parent_site_id IS NOT NULL", [sites])
  await db.query("DELETE FROM geo_premium_public_sites_v1 WHERE id=ANY($1::text[])", [sites])
  await db.query("DELETE FROM geo_article_media_assets_v1 WHERE owner_user_id=$1 AND client_id=ANY($2::text[])", [ownerUserId, clientIds])
  await db.query("DELETE FROM geo_knowledge_imports_v1 WHERE workspace_owner_user_id=$1 AND client_id=ANY($2::text[])", [ownerUserId, clientIds])
  const operations = await db.query("SELECT 1 FROM geo_premium_operations WHERE owner_user_id=$1 AND client_id=ANY($2::text[])", [ownerUserId, clientIds])
  assert.equal(operations.rowCount, 0, "The image test must create no billable operations")
  await db.query("DELETE FROM geo_premium_balances WHERE subscription_id IN (SELECT id FROM geo_premium_subscriptions WHERE owner_user_id=$1 AND client_id=ANY($2::text[]))", [ownerUserId, clientIds])
  await db.query("DELETE FROM geo_premium_subscriptions WHERE owner_user_id=$1 AND client_id=ANY($2::text[])", [ownerUserId, clientIds])
  await db.query("DELETE FROM geo_workspace_sections WHERE user_id=$1 AND client_id=ANY($2::text[])", [ownerUserId, clientIds])
  await db.query("DELETE FROM geo_workspace_clients WHERE user_id=$1 AND id=ANY($2::text[])", [ownerUserId, clientIds])
  checks.fixturesRemoved = true
}

let success = false
try {
  const initialUsage = await usageCount()
  const logoBuffer = await pixels(300, 300), productBuffer = await pixels()
  const files = [{ name: "验收企业Logo.png", buffer: logoBuffer }, { name: "验收液压设备产品.png", buffer: productBuffer }]
  const record = await createKnowledgeImportRecord({ ownerUserId, workspaceOwnerUserId: ownerUserId, clientId: mainId,
    requestId: `auto-images-${runId}`, files: files.map((file, index) => ({ buffer: file.buffer,
      metadata: { id: `file-${index}`, name: file.name, mimeType: "image/png", extension: "png", sizeBytes: file.buffer.length,
        sha256: createHash("sha256").update(file.buffer).digest("hex"), extractedChars: 0 } })) })
  const knowledgeAssets = [
    { id: "text", title: "验收企业服务", content: "本机验收企业提供液压设备产品与杭州服务。", kind: "service", status: "verified", evidenceLevel: "primary" },
    ...files.map((file, index) => ({ id: index ? "kb-product" : "kb-logo", title: index ? "液压设备产品" : "企业Logo", content: index ? "液压设备产品图片" : "企业Logo标识",
      kind: index ? "product" : "identity", status: "verified", evidenceLevel: "primary", sourceFileName: file.name, importJobId: record.id })),
  ]
  for (const clientId of clientIds) {
    await createWorkspaceClient(ownerUserId, { id: clientId, name: "本机自动配图临时验收", ourBrand: "验收企业", knowledgeBase: { assets: clientId === mainId ? knowledgeAssets : knowledgeAssets.slice(0, 1) } })
    await activatePremiumSubscription({ scope: { ownerUserId, clientId }, activationKind: "internal", termsVersion: "internal", paidCents: 0,
      requestId: `auto-images-${clientId}`, activationNote: "本机自动配图临时验收，结束即清理", verifiedByUserId: String(baseline.operatorUserId) })
  }
  const layout: SiteLayout = { ...defaultLayout, intro: "验收企业的液压设备生产车间。", products: "液压设备产品", cases: "", about: "验收企业介绍",
    features: { ...defaultSiteFeatures, cities: true, chat: false, news: false, newsAdmin: false }, chat: false,
    nav: defaultLayout.nav.map(item => ({ ...item, visible: item.key !== "news" })),
    pages: [{ slug: "hydraulic", title: "液压设备产品", description: "液压设备说明", body: "液压设备产品内容。", kind: "service" },
      { slug: "hangzhou", title: "杭州液压设备服务", description: "液压设备说明", body: "杭州液压设备服务内容。", kind: "city" }] }
  const mainSite = await seedDraft(scope, layout)
  const foreignSite = await seedDraft({ ownerUserId, clientId: foreignId }, { ...layout, pages: [] })
  const factory = await createArticleMediaAsset({ ...scope, originalName: "验收工厂生产车间.png", buffer: await pixels() })
  const foreignCase = await createArticleMediaAsset({ ownerUserId, clientId: foreignId, originalName: "另一客户杭州项目施工现场.png", buffer: await pixels() })
  const manualBuffer = await pixels()
  const dedupOrigin = await createArticleMediaAsset({ ownerUserId, clientId: foreignId, originalName: "手动确认封面.png", buffer: manualBuffer })
  const manual = await uploadSiteImage(scope, "手动确认封面.png", manualBuffer)
  assert.equal(manual.assetId, dedupOrigin.id, "Owner-level bytes dedupe remains reusable through the exact current-client association")
  const initial = await json<BuilderView>(base() + "/builder", { action: "builderEdit", version: 1, layout: { ...layout, images: { about: manual } } })
  const balances = initial.credits
  const matched = await match(initial.draft!.version)
  const targets = new Map(matched.selected.map(item => [item.target, item.image.assetId]))
  assert.equal(matched.view.draft!.version, initial.draft!.version + 1)
  assert.equal(matched.credits, 0)
  assert.equal(targets.get("hero"), factory.id)
  assert.ok(targets.has("logo") && targets.has("products") && targets.has("page:hydraulic"))
  assert.equal(targets.get("products"), targets.get("page:hydraulic"), "One original is stored only once across placements")
  assert.deepEqual(matched.view.draft!.layout.images!.about, manual)
  assert.ok(matched.unchanged.some(item => item.target === "about"))
  assert.ok(matched.missing.some(item => item.target === "cases"))
  assert.ok(!matched.selected.some(item => item.image.assetId === foreignCase.id))
  assert.deepEqual(matched.view.credits, balances)
  assert.equal((await read()).config.siteId, mainSite)
  for (const assetId of new Set(targets.values())) {
    await request(base() + "/images/" + assetId)
    await request(publicImage(mainSite, assetId), undefined, 404, true)
  }
  await request(base() + "/images/" + foreignCase.id, undefined, 404)
  await request(base(foreignId) + "/builder" + query(mainSite), undefined, 404)
  await request(base() + "/auto-images", { version: initial.draft!.version }, 409)
  const unchanged = await match(matched.view.draft!.version)
  assert.equal(unchanged.selected.length, 0)
  assert.equal(unchanged.view.draft!.version, matched.view.draft!.version)
  pass("真实 API 完成原图匹配、去重、草稿保存与版本递增；手动图片和 0 积分保持；跨客户图片和旧版本被隔离")
  const published = await publish(unchanged.view)
  for (const assetId of new Set([...targets.values(), manual.assetId])) await request(publicImage(mainSite, assetId), undefined, 200, true)
  const open = await loadOpenSite(mainSite)
  assert.ok(open && !open.allowed.has("kb-logo") && !open.allowed.has("kb-product"), "Public image access must not expose the original KB to chat")
  pass("带图发布正常完成，发布前匿名 404、发布后 200；自动 KB 图片公开未扩大访客问答资料")
  const satellites = await json<{ createdSiteIds: string[] }>(base() + "/satellites", { action: "sync", version: published.draft!.version })
  assert.equal(satellites.createdSiteIds.length, 1)
  const child = satellites.createdSiteIds[0], childBefore = await read(child)
  const childOnly = await uploadSiteImage({ ...scope, siteId: child }, "子站手动首页.png", await pixels())
  const childSaved = await json<BuilderView>(base() + "/builder" + query(child), { action: "builderEdit", version: childBefore.draft!.version,
    layout: { ...childBefore.draft!.layout, images: { ...childBefore.draft!.layout.images, hero: childOnly } } })
  const childMatched = await match(childSaved.draft!.version, child)
  assert.ok(childMatched.selected.length > 0)
  assert.equal(childMatched.view.draft!.version, childSaved.draft!.version + 1)
  assert.deepEqual(childMatched.view.draft!.layout.images!.hero, childOnly)
  assert.equal((await read()).draft!.version, published.draft!.version)
  await request(base() + "/images/" + childOnly.assetId, undefined, 404)
  await request(base() + "/images/" + childOnly.assetId + query(child))
  await request(base(foreignId) + "/images/" + childOnly.assetId + query(child), undefined, 404)
  await publish(childMatched.view, child)
  const logo = targets.get("logo")!
  await request(publicImage(child, logo), undefined, 200, true)
  await request(publicImage(child, childOnly.assetId), undefined, 200, true)
  const logoRefs = (await db.query("SELECT source_refs FROM geo_premium_site_images WHERE site_id=$1 AND asset_id=$2", [child, logo])).rows[0].source_refs
  assert.ok(logoRefs.some((ref: { assetId: string }) => ref.assetId === "kb-logo"))
  pass("子站配图仅保存子站草稿；主站私有读图仍隔离；父站来源随 Logo 图片关联复制")
  await mutateWorkspaceClientLatest({ userId: ownerUserId, clientId: mainId, mutate: current => ({
    patch: { knowledgeBase: { ...current.knowledgeBase!, assets: current.knowledgeBase!.assets.filter(asset => asset.id !== "kb-logo") } },
  }) })
  await request(publicImage(mainSite, logo), undefined, 404, true)
  await request(publicImage(child, logo), undefined, 404, true)
  await request(publicImage(mainSite, factory.id), undefined, 200, true)
  assert.deepEqual((await getPremiumSubscription(scope))!.balances.credits, balances)
  assert.equal(await usageCount(), initialUsage)
  checks.selectedTargets = matched.selected.map(item => item.target)
  checks.missingTargets = matched.missing.map(item => item.target)
  checks.primaryVersion = published.draft!.version
  checks.childVersion = childMatched.view.draft!.version
  checks.foreignSiteIsolated = Boolean(foreignSite)
  pass("撤回 KB Logo 原资料后父站及子站图片均匿名 404，独立授权原图保持 200；余额与 AI 用量无变化")
  success = true
} catch (error) {
  checks.error = error instanceof Error ? error.message : String(error)
  console.error(checks.error)
} finally {
  try { await cleanup() } catch (error) { success = false; checks.cleanupError = error instanceof Error ? error.message : String(error); console.error(checks.cleanupError) }
  writeFileSync(path.join(root, "evidence/auto-images.json"), JSON.stringify({ status: success ? "passed" : "failed", checks: passed, ...checks }, null, 2) + "\n", { mode: 0o600 })
  await db.end()
  process.exit(success ? 0 : 1)
}
