import "server-only"
import { createHash } from "node:crypto"
import { kv } from "@/lib/kv"
import { acquireDistributedConcurrency } from "@/lib/distributed-concurrency"
import type { ImageTextItem } from "@/types/image-text-production"

export interface StoredImageTextItem extends ImageTextItem {
  dataOwnerUserId: string
  createdByUserId: string
  billingUserId: string
  requestId: string
  inputDigest: string
  imageActors: Record<string, { userId: string; billingUserId: string }>
}
const key = (id: string) => `geo:image-text:item:${id}`
const index = (owner: string, client: string) => `geo:image-text:index:${owner}:${client}`
export const imageTextDigest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex")
export const imageTextItemId = (actor: string, requestId: string) => `iti_${imageTextDigest([actor, requestId]).slice(0, 32)}`
export async function getImageTextItem(id: string): Promise<StoredImageTextItem | null> {
  return /^iti_[a-f0-9]{32}$/.test(id) ? kv.get<StoredImageTextItem>(key(id)) : null
}
export async function saveImageTextItem(item: StoredImageTextItem): Promise<void> {
  await kv.set(key(item.id), item)
  await kv.sadd(index(item.dataOwnerUserId, item.clientId), item.id)
}
export function publicImageTextItem(item: StoredImageTextItem): ImageTextItem {
  const { dataOwnerUserId, createdByUserId, billingUserId, requestId, inputDigest, imageActors, ...rest } = item
  void dataOwnerUserId; void createdByUserId; void billingUserId; void requestId; void inputDigest; void imageActors
  return rest
}
export async function imageTextLock(id: string, scope = "write", seconds = 60) {
  return acquireDistributedConcurrency({ scope: `image-text:${scope}:${id}`, limit: 1, waitTimeoutMs: 10_000,
    leaseSeconds: seconds, label: "图文保存" })
}
export async function patchImageTextItem(id: string, update: (item: StoredImageTextItem) => Partial<StoredImageTextItem>): Promise<StoredImageTextItem> {
  const release = await imageTextLock(id)
  try {
    const item = await getImageTextItem(id)
    if (!item) throw new Error("图文不存在")
    const next = { ...item, ...update(item), updatedAt: new Date().toISOString() }
    await saveImageTextItem(next)
    return next
  } finally { await release() }
}
export async function listImageTextItems(owner: string, clientId: string): Promise<StoredImageTextItem[]> {
  const ids = await kv.smembers<string[]>(index(owner, clientId))
  const items = await Promise.all((ids || []).map(getImageTextItem))
  return items.filter((item): item is StoredImageTextItem => Boolean(item))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 100)
}
