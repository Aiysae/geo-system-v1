import { NextRequest } from "next/server"
import { AgentApiError, agentError, requireAgentAuth, assertAgentClientGrant } from "@/lib/agent/api"
import { invokeAgentBusinessRoute } from "@/lib/agent/business-route"
import { ImageTextError, requireImageTextAccess } from "@/lib/image-text/access"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 300

export async function GET(request: NextRequest, context: { params: Promise<{ itemId: string }> }) {
  let traceId: string | undefined
  try {
    const auth = await requireAgentAuth(request, ["article.export"])
    traceId = auth.traceId
    const { itemId } = await context.params
    const { item } = await requireImageTextAccess(itemId, auth.userId, "export")
    assertAgentClientGrant(auth, item.clientId, item.teamId)
    const version = request.nextUrl.searchParams.get("version") || ""
    if (!/^[1-9]\d{0,9}$/.test(version)) throw new AgentApiError({ code: "INVALID_ARGUMENT", status: 400, message: "请提供当前图文版本 version" })
    const route = await import("@/app/api/image-text/[itemId]/download/route")
    const result = await invokeAgentBusinessRoute({ auth, origin: request.url,
      path: `/api/image-text/${encodeURIComponent(itemId)}/download?version=${version}&scale=1`,
      handler: req => route.GET(req, { params: Promise.resolve({ itemId }) }) })
    const headers = new Headers(result.response.headers)
    headers.set("Cache-Control", "private, no-store")
    headers.set("X-Trace-Id", auth.traceId)
    return new Response(result.response.body, { status: result.response.status, headers })
  } catch (error) {
    return agentError(error instanceof ImageTextError ? new AgentApiError({
      code: error.status === 404 ? "NOT_FOUND" : "PERMISSION_DENIED", status: error.status, message: error.message,
    }) : error, traceId)
  }
}
