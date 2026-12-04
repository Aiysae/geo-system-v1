import { requireUserId } from "@/lib/with-credits"
import { imageTextFailure, NO_STORE_HEADERS, requireImageTextAccess } from "@/lib/image-text/access"
import { imageTextVersion, renderEditedImageText } from "@/lib/image-text/edit"
import { readImageTextBody } from "@/lib/image-text/http"
import { publicImageTextItem } from "@/lib/image-text/store"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 300

export async function POST(req: Request, context: { params: Promise<{ itemId: string }> }) {
  const auth = await requireUserId(); if (!auth.ok) return auth.response
  try {
    const { itemId } = await context.params
    const { item } = await requireImageTextAccess(itemId, auth.userId, "edit")
    const body = await readImageTextBody(req)
    const saved = await renderEditedImageText(item, imageTextVersion(body.version), req.signal)
    return Response.json({ item: publicImageTextItem(saved) }, { headers: NO_STORE_HEADERS })
  } catch (error) { return imageTextFailure(error) }
}
