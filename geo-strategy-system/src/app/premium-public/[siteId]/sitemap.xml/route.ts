import { agentPublicOrigin } from "@/lib/agent/public-origin"
import { loadOpenSite } from "@/lib/premium-public/sites"
import { getPublicArticles } from "@/lib/premium-site/store"
import { publicSiteLocation } from "@/lib/premium-site/public-location"
import { readPublishedLayout } from "@/lib/premium-site/builder"
import { siteNewsEnabled, sitePageHref, visibleSitePages } from "@/components/premium-site/site-content"

export const dynamic = "force-dynamic"
export async function GET(request: Request, { params }: { params: Promise<{ siteId: string }> }) {
  const { siteId } = await params,
    current = await loadOpenSite(siteId)
  if (!current) return new Response(null, { status: 404 })
  const [location, { layout }] = await Promise.all([publicSiteLocation(siteId), readPublishedLayout(siteId, current.allowed)])
  const base = (location.origin || agentPublicOrigin(request)) + location.base
  const articles = siteNewsEnabled(layout) ? await getPublicArticles(siteId, current.allowed) : []
  const urls = [base + (location.origin ? "/" : ""),
    ...visibleSitePages(layout).map(item => sitePageHref(base, item.slug)),
    ...articles.map((a) => base + "/articles/" + a.id)]
  return new Response(
    '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      urls
        .map((url) => "<url><loc>" + url.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;") + "</loc></url>")
        .join("") +
      "</urlset>",
    { headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "no-store" } },
  )
}
