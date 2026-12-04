import "server-only"
import { cache } from "react"
import type { Metadata } from "next"
import { headers } from "next/headers"
import { notFound } from "next/navigation"
import { agentPublicOrigin } from "@/lib/agent/public-origin"
import { loadOpenSite } from "@/lib/premium-public/sites"
import { readPublishedLayout } from "@/lib/premium-site/builder"
import { publicSiteLocation } from "@/lib/premium-site/public-location"
import { listPublishedSatelliteLinks } from "@/lib/premium-site/satellites"
import { siteTextExcerpt, visibleSitePages } from "@/components/premium-site/site-content"

/** Public readers never read builder drafts or editable live-layout rows directly. */
export const readPublicSite = cache(async (siteId: string) => {
  const current = await loadOpenSite(siteId)
  if (!current) notFound()
  const [{ layout }, location, requestHeaders] = await Promise.all([
    readPublishedLayout(siteId, current.allowed), publicSiteLocation(siteId), headers(),
  ])
  const requestOrigin = `http://${requestHeaders.get("host") || "localhost"}`
  const origin = location.origin || agentPublicOrigin(new Request(requestOrigin))
  return { ...current, layout, pages: visibleSitePages(layout), base: location.base,
    origin, homeUrl: origin + (location.base || "/") }
})

export const publicSatelliteLinks = cache(async (siteId: string): Promise<Record<string, string>> => {
  const children = await listPublishedSatelliteLinks(siteId)
  // An app-origin URL works from both the main app and a customer's own domain.
  const origin = agentPublicOrigin(new Request("http://localhost"))
  return Object.fromEntries(children.map(child => [child.sourcePageSlug, `${origin}/premium-public/${child.siteId}`]))
})

export function publicSiteMetadata(
  data: Awaited<ReturnType<typeof readPublicSite>>,
  page?: { title: string; description?: string; body?: string; path: string },
): Metadata {
  const title = page ? `${page.title} · ${data.site.displayName}` : data.site.displayName
  const description = siteTextExcerpt(page?.description || page?.body || data.layout.intro || `${data.site.displayName}的产品、服务与企业资讯。`, 160)
  const url = page ? data.origin + data.base + page.path : data.homeUrl
  return {
    metadataBase: new URL(data.origin),
    title: { absolute: title }, description,
    applicationName: data.site.displayName, manifest: null, icons: [], appleWebApp: null,
    robots: { index: true, follow: true },
    alternates: { canonical: url },
    openGraph: { type: "website", locale: "zh_CN", siteName: data.site.displayName, title, description, url },
    twitter: { card: "summary", title, description },
  }
}
