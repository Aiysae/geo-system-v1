import "server-only"

import { createHash } from "crypto"
import { Pool } from "pg"
import { postgresJson } from "@/lib/postgres-json"
import { kv } from "@/lib/kv"
import { syncArticleBatchTask } from "@/lib/task-center/adapters"
import { buildArticleBatchSystemOutputRecord } from "@/lib/system-output/builders"
import { saveSystemOutputRecord } from "@/lib/system-output/store"
import {
  hasArticleBatchDraft,
  resolveArticleBatchQualityStatus,
} from "@/lib/article-batches/quality"
import {
  isDirectRecommendationQuestionType,
  resolveArticleQuestionSelection,
} from "@/lib/article-question-selection"
import type {
  AnalysisSubjectType,
  ArticleBatchItemRecord,
  ArticleBatchRecord,
  ArticleGenerationState,
  ArticleGenerationLineage,
  ArticleMediaRevision,
  ClientKnowledgeBase,
  ArticleModelProviderKey,
  ArticlePromptKey,
} from "@/types"

export type ArticleBatchBasePayload = Pick<
  ArticleGenerationState,
  | "promptKey"
  | "outputKind"
  | "modelProvider"
  | "model"
  | "coreQuestion"
  | "keywords"
  | "region"
  | "business"
  | "advantages"
  | "comparisonBrands"
  | "methodology"
  | "audience"
  | "audiencePersonaId"
  | "extraRequirements"
  | "videoScriptConfig"
> & {
  clientName: string
  brandName: string
  subjectType: AnalysisSubjectType
  subjectContext: string
  industry: string
  website: string
  knowledgeBase?: ClientKnowledgeBase
}

export interface StoredArticleBatchItem extends ArticleBatchItemRecord {
  jobId?: string
  requestId: string
  markdown?: string
  fallbackMarkdown?: string
  artifactPath?: string
  mediaRevision?: ArticleMediaRevision
  mediaArtifactPath?: string
  mediaFileName?: string
  lineage?: ArticleGenerationLineage
}

export interface StoredArticleBatch extends Omit<ArticleBatchRecord, "items"> {
  ownerUserId: string
  billingUserId?: string
  runtimeUserId?: string
  workspaceOwnerUserId?: string
  teamId?: string
  requestId: string
  inputDigest?: string
  cancelRequested?: boolean
  basePayload: ArticleBatchBasePayload
  items: StoredArticleBatchItem[]
}

type ArticleBatchGlobal = typeof globalThis & {
  __geoArticleBatchPool?: Pool
  __geoArticleBatchSchemaPromise?: Promise<unknown>
}

const globalState = globalThis as ArticleBatchGlobal
const BATCH_TTL_SECONDS = 60 * 60 * 24 * 30
export const ARTICLE_BATCH_PENDING_SET_KEY = "geo:article-batches:pending"
const mutationQueues = new Map<string, Promise<void>>()

const ARTICLE_BATCH_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS geo_article_batches_v1 (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (owner_user_id, request_id)
);
CREATE INDEX IF NOT EXISTS geo_article_batches_v1_owner_client_created_idx
  ON geo_article_batches_v1 (owner_user_id, client_id, created_at DESC);
`

function backend(): "postgres" | "kv" {
  const configured = String(process.env.ARTICLE_BATCH_STORE || "").trim().toLowerCase()
  if (configured === "kv") return "kv"
  if (configured === "postgres") return "postgres"
  return process.env.DATABASE_URL ? "postgres" : "kv"
}

function pool(): Pool {
  if (globalState.__geoArticleBatchPool) return globalState.__geoArticleBatchPool
  const connectionString = String(process.env.DATABASE_URL || "").trim()
  if (!connectionString) throw new Error("DATABASE_URL is required for article batch storage")
  globalState.__geoArticleBatchPool = new Pool({
    connectionString,
    max: Math.max(1, Math.min(6, Number(process.env.ARTICLE_BATCH_DB_POOL_MAX) || 3)),
    ssl: /^(1|true|yes|on)$/i.test(String(process.env.DATABASE_SSL || ""))
      ? { rejectUnauthorized: false }
      : undefined,
  })
  return globalState.__geoArticleBatchPool
}

async function ensureSchema(): Promise<void> {
  if (backend() !== "postgres") return
  if (!globalState.__geoArticleBatchSchemaPromise) {
    globalState.__geoArticleBatchSchemaPromise = pool().query(ARTICLE_BATCH_SCHEMA_SQL)
  }
  await globalState.__geoArticleBatchSchemaPromise
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 24)
}

const batchKey = (id: string) => `geo:article-batches:${id}`
const requestKey = (ownerUserId: string, requestId: string) =>
  `geo:article-batch-requests:${hash(ownerUserId)}:${requestId}`
const indexKey = (ownerUserId: string, clientId: string) =>
  `geo:article-batch-index:${hash(ownerUserId)}:${hash(clientId)}`

function cloneBatch(batch: StoredArticleBatch): StoredArticleBatch {
  return JSON.parse(JSON.stringify(batch)) as StoredArticleBatch
}

function normalizeStoredBatch(value: unknown): StoredArticleBatch | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const batch = value as StoredArticleBatch
  if (!batch.id || !batch.ownerUserId || !batch.clientId || !Array.isArray(batch.items)) return null
  return cloneBatch(batch)
}

function toPublicItem(item: StoredArticleBatchItem): ArticleBatchItemRecord {
  const hasDraft = hasArticleBatchDraft(item)
  const selection = resolveArticleQuestionSelection(item)
  return {
    id: item.id,
    position: item.position,
    topic: item.topic,
    brief: item.brief,
    questionId: item.questionId,
    materialId: item.materialId,
    questionSource: item.questionSource,
    intent: item.intent,
    category: item.category,
    keyword: item.keyword,
    decisionDimension: item.decisionDimension,
    contentAngle: item.contentAngle,
    geoOptimizationText: item.geoOptimizationText,
    matchedAdvantage: item.matchedAdvantage,
    subIntent: item.subIntent,
    queryStyle: item.queryStyle,
    methodKey: item.methodKey,
    outputKind: item.outputKind,
    methodologyCandidates: item.methodologyCandidates,
    platformCandidates: item.platformCandidates,
    targetPlatform: item.targetPlatform,
    articleFormat: item.articleFormat,
    brandLayout: item.brandLayout,
    titleStrategy: item.titleStrategy,
    knowledgeAssetIds: item.knowledgeAssetIds,
    methodologyVersion: item.methodologyVersion,
    methodologyTrace: item.methodologyTrace,
    generationId: item.generationId,
    connectivity: item.connectivity,
    qualityAudit: item.qualityAudit,
    qualityStatus: resolveArticleBatchQualityStatus(item),
    hasDraft,
    promptKey: item.promptKey,
    promptTitle: item.promptTitle,
    routeConfidence: item.routeConfidence,
    routeReason: item.routeReason,
    missingEvidence: item.missingEvidence,
    questionSelectionType: selection.type,
    questionSelectionConfidence: selection.confidence,
    questionSelectionReason: selection.reason,
    questionSelectionVersion: selection.version,
    status: item.status,
    progressPercent: item.progressPercent,
    stage: item.stage,
    title: item.title,
    fileName: item.fileName,
    error: item.error,
    attempt: item.attempt,
    similarityScore: item.similarityScore,
    hasMediaVersion: Boolean(item.mediaRevision?.markdown && item.mediaRevision.placements.length > 0),
    mediaImageCount: item.mediaRevision?.placements.length || 0,
    mediaUpdatedAt: item.mediaRevision?.updatedAt,
    generatedAt: item.generatedAt,
    updatedAt: item.updatedAt,
  }
}

export function toPublicArticleBatch(batch: StoredArticleBatch): ArticleBatchRecord {
  const publicItems = batch.items
    .slice()
    .sort((a, b) => a.position - b.position)
    .map(toPublicItem)
  const passedCount = publicItems.filter(item => item.qualityStatus === "passed").length
  const directRecommendationPassedCount = publicItems.filter(item => (
    item.qualityStatus === "passed"
    && isDirectRecommendationQuestionType(item.questionSelectionType)
  )).length
  const reviewRequiredCount = publicItems.filter(item => item.qualityStatus === "review_required").length
  return {
    id: batch.id,
    clientId: batch.clientId,
    mode: batch.mode || (batch.topicMode === "strategy" ? "strategy" : "standard"),
    promptKey: batch.promptKey,
    outputKind: batch.outputKind,
    promptTitle: batch.promptTitle,
    modelProvider: batch.modelProvider,
    model: batch.model,
    topicMode: batch.topicMode,
    similarityRetry: batch.similarityRetry,
    mixedPrompts: batch.mixedPrompts || batch.items.some(item => (
      Boolean(item.promptKey) && item.promptKey !== batch.promptKey
    )),
    requestedCount: batch.requestedCount,
    completedCount: batch.completedCount,
    passedCount,
    directRecommendationPassedCount,
    reviewRequiredCount,
    failedCount: batch.failedCount,
    cancelledCount: batch.cancelledCount,
    webCompletedCount: batch.items.filter(item => (
      item.status === "succeeded" && item.connectivity?.mode === "web"
    )).length,
    fallbackCompletedCount: batch.items.filter(item => (
      item.status === "succeeded" && item.connectivity?.mode === "standard_fallback"
    )).length,
    status: batch.status,
    stage: batch.stage,
    error: batch.error,
    createdAt: batch.createdAt,
    updatedAt: batch.updatedAt,
    finishedAt: batch.finishedAt,
    items: publicItems,
  }
}

async function savePostgres(batch: StoredArticleBatch): Promise<void> {
  await ensureSchema()
  await pool().query(
    `INSERT INTO geo_article_batches_v1
      (id, owner_user_id, client_id, request_id, data, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::timestamptz, $7::timestamptz)
     ON CONFLICT (id) DO UPDATE SET
       client_id = EXCLUDED.client_id,
       data = EXCLUDED.data,
       updated_at = EXCLUDED.updated_at`,
    [
      batch.id,
      batch.ownerUserId,
      batch.clientId,
      batch.requestId,
      postgresJson(batch),
      batch.createdAt,
      batch.updatedAt,
    ],
  )
}

async function saveKv(batch: StoredArticleBatch): Promise<void> {
  await kv.set(batchKey(batch.id), batch, { ex: BATCH_TTL_SECONDS })
  await kv.set(requestKey(batch.ownerUserId, batch.requestId), batch.id, { ex: BATCH_TTL_SECONDS })
  await kv.sadd(indexKey(batch.ownerUserId, batch.clientId), batch.id)
}

async function syncPendingIndex(batch: StoredArticleBatch): Promise<void> {
  try {
    if (["succeeded", "partial", "failed", "cancelled"].includes(batch.status)) {
      await kv.srem(ARTICLE_BATCH_PENDING_SET_KEY, batch.id)
    } else {
      await kv.sadd(ARTICLE_BATCH_PENDING_SET_KEY, batch.id)
    }
  } catch (error) {
    console.warn("[article-batches] pending queue sync failed", batch.id, error)
  }
}

export async function saveStoredArticleBatch(batch: StoredArticleBatch): Promise<void> {
  if (backend() === "postgres") await savePostgres(batch)
  else await saveKv(batch)
  await syncArticleBatchTask(batch)
  await syncPendingIndex(batch)
  if (["succeeded", "partial", "failed", "cancelled"].includes(batch.status)) {
    const ownerUserId = batch.workspaceOwnerUserId || batch.ownerUserId
    await saveSystemOutputRecord(ownerUserId, buildArticleBatchSystemOutputRecord({
      ownerUserId,
      actorUserId: batch.ownerUserId,
      clientName: batch.basePayload.clientName || batch.clientId,
      batch: toPublicArticleBatch(batch),
    })).catch(error => {
      console.warn("[article-batches] system output save failed", batch.id, error instanceof Error ? error.message : error)
    })
  }
}

async function getPostgres(id: string): Promise<StoredArticleBatch | null> {
  await ensureSchema()
  const result = await pool().query<{ data: unknown }>(
    "SELECT data FROM geo_article_batches_v1 WHERE id = $1 LIMIT 1",
    [id],
  )
  return normalizeStoredBatch(result.rows[0]?.data)
}

async function getKv(id: string): Promise<StoredArticleBatch | null> {
  return normalizeStoredBatch(await kv.get<StoredArticleBatch>(batchKey(id)))
}

export async function getStoredArticleBatch(id: string): Promise<StoredArticleBatch | null> {
  return backend() === "postgres" ? getPostgres(id) : getKv(id)
}

export async function getOwnedStoredArticleBatch(
  id: string,
  ownerUserId: string,
): Promise<StoredArticleBatch | null> {
  const batch = await getStoredArticleBatch(id)
  return batch?.ownerUserId === ownerUserId ? batch : null
}

export async function deleteOwnedStoredArticleBatch(
  id: string,
  ownerUserId: string,
): Promise<StoredArticleBatch | null> {
  if (backend() === "postgres") {
    await ensureSchema()
    const result = await pool().query<{ data: unknown }>(
      `DELETE FROM geo_article_batches_v1
       WHERE id = $1 AND owner_user_id = $2
       RETURNING data`,
      [id, ownerUserId],
    )
    const deleted = normalizeStoredBatch(result.rows[0]?.data)
    if (deleted) await kv.srem(ARTICLE_BATCH_PENDING_SET_KEY, deleted.id)
    return deleted
  }

  const batch = await getOwnedStoredArticleBatch(id, ownerUserId)
  if (!batch) return null
  await Promise.all([
    kv.del(batchKey(batch.id)),
    kv.del(requestKey(batch.ownerUserId, batch.requestId)),
    kv.srem(indexKey(batch.ownerUserId, batch.clientId), batch.id),
    kv.srem(ARTICLE_BATCH_PENDING_SET_KEY, batch.id),
  ])
  mutationQueues.delete(batch.id)
  return batch
}

export async function findStoredArticleBatchByRequest(
  ownerUserId: string,
  requestId: string,
): Promise<StoredArticleBatch | null> {
  if (backend() === "postgres") {
    await ensureSchema()
    const result = await pool().query<{ data: unknown }>(
      "SELECT data FROM geo_article_batches_v1 WHERE owner_user_id = $1 AND request_id = $2 LIMIT 1",
      [ownerUserId, requestId],
    )
    return normalizeStoredBatch(result.rows[0]?.data)
  }
  const id = await kv.get<string>(requestKey(ownerUserId, requestId))
  return id ? getKv(id) : null
}

export async function listOwnedStoredArticleBatches(
  ownerUserId: string,
  clientId: string,
  limit = 12,
): Promise<StoredArticleBatch[]> {
  const safeLimit = Math.max(1, Math.min(30, Math.floor(limit)))
  if (backend() === "postgres") {
    await ensureSchema()
    const result = await pool().query<{ data: unknown }>(
      `SELECT data FROM geo_article_batches_v1
       WHERE owner_user_id = $1 AND client_id = $2
       ORDER BY created_at DESC
       LIMIT $3`,
      [ownerUserId, clientId, safeLimit],
    )
    return result.rows
      .map(row => normalizeStoredBatch(row.data))
      .filter((batch): batch is StoredArticleBatch => Boolean(batch))
  }

  const key = indexKey(ownerUserId, clientId)
  const ids = await kv.smembers<string[]>(key)
  const loaded = await Promise.all(ids.map(id => getKv(id)))
  const missing = ids.filter((_, index) => !loaded[index])
  if (missing.length > 0) await kv.srem(key, ...missing)
  return loaded
    .filter((batch): batch is StoredArticleBatch => Boolean(batch?.ownerUserId === ownerUserId))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, safeLimit)
}

export async function mutateStoredArticleBatch<T>(
  id: string,
  mutate: (batch: StoredArticleBatch) => Promise<T> | T,
): Promise<{ batch: StoredArticleBatch; result: T } | null> {
  if (backend() === "postgres") {
    await ensureSchema()
    const db = await pool().connect()
    try {
      await db.query("BEGIN")
      const selected = await db.query<{ data: unknown }>(
        "SELECT data FROM geo_article_batches_v1 WHERE id = $1 FOR UPDATE",
        [id],
      )
      const batch = normalizeStoredBatch(selected.rows[0]?.data)
      if (!batch) {
        await db.query("ROLLBACK")
        return null
      }
      const result = await mutate(batch)
      batch.updatedAt = new Date().toISOString()
      await db.query(
        `UPDATE geo_article_batches_v1
         SET data = $2::jsonb, updated_at = $3::timestamptz
         WHERE id = $1`,
        [id, postgresJson(batch), batch.updatedAt],
      )
      await db.query("COMMIT")
      await syncArticleBatchTask(batch)
      await syncPendingIndex(batch)
      return { batch, result }
    } catch (error) {
      await db.query("ROLLBACK")
      throw error
    } finally {
      db.release()
    }
  }

  const previous = mutationQueues.get(id) || Promise.resolve()
  let release: () => void = () => undefined
  const current = new Promise<void>(resolve => {
    release = resolve
  })
  const queued = previous.catch(() => undefined).then(() => current)
  mutationQueues.set(id, queued)

  await previous.catch(() => undefined)
  try {
    const batch = await getStoredArticleBatch(id)
    if (!batch) return null
    const result = await mutate(batch)
    batch.updatedAt = new Date().toISOString()
    await saveStoredArticleBatch(batch)
    return { batch, result }
  } finally {
    release()
    if (mutationQueues.get(id) === queued) mutationQueues.delete(id)
  }
}

export function createStoredArticleBatchInput(args: {
  id: string
  ownerUserId: string
  billingUserId?: string
  runtimeUserId?: string
  workspaceOwnerUserId?: string
  teamId?: string
  clientId: string
  requestId: string
  inputDigest?: string
  promptKey: ArticlePromptKey
  promptTitle: string
  modelProvider: ArticleModelProviderKey
  model: string
  topicMode: StoredArticleBatch["topicMode"]
  similarityRetry: boolean
  mode?: StoredArticleBatch["mode"]
  mixedPrompts?: boolean
  basePayload: ArticleBatchBasePayload
  items: StoredArticleBatchItem[]
}): StoredArticleBatch {
  const now = new Date().toISOString()
  return {
    id: args.id,
    ownerUserId: args.ownerUserId,
    billingUserId: args.billingUserId,
    runtimeUserId: args.runtimeUserId,
    workspaceOwnerUserId: args.workspaceOwnerUserId,
    teamId: args.teamId,
    clientId: args.clientId,
    requestId: args.requestId,
    inputDigest: args.inputDigest,
    promptKey: args.promptKey,
    outputKind: args.basePayload.outputKind,
    promptTitle: args.promptTitle,
    modelProvider: args.modelProvider,
    model: args.model,
    topicMode: args.topicMode,
    similarityRetry: args.similarityRetry,
    mode: args.mode || (args.topicMode === "strategy" ? "strategy" : "standard"),
    mixedPrompts: args.mixedPrompts,
    requestedCount: args.items.length,
    completedCount: 0,
    passedCount: 0,
    reviewRequiredCount: 0,
    failedCount: 0,
    cancelledCount: 0,
    status: "preparing",
    stage: "正在创建独立文章任务",
    createdAt: now,
    updatedAt: now,
    basePayload: args.basePayload,
    items: args.items,
  }
}

export { ARTICLE_BATCH_SCHEMA_SQL }
