import "server-only"
import { createHash, randomUUID } from "node:crypto"
import type { PoolClient } from "pg"
import { paymentStorePool } from "@/lib/payment-store"
import {
  getPremiumSubscription, releasePremiumOperationInTransaction, reservePremiumOperationInTransaction,
  settlePremiumOperationInTransaction, withPremiumBrandTransaction,
} from "@/lib/premium/store"
import { PREMIUM_ACTION_CREDITS } from "@/lib/premium/pricing"
import { getManageSite, materialCatalog, PublicSiteError } from "@/lib/premium-public/sites"
import type { SourceVersion } from "@/lib/premium-public/types"
import { builderFields, type BuilderDraft, type BuilderField, type BuilderJob, type BuilderView } from "./builder-types"
import {
  emptyFieldSources, generateBuilderContent, isCaseSource, parseGeneratedSite, validateBuilderFeatures, validateBuilderLayout,
  type BuilderFieldSources, type BuilderGenerationInput, type BuilderGenerator,
} from "./builder-generation"
import { ensureSiteSchema } from "./schema"
import { builderSourceOptions, prepareBuilderMaterials, readBuilderMaterials, readBuilderStrategy } from "./builder-materials"
import { activeSiteId, boundedText, sourcesStillApproved } from "./store"
import { defaultLayout, resolveSiteFeatures, type SiteLayout, type SiteScope } from "./types"
import { assertSiteImages } from "./images"

const actorKey = "workspace:site-builder"
const jobTimeoutMs = 100_000
type Data = Record<string, unknown>
type DraftRow = {
  site_id: string; version: number; layout: SiteLayout; sources: SourceVersion[]
  field_sources: BuilderFieldSources; published_version: number | null; updated_at: Date
}
type JobRow = {
  id: string; site_id: string; request_key: string; input_hash: string; base_version: number
  field: BuilderField | null; status: BuilderJob["status"]; sources: SourceVersion[]; operation_id: string
}

function versionOf(raw: unknown, min = 0): number {
  if (!Number.isSafeInteger(raw) || Number(raw) < min) throw new PublicSiteError(400, "官网草稿版本无效。")
  return Number(raw)
}
function checkVersion(draft: DraftRow | undefined, expected: number) {
  if ((draft?.version ?? 0) !== expected) throw new PublicSiteError(409, "草稿已在另一处更新，请刷新后再操作。")
}
function uniqueSources(fields: BuilderFieldSources): SourceVersion[] {
  const refs = [...builderFields.flatMap(key => fields[key] ?? []), ...Object.values(fields.pages ?? {}).flat()]
  return [...new Map(refs.map(ref => [ref.assetId + ":" + ref.version, ref])).values()]
}
function asDraft(row: DraftRow | undefined): BuilderDraft | null {
  return row ? { version: row.version, layout: row.layout, sources: row.sources,
    publishedVersion: row.published_version, updatedAt: row.updated_at.toISOString() } : null
}
async function readDraft(db: PoolClient, siteId: string) {
  return (await db.query<DraftRow>("SELECT * FROM geo_premium_site_builder_drafts WHERE site_id=$1 FOR UPDATE", [siteId])).rows[0]
}
async function existingJob(db: PoolClient, siteId: string, key: string, digest: string) {
  const row = (await db.query<JobRow>("SELECT * FROM geo_premium_site_builder_jobs WHERE site_id=$1 AND request_key=$2", [siteId, key])).rows[0]
  if (row && row.input_hash !== digest) throw new PublicSiteError(409, "同一生成请求编号的内容或版本已变化。")
  return row
}

async function sourceSnapshot(scope: SiteScope) {
  // getManageSite deliberately works before the public site has been enabled.
  const [view, catalog] = await Promise.all([getManageSite(scope), materialCatalog(scope)])
  if (!view.config.siteId || !catalog) throw new PublicSiteError(409, "请先准备当前客户的官网资料。")
  const materials = await readBuilderMaterials(view.config.siteId)
  const refs = view.config.approvedSources.length ? view.config.approvedSources
    : materials?.site_revision === view.config.revision ? materials.sources : []
  const options = builderSourceOptions(catalog, refs)
  const strategy = await readBuilderStrategy(scope, catalog, options)
  return { view, options, strategy, versions: catalog.versions, allowed: new Map(options.map(option => [option.assetId, option])) }
}
type Snapshot = Awaited<ReturnType<typeof sourceSnapshot>>

async function assertSnapshot(db: PoolClient, scope: SiteScope, snapshot: Snapshot, refs: SourceVersion[], configRevision = snapshot.view.config.revision) {
  // activeSiteId holds the client and site rows; workspace mutations also lock
  // the client row. Compare versions under those locks to close the read/write race.
  const { rows: [current] } = await db.query<{ revision: number; version: number; approvals: SourceVersion[] }>(
    `SELECT p.revision,p.approvals,w.version FROM geo_premium_public_sites_v1 p JOIN geo_workspace_clients w
      ON w.user_id=p.owner_user_id AND w.id=p.client_id
      WHERE p.id=$1 AND p.owner_user_id=$2 AND p.client_id=$3`,
    [snapshot.view.config.siteId, scope.ownerUserId, scope.clientId],
  )
  const knowledge = (await db.query<{ version: number }>(
    "SELECT version FROM geo_workspace_sections WHERE user_id=$1 AND client_id=$2 AND section='knowledgeBase' FOR SHARE",
    [scope.ownerUserId, scope.clientId],
  )).rows[0]
  const approved = new Map((current?.approvals || []).map(ref => [ref.assetId, ref]))
  const materials = (await db.query<{ site_revision: number; sources: SourceVersion[] }>(
    "SELECT site_revision,sources FROM geo_premium_site_builder_materials WHERE site_id=$1 FOR SHARE", [snapshot.view.config.siteId],
  )).rows[0]
  if (materials?.site_revision === current?.revision) for (const ref of materials.sources) approved.set(ref.assetId, ref)
  const strategy = (await db.query<{ version: number }>(
    "SELECT version FROM geo_workspace_sections WHERE user_id=$1 AND client_id=$2 AND section='keywordStrategy' FOR SHARE",
    [scope.ownerUserId, scope.clientId],
  )).rows[0]
  if (!current || current.revision !== configRevision || current.version !== snapshot.versions.core
    || (knowledge?.version ?? 0) !== snapshot.versions.knowledgeBase
    || (strategy?.version ?? 0) !== snapshot.strategy.version
    || !sourcesStillApproved(refs, approved) || !sourcesStillApproved(refs, snapshot.allowed)) {
    throw new PublicSiteError(409, "官网设置或资料版本已变化，请重新核对后操作。")
  }
}

async function priorFieldSources(db: PoolClient, siteId: string): Promise<BuilderFieldSources> {
  const row = (await db.query<{ field_sources: BuilderFieldSources }>(
    "SELECT field_sources FROM geo_premium_site_builder_publications WHERE site_id=$1", [siteId],
  )).rows[0]
  return row?.field_sources || emptyFieldSources()
}
async function writeDraft(db: PoolClient, siteId: string, prior: DraftRow | undefined, layout: SiteLayout, fields: BuilderFieldSources) {
  const version = (prior?.version ?? 0) + 1
  const result = await db.query(
    `INSERT INTO geo_premium_site_builder_drafts(site_id,version,layout,sources,field_sources)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT(site_id) DO UPDATE SET version=EXCLUDED.version,
      layout=EXCLUDED.layout,sources=EXCLUDED.sources,field_sources=EXCLUDED.field_sources,updated_at=now()
      WHERE geo_premium_site_builder_drafts.version=$6`,
    [siteId, version, JSON.stringify(layout), JSON.stringify(uniqueSources(fields)), JSON.stringify(fields), prior?.version ?? 0],
  )
  if (!result.rowCount) throw new PublicSiteError(409, "官网草稿版本已变化，请刷新后重试。")
  return version
}

export async function getBuilderView(scope: SiteScope): Promise<BuilderView> {
  const [manage, subscription] = await Promise.all([getManageSite(scope), getPremiumSubscription(scope), ensureSiteSchema()])
  if (!subscription) throw new PublicSiteError(403, "品牌高级版订阅已失效。")
  const siteId = manage.config.siteId
  const [draft, live, jobs] = await Promise.all([
    paymentStorePool().query<DraftRow>("SELECT * FROM geo_premium_site_builder_drafts WHERE site_id=$1", [siteId]),
    paymentStorePool().query<{ revision: number; layout: SiteLayout }>("SELECT revision,layout FROM geo_premium_site_layouts WHERE site_id=$1", [siteId]),
    paymentStorePool().query<BuilderJob>(
      `SELECT j.id,j.request_key AS "requestId",j.status,j.field,o.credits,j.issue,j.result_version AS "draftVersion",
       j.created_at::text AS "createdAt",json_build_object('operationId',o.id,'status',o.status,'credits',o.credits) AS receipt
       FROM geo_premium_site_builder_jobs j JOIN geo_premium_operations o ON o.id=j.operation_id
       WHERE j.site_id=$1 ORDER BY j.created_at DESC,j.id LIMIT 20`, [siteId],
    ),
  ])
  const [catalog, materials] = await Promise.all([materialCatalog(scope), readBuilderMaterials(siteId)])
  const refs = manage.config.approvedSources.length ? manage.config.approvedSources
    : materials?.site_revision === manage.config.revision ? materials.sources : undefined
  const sources = catalog ? builderSourceOptions(catalog, refs).slice(0, 24) : []
  const strategy = catalog ? await readBuilderStrategy(scope, catalog, sources) : null
  return {
    config: manage.config, sources,
    draft: asDraft(draft.rows[0]), liveRevision: live.rows[0]?.revision ?? 0, liveLayout: live.rows[0]?.layout ?? defaultLayout,
    jobs: jobs.rows, credits: subscription.balances.credits,
    prices: { whole: PREMIUM_ACTION_CREDITS.get("site_build")!, field: PREMIUM_ACTION_CREDITS.get("site_section")! },
    preparation: { sourceCount: sources.length, hasOfficialStrategy: Boolean(strategy?.official),
      thirdPartyCount: strategy?.thirdParty.length ?? 0, cityCount: strategy?.cities.length ?? 0 },
  }
}

export async function prepareSiteBuilder(scope: SiteScope): Promise<BuilderView> {
  await prepareBuilderMaterials(scope)
  return getBuilderView(scope)
}

async function failJob(db: PoolClient, scope: SiteScope, row: JobRow, issue: string) {
  await releasePremiumOperationInTransaction(db, { scope, actorKey, operationId: row.operation_id })
  await db.query("UPDATE geo_premium_site_builder_jobs SET status='failed',issue=$2,updated_at=now() WHERE id=$1", [row.id, issue])
}

async function generateWithDeadline(generate: BuilderGenerator, input: Omit<BuilderGenerationInput, "signal">) {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      generate({ ...input, signal: controller.signal }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new Error("site builder timeout"))
        }, jobTimeoutMs)
        timer.unref?.()
      }),
    ])
  } finally { clearTimeout(timer) }
}

export async function generateSiteDraft(scope: SiteScope, input: Data, generate: BuilderGenerator = generateBuilderContent): Promise<BuilderView> {
  if (typeof input.requestId !== "string" || !/^[\w-]{8,128}$/.test(input.requestId)) throw new PublicSiteError(400, "生成请求编号无效。")
  const key = input.requestId, version = versionOf(input.version), brief = boundedText(input.brief ?? "", 600)
  if (input.field !== undefined && !builderFields.includes(input.field as BuilderField)) throw new PublicSiteError(400, "请选择有效的重生成栏目。")
  const field = (input.field ?? null) as BuilderField | null
  const features = input.features === undefined ? undefined : validateBuilderFeatures(input.features)
  // Retain the old hash for clients replaying a request created before feature selection.
  const digest = createHash("sha256").update(JSON.stringify(features ? [version, field, brief, features] : [version, field, brief])).digest("hex")
  await ensureSiteSchema()
  if (!(await getManageSite(scope)).config.siteId) await prepareBuilderMaterials(scope)
  const prior = await withPremiumBrandTransaction(scope, async db => {
    const siteId = await activeSiteId(db, scope, false)
    return existingJob(db, siteId, key, digest)
  })
  if (prior) return getBuilderView(scope)
  let snapshot = await sourceSnapshot(scope)
  if (!snapshot.options.length && !field) {
    await prepareBuilderMaterials(scope)
    snapshot = await sourceSnapshot(scope)
  }
  const available = field === "cases" ? snapshot.options.filter(isCaseSource) : snapshot.options
  // Bounded source snapshots keep a click's model input and cost predictable.
  const options = available.slice(0, field ? 8 : 24)
  if (!options.length) throw new PublicSiteError(409, field === "cases" ? "已公开资料中暂无案例，请先补充并确认案例资料。" : "请先选择当前版本的企业公开资料。")
  if (!field && features?.cities && !snapshot.strategy.cities.length) throw new PublicSiteError(409, "当前客户资料尚未包含地域线索，请补充城市资料后开启城市页面。")
  if (!field && features?.thirdParty && !snapshot.strategy.thirdParty.length) throw new PublicSiteError(409, "当前客户尚未保存第三方网站策略，请先生成并保存策略。")
  const sources = options.map(({ assetId, version }) => ({ assetId, version }))
  const start = await withPremiumBrandTransaction(scope, async db => {
    const siteId = await activeSiteId(db, scope, false)
    const prior = await existingJob(db, siteId, key, digest)
    if (prior) return null
    const draft = await readDraft(db, siteId)
    checkVersion(draft, version)
    if (field && !draft) throw new PublicSiteError(409, "请先生成或保存整站草稿。")
    await assertSnapshot(db, scope, snapshot, sources)
    if ((await db.query("SELECT 1 FROM geo_premium_site_builder_jobs WHERE site_id=$1 AND status='generating'", [siteId])).rowCount) {
      throw new PublicSiteError(409, "该官网正在生成，请等待当前任务完成。")
    }
    const { operation, created } = await reservePremiumOperationInTransaction(db, {
      scope, actorKey, requestId: key, action: field ? "site_section" : "site_build", inputDigest: digest,
    })
    if (!created) throw new PublicSiteError(409, "该请求已处理，请查看原生成回执。")
    const id = randomUUID()
    await db.query(
      `INSERT INTO geo_premium_site_builder_jobs(id,site_id,request_key,input_hash,base_version,field,status,sources,operation_id)
       VALUES($1,$2,$3,$4,$5,$6,'generating',$7,$8)`,
      [id, siteId, key, digest, version, field, JSON.stringify(sources), operation.id],
    )
    await db.query("UPDATE geo_premium_operations SET job_handed_off=true WHERE id=$1", [operation.id])
    const layout = { ...(draft?.layout ?? defaultLayout),
      ...(features ? { features, chat: features.chat } : {}),
      ...(!field ? { officialUrl: draft?.layout.officialUrl || snapshot.strategy.officialUrl } : {}) }
    if (snapshot.strategy.siteKind && snapshot.strategy.siteKind !== "primary") {
      layout.features = { ...resolveSiteFeatures(layout), cities: false, thirdParty: false }
    }
    return { id, siteId, operationId: operation.id, layout }
  })
  if (!start) return getBuilderView(scope)
  let generated: ReturnType<typeof parseGeneratedSite> | null = null
  let latest: Snapshot | null = null
  let failureIssue = "生成未完成或内容未通过资料核验，预占积分已退回。"
  try {
    const raw = await generateWithDeadline(generate, { brief, field, options, layout: start.layout, strategy: snapshot.strategy,
      name: snapshot.view.config.displayName, scope, operationId: start.operationId })
    generated = parseGeneratedSite(raw, options, field, start.layout)
    latest = await sourceSnapshot(scope)
  } catch (error) {
    // PublicSiteError contains our own validation messages, not provider payloads.
    if (error instanceof PublicSiteError) failureIssue = `${error.message}预占积分已退回。`
  }
  await withPremiumBrandTransaction(scope, async db => {
    const row = (await db.query<JobRow>("SELECT * FROM geo_premium_site_builder_jobs WHERE id=$1 AND site_id=$2 FOR UPDATE", [start.id, start.siteId])).rows[0]
    if (!row || row.status !== "generating") return
    if (!generated || !latest) return failJob(db, scope, row, failureIssue)
    let draft: DraftRow | undefined
    try {
      await activeSiteId(db, scope, false)
      await assertSnapshot(db, scope, snapshot, row.sources)
      draft = await readDraft(db, row.site_id)
      checkVersion(draft, row.base_version)
      await assertSiteImages(scope, generated.layout)
    } catch (error) {
      if (!(error instanceof PublicSiteError)) throw error
      return failJob(db, scope, row, "生成期间草稿或资料已变化，预占积分已退回。")
    }
    const fields = field ? { ...draft!.field_sources, [field]: generated.fieldSources[field] } : generated.fieldSources
    const newVersion = await writeDraft(db, row.site_id, draft, generated.layout, fields)
    await settlePremiumOperationInTransaction(db, { scope, actorKey, operationId: row.operation_id,
      result: { siteId: row.site_id, draftVersion: newVersion, field, sources: uniqueSources(fields) } })
    await db.query("UPDATE geo_premium_site_builder_jobs SET status='succeeded',result_version=$2,updated_at=now() WHERE id=$1", [row.id, newVersion])
  })
  return getBuilderView(scope)
}

export async function editSiteDraft(scope: SiteScope, input: Data): Promise<BuilderView> {
  const version = versionOf(input.version), layout = validateBuilderLayout(input.layout)
  await ensureSiteSchema()
  await assertSiteImages(scope, layout)
  await withPremiumBrandTransaction(scope, async db => {
    const siteId = await activeSiteId(db, scope, false), draft = await readDraft(db, siteId)
    checkVersion(draft, version)
    const fields = { ...(draft?.field_sources ?? await priorFieldSources(db, siteId)) }
    const inherited = uniqueSources(fields)
    // Rewording generated copy must retain provenance. Explicitly removing a
    // field removes its facts. A changed nonempty field may contain text copied
    // from another section, so it inherits the prior draft's combined refs.
    for (const key of builderFields) {
      if (!layout[key]) fields[key] = []
      else if (layout[key] !== draft?.layout[key]) fields[key] = inherited
    }
    fields.pages = Object.fromEntries((layout.pages ?? []).map(page => {
      const prior = draft?.layout.pages?.find(item => item.slug === page.slug)
      const sameCopy = prior && (["slug", "title", "description", "body", "kind"] as const)
        .every(key => page[key] === prior[key])
      // Picture replacement has its own source association and does not rewrite page facts.
      return [page.slug, sameCopy ? fields.pages?.[page.slug] ?? inherited : inherited]
    }))
    await writeDraft(db, siteId, draft, layout, fields)
  })
  return getBuilderView(scope)
}

export async function publishSiteDraft(scope: SiteScope, input: Data): Promise<BuilderView> {
  const version = versionOf(input.version, 1), revision = versionOf(input.liveRevision)
  await ensureSiteSchema()
  const snapshot = await sourceSnapshot(scope)
  await withPremiumBrandTransaction(scope, async db => {
    const siteId = await activeSiteId(db, scope, false), draft = await readDraft(db, siteId)
    checkVersion(draft, version)
    if (!draft) throw new PublicSiteError(409, "请先保存官网草稿。")
    const layout = validateBuilderLayout(draft.layout)
    await assertSiteImages(scope, layout)
    boundedText(layout.intro, 300, true)
    if (!snapshot.view.config.contact.trim()) throw new PublicSiteError(409, "发布前请先保存人工联系方式。")
    const live = (await db.query<{ revision: number }>("SELECT revision FROM geo_premium_site_layouts WHERE site_id=$1 FOR UPDATE", [siteId])).rows[0]
    const publication = (await db.query<{ draft_version: number; layout_revision: number; site_revision: number; enabled: boolean; same: boolean }>(
      `SELECT b.draft_version,b.layout_revision,b.site_revision,p.enabled,l.layout=$2::jsonb AS same
        FROM geo_premium_site_builder_publications b JOIN geo_premium_public_sites_v1 p ON p.id=b.site_id
        JOIN geo_premium_site_layouts l ON l.site_id=b.site_id WHERE b.site_id=$1`, [siteId, JSON.stringify(layout)],
    )).rows[0]
    const replay = publication?.enabled && publication.same && draft.published_version === version
      && publication.draft_version === version && live?.revision === publication.layout_revision
      && (revision === publication.layout_revision - 1 || revision === publication.layout_revision)
    await assertSnapshot(db, scope, snapshot, draft.sources, replay ? publication.site_revision : undefined)
    if (replay) return
    if ((live?.revision ?? 0) !== revision) throw new PublicSiteError(409, "线上官网已更新，请刷新预览后再发布。")
    const next = revision + 1
    await db.query(`INSERT INTO geo_premium_site_layouts(site_id,revision,layout) VALUES($1,$2,$3)
      ON CONFLICT(site_id) DO UPDATE SET revision=EXCLUDED.revision,layout=EXCLUDED.layout`, [siteId, next, JSON.stringify(layout)])
    await db.query(`INSERT INTO geo_premium_site_builder_publications(site_id,layout_revision,draft_version,sources,field_sources,site_revision)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(site_id) DO UPDATE SET layout_revision=EXCLUDED.layout_revision,
      draft_version=EXCLUDED.draft_version,sources=EXCLUDED.sources,field_sources=EXCLUDED.field_sources,
      site_revision=EXCLUDED.site_revision,published_at=now()`,
    [siteId, next, version, JSON.stringify(draft.sources), JSON.stringify(draft.field_sources), snapshot.view.config.revision + 1])
    await db.query("UPDATE geo_premium_site_builder_drafts SET published_version=$2 WHERE site_id=$1", [siteId, version])
    // Enabling the site and switching live content are one commit; a draft never leaks.
    await db.query("UPDATE geo_premium_public_sites_v1 SET enabled=true,revision=revision+1 WHERE id=$1", [siteId])
    await db.query(`UPDATE geo_premium_site_builder_materials SET site_revision=$2,published_revision=$2,
      published_sources=sources WHERE site_id=$1 AND site_revision=$3`,
      [siteId, snapshot.view.config.revision + 1, snapshot.view.config.revision])
  })
  return getBuilderView(scope)
}

/** Public reads independently fence both withdrawn approvals and edited source
 * versions. Legacy live-layout edits keep the last generated provenance too. */
export async function readPublishedLayout(siteId: string | null, allowed: ReadonlyMap<string, SourceVersion>): Promise<{ revision: number; layout: SiteLayout }> {
  if (!siteId) return { revision: 0, layout: defaultLayout }
  await ensureSiteSchema()
  const row = (await paymentStorePool().query<{ revision: number; layout: SiteLayout; layout_revision: number | null;
    field_sources: BuilderFieldSources | null; sources: SourceVersion[] | null; owner_user_id: string; client_id: string;
    site_revision: number; material_revision: number | null; material_sources: SourceVersion[] | null }>(
    `SELECT l.revision,l.layout,p.layout_revision,p.sources,p.field_sources,s.owner_user_id,s.client_id,
      s.revision AS site_revision,m.published_revision AS material_revision,m.published_sources AS material_sources
      FROM geo_premium_site_layouts l JOIN geo_premium_public_sites_v1 s ON s.id=l.site_id
      LEFT JOIN geo_premium_site_builder_publications p ON p.site_id=l.site_id
      LEFT JOIN geo_premium_site_builder_materials m ON m.site_id=l.site_id WHERE l.site_id=$1`, [siteId],
  )).rows[0]
  if (!row) return { revision: 0, layout: defaultLayout }
  const layout = validateBuilderLayout(row.layout)
  const publicAllowed = new Map(allowed)
  if (row.material_revision === row.site_revision && row.material_sources?.length) {
    const catalog = await materialCatalog({ ownerUserId: row.owner_user_id, clientId: row.client_id })
    for (const ref of row.material_sources) {
      if (catalog?.options.get(ref.assetId)?.version === ref.version) publicAllowed.set(ref.assetId, ref)
    }
  }
  for (const field of builderFields) {
    const refs = row.layout_revision !== null && row.layout_revision !== row.revision
      ? row.sources ?? [] : row.field_sources?.[field] ?? []
    if (!sourcesStillApproved(refs, publicAllowed)) {
      layout[field] = ""
      if (field === "intro" && layout.images) delete layout.images.hero
      if (field !== "intro") {
        const nav = layout.nav.find(n => n.key === field)
        if (nav) nav.visible = false
      }
    }
  }
  if (layout.pages) layout.pages = layout.pages.filter(page => {
    const refs = row.layout_revision !== null && row.layout_revision !== row.revision
      ? row.sources ?? [] : row.field_sources?.pages?.[page.slug] ?? []
    return sourcesStillApproved(refs, publicAllowed)
  })
  return { revision: row.revision, layout }
}

export async function recoverStaleSiteBuilds(): Promise<number> {
  await ensureSiteSchema()
  const rows = (await paymentStorePool().query<{ id: string; ownerUserId: string; clientId: string }>(
    `SELECT j.id,p.owner_user_id AS "ownerUserId",p.client_id AS "clientId"
      FROM geo_premium_site_builder_jobs j JOIN geo_premium_public_sites_v1 p ON p.id=j.site_id
      WHERE j.status='generating' AND j.updated_at<statement_timestamp()-interval '3 minutes'
      ORDER BY j.updated_at,j.id LIMIT 100`,
  )).rows
  let recovered = 0
  for (const item of rows) {
    const scope = { ownerUserId: item.ownerUserId, clientId: item.clientId }
    await withPremiumBrandTransaction(scope, async db => {
      const row = (await db.query<JobRow>(`SELECT j.* FROM geo_premium_site_builder_jobs j
        JOIN geo_premium_public_sites_v1 p ON p.id=j.site_id WHERE j.id=$1 AND p.owner_user_id=$2 AND p.client_id=$3
        AND j.status='generating' AND j.updated_at<statement_timestamp()-interval '3 minutes' FOR UPDATE OF j`,
      [item.id, scope.ownerUserId, scope.clientId])).rows[0]
      if (!row) return
      await failJob(db, scope, row, "生成中断且没有已保存的草稿，预占积分已退回。")
      recovered += 1
    })
  }
  return recovered
}
