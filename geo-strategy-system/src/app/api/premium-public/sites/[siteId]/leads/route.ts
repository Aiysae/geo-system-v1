import type { NextRequest } from "next/server"
import {
  publicFailure,
  publicJson,
  readPublicJson,
  visitorActor,
  visitorCookie,
} from "@/lib/premium-public/http"
import { loadOpenSite, PublicSiteError } from "@/lib/premium-public/sites"
import { recordPremiumLead } from "@/lib/premium-site/leads"
import { siteEntry } from "@/lib/premium-site/http"
import { readSiteLayout } from "@/lib/premium-site/store"
import { hitRateLimit } from "@/lib/rate-limit"

export async function POST(request: NextRequest, { params }: { params: Promise<{ siteId: string }> }) {
  try {
    const { siteId } = await params,
      visitorKey = visitorActor(siteId, request.cookies.get(visitorCookie)?.value)
    if (!visitorKey) throw new PublicSiteError(401, "请从企业官网重新进入。")
    const body = await readPublicJson(request, 6500)
    if (
      body.consent !== true ||
      Object.keys(body).some((k) => !["consent", "contact", "message"].includes(k))
    ) {
      throw new PublicSiteError(400, "请确认同意企业用所填联系方式跟进此次咨询。")
    }
    const [current, { layout }] = await Promise.all([loadOpenSite(siteId), readSiteLayout(siteId)])
    if (!current || !layout.sales) throw new PublicSiteError(404, "此销售入口暂未开放。")
    if (!(await hitRateLimit("premium-site-leads", visitorKey, 6, 60)).ok)
      throw new PublicSiteError(429, "提交频繁，请稍后再试。")
    await recordPremiumLead({
      scope: current.site.scope,
      source: "site",
      sourceId: siteId,
      visitorKey,
      entry: await siteEntry(request, siteId, current.allowed),
      contact: body.contact as string,
      message: body.message as string | undefined,
    })
    return publicJson({ received: true })
  } catch (error) {
    return publicFailure(error)
  }
}
