import { NextRequest } from "next/server"
import { AgentApiError, agentError, requireAgentAuth, assertAgentClientGrant } from "@/lib/agent/api"
import { invokeAgentBusinessRoute } from "@/lib/agent/business-route"
import { requireVideoItemAccess } from "@/lib/video-production/access"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(request: NextRequest, context: { params: Promise<{ itemId: string; assetId: string }> }) {
  let traceId: string | undefined
  try {
    const auth = await requireAgentAuth(request, ["article.export"])
    traceId = auth.traceId
    const { itemId, assetId } = await context.params
    const found = await requireVideoItemAccess({ itemId, userId: auth.userId, action: "view" })
    if (!found) throw new AgentApiError({ code: "NOT_FOUND", status: 404, message: "视频任务不存在" })
    assertAgentClientGrant(auth, found.item.clientId, found.item.teamId)
    const assets = [found.item.cover, ...(found.item.script?.segments.map(s => s.image) || [])]
    if (!assets.some(asset => asset?.assetId === assetId)) {
      throw new AgentApiError({ code: "NOT_FOUND", status: 404, message: "图片不属于该视频" })
    }
    const route = await import("@/app/api/video-production/[itemId]/assets/[assetId]/route")
    const result = await invokeAgentBusinessRoute({ auth, origin: request.url, path: `/api/video-production/${encodeURIComponent(itemId)}/assets/${encodeURIComponent(assetId)}`, handler: req => route.GET(req, { params: Promise.resolve({ itemId, assetId }) }) })
    const headers = new Headers(result.response.headers)
    headers.set("Cache-Control", "private, no-store")
    headers.set("X-Trace-Id", auth.traceId)
    return new Response(result.response.body, { status: result.response.status, headers })
  } catch (error) { return agentError(error, traceId) }
}
