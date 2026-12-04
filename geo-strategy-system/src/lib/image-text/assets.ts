import "server-only"
import { kv } from "@/lib/kv"
import { getOwnedArticleMediaAsset, readArticleMediaAssetBuffer, toPublicArticleMediaAsset } from "@/lib/article-media/assets"
import { ImageTextError } from "./access"
import { imageTextDigest, listImageTextItems } from "./store"

const assetIndex = (owner: string, clientId: string) => `geo:image-text:assets:${imageTextDigest([owner, clientId])}`
export async function registerImageTextAssets(owner: string, clientId: string, ids: string[]) {
  if (ids.length) await kv.sadd(assetIndex(owner, clientId), ...ids)
}
export async function imageTextAsset(owner: string, clientId: string, id: string) {
  const asset = await getOwnedArticleMediaAsset(id, owner)
  if (!asset) throw new ImageTextError("图片不存在或无权读取", 404)
  if (asset.clientId !== clientId) {
    const ids = await kv.smembers<string[]>(assetIndex(owner, clientId))
    if (!ids.includes(id)) throw new ImageTextError("图片不属于当前客户", 403)
  }
  return asset
}
export async function imageTextBackgrounds(owner: string, clientId: string, ids: string[]) {
  const backgrounds: Record<string, string> = {}
  for (const id of new Set(ids)) {
    const asset = await imageTextAsset(owner, clientId, id)
    backgrounds[id] = `data:${asset.mimeType};base64,${(await readArticleMediaAssetBuffer(asset)).toString("base64")}`
  }
  return backgrounds
}
export async function listImageTextAssets(owner: string, clientId: string) {
  const items = await listImageTextItems(owner, clientId)
  const ids = new Set([...(await kv.smembers<string[]>(assetIndex(owner, clientId))), ...items.flatMap(item => item.assetIds)])
  const assets = await Promise.all([...ids].slice(-150).map(id => getOwnedArticleMediaAsset(id, owner)))
  return assets.filter((asset): asset is NonNullable<typeof asset> => Boolean(asset)).map(toPublicArticleMediaAsset)
}
