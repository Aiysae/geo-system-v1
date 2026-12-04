import { NextRequest } from "next/server"
import { requireUserId } from "@/lib/with-credits"
import { requireOperationAccess } from "@/lib/team-access"
import { readArticleMediaAssetBuffer } from "@/lib/article-media/assets"
import { ImageTextError, imageTextFailure, NO_STORE_HEADERS } from "@/lib/image-text/access"
import { imageTextAsset } from "@/lib/image-text/assets"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(req: NextRequest, context: { params: Promise<{ assetId: string }> }) {
  const auth = await requireUserId(); if (!auth.ok) return auth.response
  try {
    const { assetId } = await context.params
    const clientId = req.nextUrl.searchParams.get("clientId") || ""
    if (!clientId) throw new ImageTextError("请选择客户")
    const access = await requireOperationAccess({ userId: auth.userId, clientId,
      teamId: req.nextUrl.searchParams.get("teamId") || undefined, module: "article", action: "view" })
    const asset = await imageTextAsset(access.dataOwnerUserId, clientId, assetId)
    const buffer = await readArticleMediaAssetBuffer(asset)
    return new Response(new Uint8Array(buffer), { headers: {
      ...NO_STORE_HEADERS, "Content-Type": asset.mimeType, "Content-Length": String(buffer.length),
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(asset.fileName)}`,
      "X-Content-Type-Options": "nosniff",
    } })
  } catch (error) { return imageTextFailure(error) }
}
