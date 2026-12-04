import type { NextRequest } from "next/server"
import { readPublicReceipt } from "@/lib/premium-public/answers"
import { assertNoQuery, publicFailure, publicJson, visitorActor, visitorCookie } from "@/lib/premium-public/http"
import { PublicSiteError } from "@/lib/premium-public/sites"
import { getClientIp, hitRateLimit } from "@/lib/rate-limit"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(request: NextRequest, { params }: { params: Promise<{ siteId: string; requestId: string }> }) {
  try {
    assertNoQuery(request)
    const { siteId, requestId } = await params
    const actor = visitorActor(siteId, request.cookies.get(visitorCookie)?.value)
    if (!actor) throw new PublicSiteError(401, "原咨询会话已失效。你可以联系工作人员，或点击「新问题」重新提问。")
    const limit = await hitRateLimit("premium-public-requests", siteId + ":" + getClientIp(request), 90, 60)
    if (!limit.ok) throw new PublicSiteError(429, "访问较频繁，请稍后再试。")
    const reply = await readPublicReceipt(siteId, actor, requestId)
    return publicJson(reply, reply.status === "pending" ? 202 : 200)
  } catch (error) { return publicFailure(error) }
}
