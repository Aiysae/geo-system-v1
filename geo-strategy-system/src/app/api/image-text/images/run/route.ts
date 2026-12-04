import { readImageTextBody, requireImageTextJob } from "@/lib/image-text/http"
import { imageTextFailure } from "@/lib/image-text/access"
import { runImageTextImage } from "@/lib/image-text/generate"
export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 300
export async function POST(req: Request) {
  try {
    const body = await readImageTextBody(req)
    const { item, requestId } = await requireImageTextJob(req, body, true)
    const result = await runImageTextImage(item.id, requestId, req.signal)
    return Response.json({ itemId: result.id, imageRequestId: requestId, status: "succeeded" })
  } catch (error) { return imageTextFailure(error) }
}
