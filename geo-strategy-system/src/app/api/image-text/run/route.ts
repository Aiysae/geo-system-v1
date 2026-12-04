import { readImageTextBody, requireImageTextJob } from "@/lib/image-text/http"
import { imageTextFailure } from "@/lib/image-text/access"
import { runImageTextGeneration } from "@/lib/image-text/generate"
export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 900
export async function POST(req: Request) {
  try {
    const body = await readImageTextBody(req)
    const { item, requestId } = await requireImageTextJob(req, body)
    const result = await runImageTextGeneration(item.id, requestId, req.signal)
    return Response.json({ itemId: result.id, status: result.status, title: result.document?.title })
  } catch (error) { return imageTextFailure(error) }
}
