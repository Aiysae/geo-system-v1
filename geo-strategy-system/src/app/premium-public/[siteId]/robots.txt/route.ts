import { agentPublicOrigin } from "@/lib/agent/public-origin"
import { loadOpenSite } from "@/lib/premium-public/sites"
import { publicSiteLocation } from "@/lib/premium-site/public-location"

export const dynamic = "force-dynamic"
export async function GET(request: Request, { params }: { params: Promise<{ siteId: string }> }) {
  const { siteId } = await params
  if (!await loadOpenSite(siteId)) return new Response(null, { status: 404 })
  const location = await publicSiteLocation(siteId)
  const base = (location.origin || agentPublicOrigin(request)) + location.base
  return new Response(`User-agent: *\nAllow: ${location.base || "/"}\nDisallow: /api/\nDisallow: /account/\nSitemap: ${base}/sitemap.xml\n`, {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  })
}
