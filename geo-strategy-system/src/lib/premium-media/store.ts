import "server-only"
import builtinCatalog from "./builtin-catalog.json"
import { createHash, randomUUID } from "node:crypto"
import { paymentStorePool } from "@/lib/payment-store"
import { normalizeExecutionEvidenceUrl } from "@/lib/client-feedback/evidence-import"
import { ensurePremiumSchema, movePremiumQuota, withPremiumBrandTransaction } from "@/lib/premium/store"
import { ensureWorkspaceSchema, workspaceStoreBackend } from "@/lib/workspace-store"
import { linkPolicies, mediaKinds, stationTypes, turnarounds, type MediaCatalog, type MediaChannel, type MediaInbox, type MediaKind, type MediaState } from "./types"

type Scope = { ownerUserId: string; clientId: string }
export type { MediaKind, MediaState } from "./types"
export class MediaError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

const schema = `
  CREATE TABLE IF NOT EXISTS geo_premium_media_channels (
    id UUID PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('news','commercial')),
    name TEXT NOT NULL, hostname TEXT NOT NULL, active BOOLEAN NOT NULL DEFAULT true,
    created_by TEXT NOT NULL, UNIQUE(kind,name,hostname)
  );
  ALTER TABLE geo_premium_media_channels ADD COLUMN IF NOT EXISTS station TEXT
    CHECK (station IN ('news','industry','local'));
  ALTER TABLE geo_premium_media_channels ADD COLUMN IF NOT EXISTS catalog JSONB NOT NULL DEFAULT '{}'
    CHECK (jsonb_typeof(catalog) = 'object');
  CREATE TABLE IF NOT EXISTS geo_premium_media_orders (
    id UUID PRIMARY KEY, subscription_id UUID NOT NULL REFERENCES geo_premium_subscriptions(id),
    owner_user_id TEXT NOT NULL, client_id TEXT NOT NULL, request_key TEXT NOT NULL,
    input_hash TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(owner_user_id,client_id,request_key)
  );
  CREATE TABLE IF NOT EXISTS geo_premium_media_items (
    id UUID PRIMARY KEY, order_id UUID NOT NULL REFERENCES geo_premium_media_orders(id),
    channel_id UUID NOT NULL REFERENCES geo_premium_media_channels(id), state TEXT NOT NULL DEFAULT 'queued',
    supplier_ref TEXT NOT NULL DEFAULT '', receipt_url TEXT UNIQUE, note TEXT NOT NULL DEFAULT '',
    checked_by TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(order_id,channel_id),
    CHECK(state IN ('queued','submitted','unknown','published','rejected'))
  );
  CREATE INDEX IF NOT EXISTS geo_premium_media_owner_idx ON geo_premium_media_orders(owner_user_id,client_id,created_at DESC);
  CREATE INDEX IF NOT EXISTS geo_premium_media_item_queue_idx ON geo_premium_media_items(state,updated_at);
  ALTER TABLE geo_premium_media_orders ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS accepted_by TEXT;
  CREATE INDEX IF NOT EXISTS geo_premium_media_pending_idx ON geo_premium_media_orders(created_at DESC,id DESC)
    WHERE accepted_at IS NULL;
  UPDATE geo_premium_media_orders o SET accepted_at=first_receipt.registered_at
    FROM (SELECT i.order_id,min(i.updated_at) AS registered_at
          FROM geo_premium_media_items i JOIN geo_premium_media_orders p ON p.id=i.order_id
          WHERE p.accepted_at IS NULL AND i.state<>'queued' GROUP BY i.order_id) first_receipt
    WHERE o.id=first_receipt.order_id AND o.accepted_at IS NULL;
`

let ready: Promise<void> | undefined
async function ensureMedia() {
  await ensurePremiumSchema()
  ready ??= paymentStorePool().query("SELECT pg_advisory_xact_lock(156899031); " + schema)
    .then(async () => {
      // Seed missing rows once per process. Never reactivate disabled channels or
      // replace an operator's edits, and never touch orders or customer quotas.
      await paymentStorePool().query(`
        INSERT INTO geo_premium_media_channels(id,kind,name,hostname,created_by,station,catalog)
        SELECT id::uuid,kind,name,hostname,$2,station,catalog
        FROM jsonb_to_recordset($1::jsonb)
          AS c(id text,kind text,name text,hostname text,station text,catalog jsonb)
        ON CONFLICT DO NOTHING`, [JSON.stringify(builtinCatalog.channels), "builtin:" + builtinCatalog.version])
    }).catch(error => { ready = undefined; throw error })
  await ready
}

function clean(value: unknown, limit: number, name: string) {
  if (typeof value !== "string" || !value.trim() || value.length > limit) throw new MediaError(`${name}无效`)
  return value.trim()
}
function kind(value: unknown): MediaKind {
  if (value !== "news" && value !== "commercial") throw new MediaError("渠道类型无效")
  return value
}
function uuid(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value)) throw new MediaError("编号无效")
  return value.toLowerCase()
}
function hash(value: unknown) { return createHash("sha256").update(JSON.stringify(value)).digest("hex") }

type ChannelInput = { kind: unknown; name: unknown; hostname: unknown; station?: unknown } & {
  [K in keyof MediaCatalog]?: unknown
}
type ChannelRow = Omit<MediaChannel, keyof MediaCatalog> & { catalog: Partial<MediaCatalog> }

function channelCatalog(input: ChannelInput): Partial<MediaCatalog> {
  const catalog: Partial<MediaCatalog> = {}
  for (const [key, label, limit] of [["category", "频道行业", 40], ["region", "地区", 40], ["notes", "投稿说明", 2000]] as const) {
    const value = input[key]
    if (value === undefined) continue
    if (value !== null && (typeof value !== "string" || value.trim().length > limit)) throw new MediaError(`${label}无效`)
    catalog[key] = value?.trim() || null
  }
  if (input.iconPath !== undefined) {
    if (input.iconPath !== null && (typeof input.iconPath !== "string" || !/^\/media\/channels\/[a-f0-9]{20}\.(?:png|jpg|gif|webp|ico)$/.test(input.iconPath))) throw new MediaError("媒体图标无效")
    catalog.iconPath = input.iconPath
  }
  if (input.sampleUrl !== undefined) {
    if (input.sampleUrl !== null && (typeof input.sampleUrl !== "string" || !normalizeExecutionEvidenceUrl(input.sampleUrl))) throw new MediaError("案例链接无效")
    catalog.sampleUrl = input.sampleUrl === null ? null : normalizeExecutionEvidenceUrl(input.sampleUrl as string)
  }
  if (input.isGeo !== undefined) {
    if (typeof input.isGeo !== "boolean") throw new MediaError("GEO 栏目设置无效")
    catalog.isGeo = input.isGeo
  }
  if (input.linkPolicy !== undefined) {
    if (typeof input.linkPolicy !== "string" || !Object.hasOwn(linkPolicies, input.linkPolicy)) throw new MediaError("链接政策无效")
    catalog.linkPolicy = input.linkPolicy as MediaCatalog["linkPolicy"]
  }
  if (input.turnaround !== undefined) {
    if (typeof input.turnaround !== "string" || !Object.hasOwn(turnarounds, input.turnaround)) throw new MediaError("出稿时效无效")
    catalog.turnaround = input.turnaround as MediaCatalog["turnaround"]
  }
  if (input.weekend !== undefined) {
    if (input.weekend !== null && typeof input.weekend !== "boolean") throw new MediaError("周末发布设置无效")
    catalog.weekend = input.weekend
  }
  return catalog
}

function channelFromRow(row: ChannelRow): MediaChannel {
  const catalog = row.catalog || {}
  return {
    id: row.id, kind: row.kind, name: row.name, hostname: row.hostname, station: row.station,
    category: catalog.category ?? null, region: catalog.region ?? null,
    iconPath: catalog.iconPath ?? null, sampleUrl: catalog.sampleUrl ?? null, isGeo: catalog.isGeo === true,
    linkPolicy: catalog.linkPolicy ?? "unknown", turnaround: catalog.turnaround ?? "unknown",
    weekend: catalog.weekend ?? null, notes: catalog.notes ?? null,
  }
}

export async function addMediaChannel(input: ChannelInput, adminId: string): Promise<MediaChannel> {
  const name = clean(input.name, 100, "栏目名称")
  const hostname = clean(input.hostname, 240, "渠道域名").toLowerCase()
  if (!/^(?:[a-z\d-]+\.)+[a-z\d-]+$/.test(hostname) || !normalizeExecutionEvidenceUrl(`https://${hostname}/article`)) throw new MediaError("请填写公开的渠道域名")
  const station = input.station === "" || input.station == null ? null : input.station
  if (station !== null && (typeof station !== "string" || !Object.hasOwn(stationTypes, station))) throw new MediaError("分站类别无效")
  const catalog = channelCatalog(input)
  await ensureMedia()
  const { rows } = await paymentStorePool().query<ChannelRow>(
    `INSERT INTO geo_premium_media_channels(id,kind,name,hostname,created_by,station,catalog) VALUES($1,$2,$3,$4,$5,$6,$8::jsonb)
     ON CONFLICT(kind,name,hostname) DO UPDATE SET active=true,
       station=CASE WHEN $7 THEN EXCLUDED.station ELSE geo_premium_media_channels.station END,
       catalog=geo_premium_media_channels.catalog || EXCLUDED.catalog
     RETURNING id,kind,name,hostname,station,catalog`,
    [randomUUID(), kind(input.kind), name, hostname, adminId, station, input.station !== undefined, JSON.stringify(catalog)])
  return channelFromRow(rows[0])
}

export async function listMediaChannels(): Promise<MediaChannel[]> {
  await ensureMedia()
  const { rows } = await paymentStorePool().query<ChannelRow>("SELECT id,kind,name,hostname,station,catalog FROM geo_premium_media_channels WHERE active ORDER BY kind,name")
  return rows.map(channelFromRow)
}

export async function placeMediaOrder(scope: Scope, input: {
  requestKey?: unknown; subscriptionId?: unknown; kind: unknown; title: unknown; body: unknown; channelIds: unknown
}) {
  const type = kind(input.kind)
  const title = clean(input.title, 180, "标题")
  const body = clean(input.body, 60000, "定稿")
  if (!Array.isArray(input.channelIds) || !input.channelIds.length || input.channelIds.length > mediaKinds[type].limit) {
    throw new MediaError(`每批请选择 1–${mediaKinds[type].limit} 个${mediaKinds[type].label}栏目`)
  }
  const channels = input.channelIds.map(uuid).sort()
  if (new Set(channels).size !== channels.length) throw new MediaError("同一栏目不能重复选择")
  const inputHash = hash([type,title,body,channels])
  const term = input.subscriptionId === undefined ? null : uuid(input.subscriptionId)
  // The customer's confirmed snapshot has the same key after a timeout, reload or second click.
  const requestKey = term && input.requestKey === undefined
    ? hash([term, inputHash]) : clean(input.requestKey, 128, "请求编号")
  await ensureMedia()
  return withPremiumBrandTransaction(scope, async db => {
    const { rows: [old] } = await db.query("SELECT id,input_hash FROM geo_premium_media_orders WHERE owner_user_id=$1 AND client_id=$2 AND request_key=$3", [scope.ownerUserId,scope.clientId,requestKey])
    if (old) {
      if (old.input_hash !== inputHash) throw new MediaError("请求编号已用于不同订单",409)
      return { orderId: String(old.id), created: false }
    }
    const { rows: [sub] } = await db.query(`SELECT id FROM geo_premium_subscriptions WHERE owner_user_id=$1 AND client_id=$2 AND started_at<=now()
      AND (expires_at IS NULL OR expires_at>now()) ORDER BY started_at DESC LIMIT 1 FOR UPDATE`, [scope.ownerUserId,scope.clientId])
    if (!sub) throw new MediaError("高级版未开通或已到期",403)
    if (term && sub.id !== term) throw new MediaError("套餐已换期，请刷新并重新确认本期额度",409)
    const targets = await db.query("SELECT id FROM geo_premium_media_channels WHERE kind=$1 AND active AND id=ANY($2::uuid[]) FOR SHARE", [type,channels])
    if (targets.rowCount !== channels.length) throw new MediaError("选择的渠道已变化，请刷新后再下单",409)
    await movePremiumQuota(db,{subscriptionId: sub.id,resource:type,transition:"reserve",amount:channels.length})
    const orderId = randomUUID()
    await db.query(`INSERT INTO geo_premium_media_orders(id,subscription_id,owner_user_id,client_id,request_key,input_hash,kind,title,body)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[orderId,sub.id,scope.ownerUserId,scope.clientId,requestKey,inputHash,type,title,body])
    await db.query("INSERT INTO geo_premium_media_items(id,order_id,channel_id) SELECT item,$1,target FROM unnest($2::uuid[],$3::uuid[]) AS t(item,target)",
      [orderId,channels.map(()=>randomUUID()),channels])
    return {orderId,created:true}
  })
}

type ReceiptInput = { itemId: unknown; state: unknown; supplierRef?: unknown; url?: unknown; note?: unknown; verified?: unknown; expectedState?: unknown }

// The committed order itself is the notification. Only acceptance removes it from the inbox.
export async function getMediaInbox(): Promise<MediaInbox> {
  if (workspaceStoreBackend() !== "postgres") return { pendingCount: 0, latest: null }
  await ensureMedia()
  const { rows: [row] } = await paymentStorePool().query(
    `SELECT id,title,kind,(count(*) OVER())::int AS total FROM geo_premium_media_orders
     WHERE accepted_at IS NULL ORDER BY created_at DESC,id DESC LIMIT 1`)
  return row ? { pendingCount: row.total, latest: { id: row.id, title: row.title, kind: row.kind } }
    : { pendingCount: 0, latest: null }
}

export async function acceptMediaOrder(orderId: unknown, adminId: string) {
  const id = uuid(orderId)
  await ensureMedia()
  const db = paymentStorePool()
  const changed = await db.query(`UPDATE geo_premium_media_orders SET accepted_at=now(),accepted_by=$2
    WHERE id=$1 AND accepted_at IS NULL`, [id, adminId])
  if (changed.rowCount) return { orderId: id, changed: true, mine: true }
  const { rows: [old] } = await db.query("SELECT accepted_by FROM geo_premium_media_orders WHERE id=$1", [id])
  if (!old) throw new MediaError("订单不存在",404)
  return { orderId: id, changed: false, mine: old.accepted_by === adminId }
}

export async function listMediaOrders(scope: Scope | { admin: true }, before?: string, pendingOnly = false) {
  await Promise.all([ensureMedia(), ensureWorkspaceSchema()])
  const owner = "ownerUserId" in scope ? scope : null
  return (await paymentStorePool().query<{
    id: string; title: string; kind: MediaKind; createdAt: Date; count: number; published: number; held: number; accepted: boolean; brandName: string
  }>(`SELECT o.id,o.title,o.kind,o.created_at AS "createdAt", count(i.id)::int AS count,
    o.accepted_at IS NOT NULL AS accepted, COALESCE(NULLIF(w.core->>'name',''),o.client_id) AS "brandName",
    count(i.id) FILTER(WHERE i.state='published')::int AS published,
    count(i.id) FILTER(WHERE i.state NOT IN('published','rejected'))::int AS held
    FROM geo_premium_media_orders o JOIN geo_premium_media_items i ON i.order_id=o.id
    LEFT JOIN geo_workspace_clients w ON w.user_id=o.owner_user_id AND w.id=o.client_id
    WHERE ($1::text IS NULL OR (o.owner_user_id=$1 AND o.client_id=$2))
    AND (NOT $4::boolean OR o.accepted_at IS NULL)
    AND ($3::uuid IS NULL OR (o.created_at,o.id)<(SELECT a.created_at,a.id FROM geo_premium_media_orders a WHERE a.id=$3
      AND ($1::text IS NULL OR (a.owner_user_id=$1 AND a.client_id=$2))))
    GROUP BY o.id,w.core->>'name' ORDER BY o.created_at DESC,o.id DESC LIMIT 30`, [owner?.ownerUserId ?? null,owner?.clientId ?? null,before ? uuid(before) : null,pendingOnly])).rows
}

export async function findMediaOrderByRequest(scope: Scope, requestKey: string): Promise<string | null> {
  await ensureMedia()
  const result = await paymentStorePool().query<{id:string}>(
    "SELECT id FROM geo_premium_media_orders WHERE owner_user_id=$1 AND client_id=$2 AND request_key=$3 LIMIT 1",
    [scope.ownerUserId,scope.clientId,requestKey])
  return result.rows[0]?.id || null
}

export async function getMediaOrder(scope: Scope | { admin: true }, id: string) {
  await Promise.all([ensureMedia(), ensureWorkspaceSchema()])
  const owner = "ownerUserId" in scope ? scope : null
  const db = paymentStorePool()
  const { rows:[order] } = await db.query<{
    id:string; title:string; body:string; kind:MediaKind; accepted:boolean; acceptedBy?:string|null; brandName:string
  }>(
    `SELECT o.id,o.title,o.body,o.kind,o.accepted_at IS NOT NULL AS accepted,
       COALESCE(NULLIF(w.core->>'name',''),o.client_id) AS "brandName" ${owner ? "" : ',o.accepted_by AS "acceptedBy"'}
     FROM geo_premium_media_orders o LEFT JOIN geo_workspace_clients w ON w.user_id=o.owner_user_id AND w.id=o.client_id
     WHERE o.id=$1 AND ($2::text IS NULL OR (o.owner_user_id=$2 AND o.client_id=$3))`,
    [uuid(id), owner?.ownerUserId ?? null, owner?.clientId ?? null])
  if (!order) throw new MediaError("订单不存在",404)
  const receiptFields = owner
    ? `CASE WHEN i.state<>'rejected' THEN '' WHEN i.supplier_ref='' THEN i.note
       ELSE replace(i.note,i.supplier_ref,'（已隐藏）') END AS note`
    : "i.note,i.supplier_ref AS ref"
  const items = await db.query<{id:string;name:string;hostname:string;iconPath:string|null;state:MediaState;url:string|null;note:string;ref?:string}>(
    `SELECT i.id,c.name,c.hostname,c.catalog->>'iconPath' AS "iconPath",i.state,i.receipt_url AS url,${receiptFields}
     FROM geo_premium_media_items i JOIN geo_premium_media_channels c ON c.id=i.channel_id WHERE order_id=$1 ORDER BY c.name,i.id`, [id])
  return {...order,items:items.rows}
}

export async function recordMediaReceipt(input: ReceiptInput, adminId: string) {
  const id = uuid(input.itemId)
  const state = input.state
  if (state !== "submitted" && state !== "published" && state !== "rejected" && state !== "unknown") throw new MediaError("回执状态无效")
  const url = state === "published" ? normalizeExecutionEvidenceUrl(clean(input.url,1000,"文章链接")) : null
  if (state === "published" && (!url || input.verified !== true)) throw new MediaError("请核对公开文章、目标栏目和定稿并确认")
  const ref = input.supplierRef ? clean(input.supplierRef,200,"渠道单号") : ""
  const note = input.note ? clean(input.note,500,"备注") : ""
  if ((state === "submitted" || state === "unknown") && !ref) throw new MediaError("请填写用于对账的原渠道单号")
  if (state === "rejected" && (!note || input.verified !== true)) throw new MediaError("请确认未见刊并填写退稿依据")
  await ensureMedia()
  const pool = paymentStorePool()
  const { rows: [scope] } = await pool.query(`SELECT o.owner_user_id AS "ownerUserId",o.client_id AS "clientId" FROM geo_premium_media_items i
    JOIN geo_premium_media_orders o ON o.id=i.order_id WHERE i.id=$1`,[id])
  if (!scope) throw new MediaError("订单项不存在",404)
  return withPremiumBrandTransaction({ownerUserId:scope.ownerUserId,clientId:scope.clientId}, async db => {
    const { rows: [item] } = await db.query(`SELECT i.*,o.subscription_id,o.kind,c.hostname,s.expires_at FROM geo_premium_media_items i
      JOIN geo_premium_media_orders o ON o.id=i.order_id JOIN geo_premium_media_channels c ON c.id=i.channel_id
      JOIN geo_premium_subscriptions s ON s.id=o.subscription_id WHERE i.id=$1 FOR UPDATE OF i`,[id])
    if (item.state === "published" || item.state === "rejected") {
      if (item.state === state && item.receipt_url === url) return { id, state, changed:false }
      throw new MediaError("已结算项无法覆盖，请核对原回执",409)
    }
    if (item.state === "queued" && state !== "submitted" && state !== "rejected") throw new MediaError("请先登记渠道单号及提交状态",409)
    if (item.state === "queued" && state === "submitted" && item.expires_at && new Date(item.expires_at) <= new Date()) throw new MediaError("原期已过期，未提交项应释放",409)
    if (item.supplier_ref && ref && item.supplier_ref !== ref) throw new MediaError("原渠道单号不一致",409)
    if (item.state === state && item.note === note && (!ref || item.supplier_ref === ref)) return {id,state,changed:false}
    if (input.expectedState !== undefined && input.expectedState !== item.state) throw new MediaError("此项状态已经更新，请刷新后核对",409)
    if (url) {
      const host = new URL(url).hostname
      if (host !== item.hostname && !host.endsWith("." + item.hostname)) throw new MediaError("文章链接与约定媒体域名不符")
      if (new URL(url).pathname === "/" && !new URL(url).search) throw new MediaError("请填写具体文章页")
    }
    if (state === "published" || state === "rejected") {
      await movePremiumQuota(db,{subscriptionId:item.subscription_id,resource:item.kind,transition:state === "published" ? "settle" : "release",amount:1})
    }
    try {
      await db.query(`UPDATE geo_premium_media_items SET state=$2,receipt_url=$3,supplier_ref=COALESCE(NULLIF($4,''),supplier_ref),
        note=$5,checked_by=$6,updated_at=now() WHERE id=$1`,[id,state,url,ref,note,adminId])
    } catch (error) {
      if ((error as {code?: string}).code === "23505") throw new MediaError("该文章链接已经用于其他订单项",409)
      throw error
    }
    // Older API clients recorded the first receipt directly. This is also an acceptance.
    await db.query("UPDATE geo_premium_media_orders SET accepted_at=now(),accepted_by=$2 WHERE id=$1 AND accepted_at IS NULL",
      [item.order_id,adminId])
    return {id,state,changed:true}
  })
}
