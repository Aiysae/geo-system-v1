import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { cache } from "react"
import { SitePresentation } from "@/components/premium-site/site-presentation"
import { SiteStructuredData } from "@/components/premium-site/site-structured-data"
import { siteChatEnabled, sitePageHref } from "@/components/premium-site/site-content"
import { publicSatelliteLinks, publicSiteMetadata, readPublicSite } from "../../site-data"
import { PublicQuestionForm } from "../../question-form"
import { SalesForm, Visit } from "../../sales"

export const dynamic = "force-dynamic"
type Context = { params: Promise<{ siteId: string; slug: string }> }
const readPage = cache(async (siteId: string, slug: string) => {
  const current = await readPublicSite(siteId)
  const page = current.pages.find(item => item.slug === slug)
  if (!page) notFound()
  return { current, page }
})

export async function generateMetadata({ params }: Context): Promise<Metadata> {
  const { siteId, slug } = await params
  const { current, page } = await readPage(siteId, slug)
  return publicSiteMetadata(current, { ...page, path: sitePageHref("", page.slug) })
}

export default async function PublicContentPage({ params }: Context) {
  const { siteId, slug } = await params
  const { current, page } = await readPage(siteId, slug)
  const { layout, site, base } = current
  const pageLinks = await publicSatelliteLinks(siteId)
  return <main className="min-h-dvh">
    <Visit siteId={siteId} />
    <SiteStructuredData layout={layout} displayName={site.displayName} homeUrl={current.homeUrl}
      pageUrl={current.origin + sitePageHref(base, page.slug)} page={page} />
    <SitePresentation layout={layout} displayName={site.displayName} contact={site.contact} base={base} imageBase={`/api/premium-public/sites/${siteId}/images`} activePageSlug={slug} pageLinks={pageLinks}
      chatContent={siteChatEnabled(layout) ? <PublicQuestionForm siteId={siteId} contact={site.contact} /> : undefined}
      salesContent={layout.sales ? <SalesForm siteId={siteId} label={layout.salesLabel} /> : undefined} />
  </main>
}
