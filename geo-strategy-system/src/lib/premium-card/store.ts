import "server-only"
import { randomUUID } from "node:crypto"
import type { PoolClient } from "pg"
import { paymentStorePool } from "@/lib/payment-store"
import { ensurePremiumSchema, getPremiumSubscription, withPremiumBrandTransaction, type PremiumScope } from "@/lib/premium/store"
import { materialCatalog, PublicSiteError } from "@/lib/premium-public/sites"
import { selectKnowledgeAssets } from "@/lib/client-knowledge-base"
import { resourceKinds, type CardSettings, type FileInfo, type FileKind, type ManageView, type OfficeJob, type PublicCard, type PublicFile } from "./types"

export const newId = () => randomUUID().replaceAll("-", "")
export const idOk = (x: unknown): x is string => typeof x === "string" && /^[a-f0-9]{32}$/.test(x)
export const requestOk = (x: unknown): x is string => typeof x === "string" && /^[a-zA-Z0-9_-]{8,120}$/.test(x)
export function fail(status: number, message: string): never { throw new PublicSiteError(status, message) }
export function field(x: unknown, max: number, optional = false): string {
  if (typeof x !== "string" || (!optional && !x.trim()) || x.length > max || /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(x)) fail(400, "文字字段为空、过长或格式无效。")
  return x.trim()
}
let schema: Promise<void> | undefined
export function cardSchema() {
  return schema ??= ensurePremiumSchema().then(() => paymentStorePool().query(`
    SELECT pg_advisory_xact_lock(hashtext('geo_employee_card_v1'));
    CREATE TABLE IF NOT EXISTS geo_employee_card (
      id text PRIMARY KEY, owner_user_id text NOT NULL, client_id text NOT NULL,
      revision int NOT NULL, profile jsonb NOT NULL);
    CREATE INDEX IF NOT EXISTS geo_employee_card_owner ON geo_employee_card(owner_user_id,client_id);
    CREATE TABLE IF NOT EXISTS geo_employee_file (
      id text PRIMARY KEY, owner_user_id text NOT NULL, client_id text NOT NULL, kind text NOT NULL,
      title text NOT NULL, mime text NOT NULL, bytes int NOT NULL, seconds double precision, body bytea NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(), CHECK (bytes=octet_length(body) AND bytes>0));
    CREATE INDEX IF NOT EXISTS geo_employee_file_owner ON geo_employee_file(owner_user_id,client_id);
    CREATE TABLE IF NOT EXISTS geo_employee_upload_part (
      owner_user_id text NOT NULL, client_id text NOT NULL, upload_id text NOT NULL, n int NOT NULL, body bytea NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(owner_user_id,client_id,upload_id,n));
    CREATE INDEX IF NOT EXISTS geo_employee_upload_expiry ON geo_employee_upload_part(created_at);
    CREATE TABLE IF NOT EXISTS geo_employee_run (
      id uuid PRIMARY KEY REFERENCES geo_premium_operations(id), input jsonb NOT NULL, stage jsonb NOT NULL DEFAULT '{}',
      phase text NOT NULL DEFAULT '等待处理', lease text, lease_until timestamptz, artifact_id text REFERENCES geo_employee_file(id),
      speech bytea);
  `)).then(() => undefined).catch(e => { schema = undefined; throw e })
}
const where = "owner_user_id=$1 AND client_id=$2"
export const scoped = (scope: PremiumScope) => [scope.ownerUserId, scope.clientId]
export class StorageFullError extends PublicSiteError {
  constructor(){super(507,"品牌文件与语音空间已满，请清理已上传素材或联系运营扩容。")}
}
export function storageLimit() {
  const n=Number(process.env.PREMIUM_BRAND_STORAGE_BYTES)
  return Number.isSafeInteger(n)&&n>=100_000_000?n:5_000_000_000
}
export async function storageUsage(db:Pick<PoolClient,"query">,scope:PremiumScope) {
  const {rows:[r]}=await db.query(`SELECT
    COALESCE((SELECT SUM(bytes) FROM geo_employee_file WHERE owner_user_id=$1 AND client_id=$2),0)::bigint +
    COALESCE((SELECT SUM(octet_length(r.speech)) FROM geo_employee_run r JOIN geo_premium_operations o ON o.id=r.id
      WHERE o.owner_user_id=$1 AND o.client_id=$2),0)::bigint AS used`,scoped(scope))
  return {used:Number(r.used),limit:storageLimit()}
}
export async function assertStorage(db:PoolClient,scope:PremiumScope,additional:number) {
  const s=await storageUsage(db,scope)
  if(s.used+additional>s.limit)throw new StorageFullError()
}
const fileCols = "id,kind,title,mime,bytes,seconds"
export async function manager(scope: PremiumScope) {
  const [sub, kb] = await Promise.all([getPremiumSubscription(scope), materialCatalog(scope), cardSchema()])
  if (!kb || sub?.status !== "active") fail(403, "请使用已开通该品牌高级版的主账号。")
  return kb
}
function settings(row: { id: string; revision: number; profile: Omit<CardSettings, "id" | "revision"> }): CardSettings {
  return { ...row.profile, id: row.id, revision: row.revision }
}
export async function manageView(scope: PremiumScope): Promise<ManageView> {
  const kb = await manager(scope)
  const db = paymentStorePool(), s = scoped(scope)
  const [cards, files, jobs, uploads, storage] = await Promise.all([
    db.query(`SELECT id,revision,profile FROM geo_employee_card WHERE ${where} ORDER BY profile->>'name',id`, s),
    db.query<FileInfo>(`SELECT ${fileCols} FROM geo_employee_file WHERE ${where} ORDER BY created_at DESC`, s),
    db.query<OfficeJob & { createdAt: string }>(`SELECT o.id,o.request_id AS "requestId", r.input->>'kind' AS kind,r.input->>'title' AS title,
      o.status,r.phase,o.created_at AS "createdAt",r.artifact_id AS "fileId" FROM geo_employee_run r JOIN geo_premium_operations o ON o.id=r.id
      WHERE o.owner_user_id=$1 AND o.client_id=$2 AND o.action IN ('employee_meeting','employee_presentation') ORDER BY o.created_at DESC LIMIT 100`, s),
    db.query<{id:string;bytes:number}>(`SELECT upload_id AS id,sum(octet_length(body))::int AS bytes FROM geo_employee_upload_part WHERE ${where} GROUP BY upload_id`,s),
    storageUsage(db,scope),
  ])
  return { cards: cards.rows.map(settings), files: files.rows, jobs: jobs.rows.map(j => ({ ...j, createdAt: new Date(j.createdAt).toISOString() })), sources: [...kb.options.values()], uploads: uploads.rows, storage }
}
export async function saveCard(scope: PremiumScope, body: Record<string, unknown>) {
  const kb = await manager(scope)
  if (Object.keys(body).some(k => !["id","revision","enabled","name","role","greeting","contact","sources","files"].includes(k))
    || (body.id != null && !idOk(body.id)) || !Number.isSafeInteger(body.revision) || Number(body.revision) < 0
    || (body.id == null) !== (body.revision === 0) || typeof body.enabled !== "boolean"
    || !Array.isArray(body.sources) || body.sources.length > 100 || !Array.isArray(body.files)
    || body.files.length > 100 || !body.files.every(idOk) || new Set(body.files).size !== body.files.length) fail(400, "请检查名片设置和勾选的资料。")
  const seen = new Set<string>()
  const sources = body.sources.map(ref => {
    const o = kb.options.get(ref?.assetId)
    if (!o || ref.version !== o.version || seen.has(o.assetId)) fail(409, "知识资料已变更，请重新选择当前版本。")
    seen.add(o.assetId)
    return { assetId: o.assetId, version: o.version }
  })
  const files = body.files as string[]
  const profile = { enabled: body.enabled, name: field(body.name, 64), role: field(body.role, 100), greeting: field(body.greeting, 250, true),
    contact: field(body.contact, 160, !body.enabled), sources, files }
  const id = body.id || newId()
  await withPremiumBrandTransaction(scope, async db => {
    const assets = await db.query(`SELECT id FROM geo_employee_file WHERE ${where} AND id=ANY($3::text[]) AND kind=ANY($4::text[])`,
      [...scoped(scope), files, Object.keys(resourceKinds)])
    if (assets.rowCount !== files.length) fail(400, "只能公开本品牌的对外素材；原始会议及复盘始终私有。")
    if (!body.id) await db.query("INSERT INTO geo_employee_card(owner_user_id,client_id,id,revision,profile) VALUES($1,$2,$3,1,$4)", [...scoped(scope), id, profile])
    else if (!(await db.query(`UPDATE geo_employee_card SET profile=$4,revision=revision+1 WHERE ${where} AND id=$3 AND revision=$5`,
      [...scoped(scope), id, profile, body.revision])).rowCount) fail(409, "这张名片已变更或不存在，请重新载入。")
  })
  return { id }
}
export async function openCard(id: string) {
  if (!idOk(id)) return null
  await cardSchema()
  const { rows: [row] } = await paymentStorePool().query("SELECT * FROM geo_employee_card WHERE id=$1 AND profile->>'enabled'='true'", [id])
  if (!row) return null
  const scope: PremiumScope = { ownerUserId: row.owner_user_id, clientId: row.client_id }
  const [sub, kb] = await Promise.all([getPremiumSubscription(scope), materialCatalog(scope)])
  if (sub?.status !== "active" || !kb) return null
  const card = settings(row)
  const {rows: files} = await paymentStorePool().query<PublicFile>(`SELECT id,kind,title,mime FROM geo_employee_file WHERE ${where} AND
    id=ANY($3::text[]) AND kind=ANY($4::text[]) ORDER BY array_position($3::text[],id)`, [...scoped(scope), card.files, Object.keys(resourceKinds)])
  const allowed = new Map(card.sources.flatMap(ref => {
    const source = kb.options.get(ref.assetId)
    return source?.version === ref.version ? [[ref.assetId, source] as const] : []
  }))
  const view: PublicCard = { id, name: card.name, role: card.role, contact: card.contact, greeting: card.greeting, files }
  return { scope, view, allowed, revision: card.revision, versions: kb.versions, retrieve(question: string) {
    return selectKnowledgeAssets({ knowledgeBase: { ...kb.kb, assets: kb.kb.assets.filter(a => allowed.has(a.id)) }, query: question, limit: 5 })
      .map(a => allowed.get(a.id)!)
  } }
}
export type OpenCard = NonNullable<Awaited<ReturnType<typeof openCard>>>
export async function requireCard(id: string) { return await openCard(id) ?? fail(404, "此名片尚未开放。") }
export async function getFile(scope: PremiumScope, id: string, body = false) {
  if (!idOk(id)) fail(404, "文件不存在。")
  const { rows: [f] } = await paymentStorePool().query<FileInfo & { body?: Buffer }>(`SELECT ${fileCols}${body ? ",body" : ""} FROM geo_employee_file WHERE ${where} AND id=$3`, [...scoped(scope), id])
  if (!f) fail(404, "文件不存在。")
  return f
}
export async function putFile(db: PoolClient, scope: PremiumScope, f: {id: string; title: string; kind: FileKind; mime: string; body: Buffer; seconds?: number}) {
  await assertStorage(db,scope,f.body.length)
  await db.query(`INSERT INTO geo_employee_file(owner_user_id,client_id,id,kind,title,mime,bytes,seconds,body) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [...scoped(scope),f.id,f.kind,f.title,f.mime,f.body.byteLength,f.seconds ?? null,f.body])
}
export async function removeFile(scope:PremiumScope,id:string) {
  if(!idOk(id))fail(404,"文件不存在。")
  await withPremiumBrandTransaction(scope,async db=>{
    const s=scoped(scope)
    const protectedFile=await db.query(`SELECT r.id FROM geo_employee_run r JOIN geo_premium_operations o ON o.id=r.id
      WHERE o.owner_user_id=$1 AND o.client_id=$2 AND
      (r.artifact_id=$3 OR (o.status='reserved' AND r.input->>'recordingId'=$3)) LIMIT 1`,[...s,id])
    if(protectedFile.rowCount)fail(409,"这份资料用于正在处理的会议或已交付成品，请保留以便取回。")
    await db.query(`UPDATE geo_employee_card SET profile=jsonb_set(profile,'{files}',(profile->'files')-$3::text),revision=revision+1
      WHERE owner_user_id=$1 AND client_id=$2 AND profile->'files' ? $3`,[...s,id])
    const gone=await db.query("DELETE FROM geo_employee_file WHERE owner_user_id=$1 AND client_id=$2 AND id=$3",[...s,id])
    if(!gone.rowCount)fail(404,"文件不存在。")
  })
}
