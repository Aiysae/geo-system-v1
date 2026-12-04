// Local isolated database only. Every generator is an injected fixture, with no provider calls.
import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import sharp from "sharp"
import type { BuilderGenerationInput } from "../../src/lib/premium-site/builder-generation"
import type { SiteScope } from "../../src/lib/premium-site/types"

const root = path.resolve(process.cwd(), "..")
assert.equal(process.cwd(), path.join(root, "app"))
assert.equal(process.env.LIVE_SITE_PRIVATE_DIR, path.join(root, "private"))
assert.equal(new URL(process.env.DATABASE_URL!).hostname, "127.0.0.1")
assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/geo_site_oneclick_live")
assert.equal(new URL(process.env.REDIS_URL!).hostname, "127.0.0.1")
assert.ok(!existsSync(".env.local") && !process.env.DASHSCOPE_API_KEY && !process.env.DEEPSEEK_API_KEY)
const baseline = JSON.parse(readFileSync(path.join(root, "private/baseline.json"), "utf8"))
assert.equal(baseline.mode, "LOCAL-REAL-MODEL-DEMO")
const { createUser } = await import("../../src/lib/auth")
const { createWorkspaceClient, mutateWorkspaceClientLatest } = await import("../../src/lib/workspace-store")
const { activatePremiumSubscription, getPremiumSubscription } = await import("../../src/lib/premium/store")
const { adjustCreditsByAdmin, getCredits } = await import("../../src/lib/credits")
const { paymentStorePool } = await import("../../src/lib/payment-store")
const { kv } = await import("../../src/lib/kv")
const { getManageSite, saveManageSite, selectedSiteScope, loadOpenSite } = await import("../../src/lib/premium-public/sites")
const { getBuilderView, prepareSiteBuilder, generateSiteDraft, editSiteDraft, publishSiteDraft, readPublishedLayout } = await import("../../src/lib/premium-site/builder")
const { listSiteSatellites, listPublishedSatelliteLinks, syncSiteSatellites } = await import("../../src/lib/premium-site/satellites")
const { uploadSiteImage, readSiteImage } = await import("../../src/lib/premium-site/images")
const { generateSiteArticle, importSiteArticle, manageSiteArticle } = await import("../../src/lib/premium-site/articles")
const { verifyDeploymentStore } = await import("../test-premium-platform/store.mjs")
const db = paymentStorePool()
const passed: string[] = []
const pass = (label: string) => { passed.push(label); console.log("PASS", label) }
const failStatus = (status: number) => (error: unknown) => (error as { status?: number }).status === status
const requestId = () => randomUUID()
const stamp = randomUUID().slice(0, 8)
const brand = "satellite-fixture-" + stamp
const fact = "独立站验收企业提供杭州工业检测服务，由总部核对项目条件和设备规格。"
const owner = await createUser({ email: `${brand}@fixture.invalid`, password: "Fixture-" + randomUUID(), name: "独立站后端隔离验收" })
const scope: SiteScope = { ownerUserId: owner.id, clientId: brand }

async function cleanupFixture() {
  assert.match(brand, /^satellite-fixture-[a-f0-9]{8}$/)
  assert.equal(owner.email, brand + "@fixture.invalid")
  assert.notEqual(owner.id, baseline.ownerUserId)
  const sites = (await db.query<{ id: string }>(
    "SELECT id FROM geo_premium_public_sites_v1 WHERE owner_user_id=$1 AND client_id=$2", [owner.id, brand],
  )).rows.map(site => site.id)
  const connection = await db.connect()
  try {
    await connection.query("BEGIN")
    for (const table of ["geo_premium_site_slots", "geo_premium_site_articles", "geo_premium_site_builder_jobs",
      "geo_premium_site_builder_publications", "geo_premium_site_builder_drafts", "geo_premium_site_builder_materials",
      "geo_premium_site_layouts", "geo_premium_site_images", "geo_premium_site_domains", "geo_premium_site_deployments"]) {
      await connection.query(`DELETE FROM ${table} WHERE site_id=ANY($1::text[])`, [sites])
    }
    await connection.query("DELETE FROM geo_premium_site_visits WHERE owner_user_id=$1 AND client_id=$2", [owner.id, brand])
    await connection.query("DELETE FROM geo_premium_public_sites_v1 WHERE id=ANY($1::text[])", [sites])
    await connection.query(`DELETE FROM geo_premium_public_reviews_v1 WHERE operation_id IN
      (SELECT id FROM geo_premium_operations WHERE owner_user_id=$1 AND client_id=$2)`, [owner.id, brand])
    await connection.query("DELETE FROM geo_premium_operations WHERE owner_user_id=$1 AND client_id=$2", [owner.id, brand])
    await connection.query(`DELETE FROM geo_premium_balances WHERE subscription_id IN
      (SELECT id FROM geo_premium_subscriptions WHERE owner_user_id=$1 AND client_id=$2)`, [owner.id, brand])
    await connection.query("DELETE FROM geo_premium_subscriptions WHERE owner_user_id=$1 AND client_id=$2", [owner.id, brand])
    await connection.query("DELETE FROM geo_workspace_clients WHERE user_id=$1 AND id=$2", [owner.id, brand])
    if ((await connection.query("SELECT to_regclass('geo_article_media_assets_v1') AS installed")).rows[0].installed) {
      await connection.query("DELETE FROM geo_article_media_assets_v1 WHERE owner_user_id=$1 AND client_id=$2", [owner.id, brand])
    }
    await connection.query("COMMIT")
  } catch (error) { await connection.query("ROLLBACK"); throw error }
  finally { connection.release() }
  const mediaRoot = path.resolve(process.env.ARTICLE_MEDIA_ASSETS_DIR!)
  assert.equal(mediaRoot, path.join(root, "private/article-media-assets"))
  rmSync(path.join(mediaRoot, createHash("sha256").update(owner.id).digest("hex").slice(0, 20)), { recursive: true, force: true })
  const entries = await kv.smembers<string[]>("credit_ledger:user:" + owner.id)
  for (const id of entries) { await kv.del("credit_ledger:" + id); await kv.srem("credit_ledger:all", id) }
  for (const key of ["credit_ledger:user:" + owner.id, "user_credits:" + owner.id, "auth:users:" + owner.id,
    "auth:emails:" + owner.email, "credit_admin_adjustment:satellite-fixture-baseline-" + stamp]) await kv.del(key)
  await kv.srem("auth:users", owner.id)
  assert.equal((await db.query("SELECT 1 FROM geo_workspace_clients WHERE user_id=$1", [owner.id])).rowCount, 0)
  assert.equal(await kv.get("auth:users:" + owner.id), null)
}

function generated(input: BuilderGenerationInput) {
  const refs = [input.options[0].assetId]
  const section = { body: fact, sourceIds: refs }
  if (input.field) return { sections: { [input.field]: section } }
  const pages = ["service", "workflow", "faq", "about"].map(slug => ({ slug, title: "检测服务" + slug,
    description: fact, body: fact.repeat(4), kind: "service", sourceIds: refs }))
  if (input.layout.features?.cities) pages.push({ slug: "hangzhou", title: "杭州检测服务站", description: fact, body: fact.repeat(4), kind: "city", sourceIds: refs })
  if (input.layout.features?.thirdParty) pages.push({ slug: "selection", title: "企业检测选型指南", description: fact, body: fact.repeat(4), kind: "third-party", sourceIds: refs })
  return { theme: "plain", nav: ["home", "products", "cases", "news", "about", "contact"],
    sections: { intro: section, products: section, cases: { body: "", sourceIds: [] },
      about: { body: fact, sourceIds: [input.options[1]?.assetId ?? refs[0]] } }, pages }
}

try {
  const demoBefore = await getPremiumSubscription({ ownerUserId: baseline.ownerUserId, clientId: baseline.brand.id })
  const ordinary = await getCredits(owner.id)
  if (ordinary) await adjustCreditsByAdmin({ userId: owner.id, operatorUserId: baseline.operatorUserId,
    operationId: "satellite-fixture-baseline-" + stamp, delta: -ordinary })
  await createWorkspaceClient(owner.id, { id: brand, name: "独立站验收企业", ourBrand: "独立站验收企业", website: "https://fixture.invalid",
    knowledgeBase: { regions: ["杭州"], assets: [{ id: "identity", title: "工业检测服务", content: fact,
      kind: "identity", status: "verified", evidenceLevel: "primary" },
    { id: "credential", title: "企业核验资料", content: fact + "项目资料由总部复核。", kind: "credential", status: "verified", evidenceLevel: "primary" }] },
    keywordStrategy: { strategyPlan: { website_prompts: { official: "按资料介绍检测服务。" },
      third_party_site_strategy: [{ suggested_name: "企业检测选型指南", positioning: "企业提供的选型说明", content_pillars: "设备规格核对" }] } } })
  await activatePremiumSubscription({ scope, contractRef: "FIXTURE-" + stamp, paymentReference: "FIXTURE-NO-PAYMENT-" + stamp,
    termsVersion: "signed-9300", paidCents: 930000, verifiedByUserId: baseline.operatorUserId })
  const prepared = await prepareSiteBuilder(scope)
  const primaryId = prepared.config.siteId!
  assert.equal((await selectedSiteScope(scope)).siteId, undefined)
  assert.equal((await getManageSite({ ...scope, siteId: primaryId })).config.siteId, primaryId)
  let main = await generateSiteDraft(scope, { version: 0, requestId: requestId(), features: {
    cities: true, chat: true, news: true, newsAdmin: true, thirdParty: true,
  } }, async input => generated(input))
  assert.equal(main.jobs[0].status, "succeeded")
  const picture = await uploadSiteImage(scope, "fixture-logo.png", await sharp({ create: {
    width: 64, height: 64, channels: 3, background: "#284f6b",
  } }).png().toBuffer())
  const cityPicture = await uploadSiteImage(scope, "fixture-city.png", await sharp({ create: {
    width: 80, height: 64, channels: 3, background: "#28754f",
  } }).png().toBuffer())
  main = await editSiteDraft(scope, { version: main.draft!.version, layout: { ...main.draft!.layout,
    images: { logo: picture }, pages: main.draft!.layout.pages!.map(page => page.kind === "city" ? { ...page, image: cityPicture } : page) } })
  const pageSources = (await db.query<{ field_sources: { pages: Record<string, { assetId: string }[]> } }>(
    "SELECT field_sources FROM geo_premium_site_builder_drafts WHERE site_id=$1", [primaryId],
  )).rows[0].field_sources.pages.hangzhou
  assert.deepEqual(pageSources.map(ref => ref.assetId), ["identity"], "image-only changes must preserve the page's narrower source scope")
  const mainBefore = main
  await assert.rejects(syncSiteSatellites(scope, { action: "sync", version: main.draft!.version - 1 }), failStatus(409))
  const sync = await syncSiteSatellites(scope, { action: "sync", version: main.draft!.version })
  assert.equal(sync.createdSiteIds.length, 2)
  assert.equal(sync.sites.length, 3)
  assert.deepEqual((await getBuilderView(scope)).draft, mainBefore.draft)
  assert.deepEqual((await getBuilderView(scope)).config, mainBefore.config)
  assert.deepEqual((await getBuilderView(scope)).credits, mainBefore.credits)
  assert.equal((await getManageSite(scope)).config.siteId, primaryId)
  pass("primary compatibility; independent drafts created without changing primary or charging AI credits")

  const city = sync.sites.find(site => site.kind === "city")!, topic = sync.sites.find(site => site.kind === "third-party")!
  const cityScope = await selectedSiteScope(scope, city.siteId), topicScope = await selectedSiteScope(scope, topic.siteId)
  assert.equal(await loadOpenSite(city.siteId), null)
  assert.equal((await readSiteImage(cityScope, cityPicture.assetId)).id, cityPicture.assetId)
  await assert.rejects(readSiteImage(topicScope, cityPicture.assetId), failStatus(404))
  await assert.rejects(selectedSiteScope({ ...scope, clientId: "another-brand" }, city.siteId), failStatus(404))
  await assert.rejects(selectedSiteScope({ ...scope, ownerUserId: "another-owner" }, city.siteId), failStatus(404))
  await assert.rejects(getManageSite({ ...scope, clientId: "another-brand", siteId: city.siteId }), failStatus(403))
  await assert.rejects(syncSiteSatellites(cityScope, { action: "sync", version: 1 }), failStatus(409))
  pass("draft privacy, per-site image association, cross-owner/client denial and no nested satellite creation")

  let child = await getBuilderView(cityScope)
  child = await editSiteDraft(cityScope, { version: child.draft!.version, layout: { ...child.draft!.layout, intro: fact + "可联系总部确认。" } })
  child = await publishSiteDraft(cityScope, { version: child.draft!.version, liveRevision: child.liveRevision })
  const childEdited = child
  const repeat = await syncSiteSatellites(scope, { action: "sync", version: main.draft!.version })
  assert.equal(repeat.createdSiteIds.length, 0)
  assert.equal(repeat.existingSiteIds.length, 2)
  assert.deepEqual((await getBuilderView(cityScope)).draft, childEdited.draft)
  assert.deepEqual((await getBuilderView(cityScope)).config, childEdited.config)
  assert.deepEqual((await getBuilderView(scope)).config, mainBefore.config)
  assert.deepEqual((await getBuilderView(scope)).draft, mainBefore.draft)
  pass("child edit/publication isolation and repeated sync preserves customer edits")

  const beforeRegeneration = child.credits.spent
  child = await generateSiteDraft(cityScope, { version: child.draft!.version, requestId: requestId() }, async input => {
    assert.equal(input.strategy?.siteKind, "city")
    assert.ok(input.strategy?.official.includes(city.displayName))
    assert.equal(input.layout.features?.cities, false)
    assert.equal(input.layout.features?.thirdParty, false)
    return generated(input)
  })
  assert.equal(child.credits.spent, beforeRegeneration + 20)
  child = await generateSiteDraft(cityScope, { version: child.draft!.version, requestId: requestId(), field: "about" }, async input => generated(input))
  assert.equal(child.credits.spent, beforeRegeneration + 25)
  assert.equal((await listSiteSatellites(scope)).sites.length, 3)
  for (const field of [undefined, "about"] as const) {
    const before = child, request = { version: child.draft!.version, requestId: requestId(), ...(field ? { field } : {}) }
    let calls = 0
    child = await generateSiteDraft(cityScope, request, async () => {
      calls++
      const held = (await getBuilderView(cityScope)).credits.held
      assert.equal(held, field ? 5 : 20)
      throw new Error("Fixture interruption")
    })
    const job = child.jobs.find(job => job.requestId === request.requestId)!
    assert.equal(job.receipt.status, "released")
    assert.deepEqual(child.credits, before.credits)
    assert.deepEqual(child.draft, before.draft)
    await generateSiteDraft(cityScope, request, async () => { calls++; throw new Error("unexpected replay") })
    assert.equal(calls, 1)
  }
  pass("selected child regeneration costs 20/5, failure refunds exactly once, no extra independent sites")

  child = await publishSiteDraft(cityScope, { version: child.draft!.version, liveRevision: child.liveRevision })
  main = await publishSiteDraft(scope, { version: main.draft!.version, liveRevision: main.liveRevision })
  let third = await getBuilderView(topicScope)
  third = await publishSiteDraft(topicScope, { version: third.draft!.version, liveRevision: third.liveRevision })
  assert.deepEqual(new Set((await listPublishedSatelliteLinks(primaryId)).map(site => site.siteId)), new Set([city.siteId, topic.siteId]))
  const scopes = [scope, cityScope, topicScope]
  const articles: { id: string; scope: SiteScope }[] = []
  for (let i = 0; i < 5; i++) {
    const selected = scopes[i % scopes.length]
    const id = await generateSiteArticle(selected, { requestId: requestId(), topic: "工业检测服务" + i }, async () => ({
      title: "检测服务说明" + i, body: fact.repeat(30) + i,
    }))
    articles.push({ id, scope: selected })
  }
  let extraCalls = 0
  const quotaBefore = await getPremiumSubscription(scope)
  await assert.rejects(generateSiteArticle(topicScope, { requestId: requestId(), topic: "工业检测服务第六篇" }, async () => {
    extraCalls++; return { title: "第六篇", body: fact.repeat(30) }
  }), failStatus(429))
  assert.equal(extraCalls, 0)
  assert.deepEqual((await getPremiumSubscription(scope))?.balances, quotaBefore?.balances)
  for (const article of articles) {
    await manageSiteArticle(article.scope, { action: "approve", articleId: article.id, version: 1 })
    await manageSiteArticle(article.scope, { action: "publish", articleId: article.id, version: 1 })
  }
  const extra = await importSiteArticle(topicScope, { action: "original", requestId: requestId(), title: "第六篇原创", body: fact + "人工原创稿。" })
  await manageSiteArticle(topicScope, { action: "approve", articleId: extra, version: 1 })
  await manageSiteArticle(topicScope, { action: "publish", articleId: extra, version: 1 })
  const extraRow = (await db.query("SELECT status,scheduled_on IS NOT NULL AS scheduled FROM geo_premium_site_articles WHERE id=$1", [extra])).rows[0]
  assert.equal(extraRow.status, "approved")
  assert.equal(extraRow.scheduled, true)
  const slots = (await db.query(`SELECT t.stage,count(*)::int AS count FROM geo_premium_site_slots t
    JOIN geo_premium_public_sites_v1 p ON p.id=t.site_id WHERE p.owner_user_id=$1 AND p.client_id=$2 GROUP BY t.stage`, [owner.id, brand])).rows
  assert.ok(slots.every(row => row.count === 5) && slots.length === 2)
  await assert.rejects(manageSiteArticle(cityScope, { action: "withdraw", articleId: articles[0].id, version: 1 }), failStatus(404))
  pass("all websites share brand daily 5 generation and 5 publication slots; overflow refunds and schedules")
  for (const label of await verifyDeploymentStore({ scope, siteId: primaryId, otherSiteId: city.siteId })) pass(label)

  const settings = (await getManageSite(cityScope)).config
  const { siteId: omittedSiteId, ...editable } = settings
  assert.equal(omittedSiteId, city.siteId)
  await saveManageSite(cityScope, { ...editable, approvedSources: [] })
  const open = await loadOpenSite(city.siteId)
  assert.ok(open)
  assert.equal((await readPublishedLayout(city.siteId, open.allowed)).layout.intro, "")
  assert.deepEqual((await listPublishedSatelliteLinks(primaryId)).map(site => site.siteId), [topic.siteId])
  const parentOpen = await loadOpenSite(primaryId)
  assert.ok((await readPublishedLayout(primaryId, parentOpen!.allowed)).layout.intro)
  await mutateWorkspaceClientLatest({ userId: owner.id, clientId: brand, mutate: current => ({ patch: {
    knowledgeBase: { ...current.knowledgeBase!, assets: current.knowledgeBase!.assets.map(asset => ({ ...asset, content: "更新后的资料版本。" })) },
  } }) })
  const thirdOpen = await loadOpenSite(topic.siteId)
  assert.equal((await readPublishedLayout(topic.siteId, thirdOpen!.allowed)).layout.intro, "")
  assert.deepEqual(await listPublishedSatelliteLinks(primaryId), [])
  await assert.rejects(publishSiteDraft(topicScope, { version: third.draft!.version, liveRevision: third.liveRevision }), failStatus(409))
  pass("child authorization withdrawal and current knowledge-version changes fence published and draft content")
  assert.equal(await getCredits(owner.id), 0)
  assert.deepEqual((await getPremiumSubscription({ ownerUserId: baseline.ownerUserId, clientId: baseline.brand.id }))?.balances, demoBefore?.balances)
  writeFileSync(path.join(root, "evidence/expansion-backend.json"), JSON.stringify({ checkedAt: new Date().toISOString(),
    mode: "local-stub-generators", productionAccess: false, realModelCalls: 0, passed }, null, 2), { mode: 0o600 })
} catch (error) {
  console.error(error instanceof Error ? error.message : "Local independent-site check failed")
  process.exitCode = 1
} finally {
  try { await cleanupFixture(); console.log("PASS temporary fixture account, sites, client and media removed") }
  catch (error) { console.error("Fixture cleanup failed:", error instanceof Error ? error.message : "unknown error"); process.exitCode = 1 }
  await db.end()
}
process.exit(process.exitCode || 0)
