import { NextRequest } from "next/server"
import { requireUserId } from "@/lib/with-credits"
import { ImageTextError, imageTextFailure, NO_STORE_HEADERS } from "@/lib/image-text/access"
import { readImageTextBody } from "@/lib/image-text/http"
import { importImageTextForPublishing } from "@/lib/local-publishing/production-import"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 120

export async function POST(req: NextRequest, { params }: { params: Promise<{ itemId: string }> }) {
  const auth = await requireUserId(); if (!auth.ok) return auth.response
  try {
    let origin: URL
    try { origin = new URL(req.headers.get("origin") || "") }
    catch { throw new ImageTextError("请求来源无效", 403) }
    if (origin.host !== (req.headers.get("host") || req.nextUrl.host) || origin.protocol !== req.nextUrl.protocol) {
      throw new ImageTextError("请从当前工作台导入图文", 403)
    }
    const body = await readImageTextBody(req)
    const { itemId } = await params
    return Response.json(await importImageTextForPublishing(auth.userId, itemId, body.version), { headers: NO_STORE_HEADERS })
  } catch (error) { return imageTextFailure(error) }
}
