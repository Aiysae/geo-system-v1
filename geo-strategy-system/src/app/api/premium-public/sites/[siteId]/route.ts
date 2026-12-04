import type { NextRequest } from "next/server"
import { askPublicQuestion } from "@/lib/premium-public/answers"
import {
  assertNoQuery, createVisitor, publicFailure, publicJson, readPublicJson,
  visitorActor, visitorCookie, visitorLifetime,
} from "@/lib/premium-public/http"
import { loadOpenSite, PublicSiteError } from "@/lib/premium-public/sites"
import { getClientIp, hitRateLimit } from "@/lib/rate-limit"
import { isSecureRequest } from "@/lib/request-security"
import { recordPremiumVisit } from "@/lib/premium-site/leads"
import { siteEntry } from "@/lib/premium-site/http"
import { readSiteLayout } from "@/lib/premium-site/store"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60
type Context = { params: Promise<{ siteId: string }> }

export async function GET(request: NextRequest, { params }: Context) {
  try {
    assertNoQuery(request)
    const { siteId } = await params
    const current = await loadOpenSite(siteId)
    if (!current) throw new PublicSiteError(404, "此咨询入口暂未开放。")
    const reply = publicJson({ displayName: current.site.displayName, contact: current.site.contact })
    let actor = visitorActor(siteId, request.cookies.get(visitorCookie)?.value)
    if (!actor) {
      const limit = await hitRateLimit("premium-public-sessions", siteId + ":" + getClientIp(request), 20, 60)
      if (!limit.ok) throw new PublicSiteError(429, "访问较频繁，请稍后再试。")
      const token = createVisitor(siteId)
      actor = visitorActor(siteId,token)!
      reply.cookies.set(visitorCookie, token, {
        httpOnly: true, sameSite: "strict", secure: isSecureRequest(request),
        path: "/api/premium-public/sites/" + siteId, maxAge: visitorLifetime,
      })
    }
    await recordPremiumVisit({scope:current.site.scope,source:"site",sourceId:siteId,visitorKey:actor,entry:await siteEntry(request,siteId,current.allowed),event:"view"})
    return reply
  } catch (error) { return publicFailure(error) }
}

export async function POST(request: NextRequest, { params }: Context) {
  try {
    const { siteId } = await params
    const actorKey = visitorActor(siteId, request.cookies.get(visitorCookie)?.value)
    if (!actorKey) throw new PublicSiteError(401, "请从企业咨询页面重新进入。")
    const body = await readPublicJson(request, 4500)
    const limit = await hitRateLimit("premium-public-requests", siteId + ":" + getClientIp(request), 90, 60)
    if (!limit.ok) throw new PublicSiteError(429, "访问较频繁，请稍后再试。")
    if (!(await readSiteLayout(siteId)).layout.chat) throw new PublicSiteError(404,"此客服入口暂未开放。")
    const reply = await askPublicQuestion(siteId, actorKey, body)
    const current = await loadOpenSite(siteId)
    if (current) await recordPremiumVisit({scope:current.site.scope,source:"site",sourceId:siteId,visitorKey:actorKey,
      entry:await siteEntry(request,siteId,current.allowed),event:"inquiry"})
    return publicJson(reply, reply.status === "pending" ? 202 : 200)
  } catch (error) { return publicFailure(error) }
}
