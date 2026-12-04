import type { Metadata } from "next"
import { getPublicArticles } from "@/lib/premium-site/store"
import { SitePresentation } from "@/components/premium-site/site-presentation"
import { SiteStructuredData } from "@/components/premium-site/site-structured-data"
import { siteChatEnabled, siteNewsEnabled } from "@/components/premium-site/site-content"
import { pageNumber } from "@/lib/premium-site/http"
import { PublicQuestionForm } from "./question-form"
import { SalesForm, Visit } from "./sales"
import { publicSatelliteLinks, publicSiteMetadata, readPublicSite } from "./site-data"

export const dynamic = "force-dynamic"
type Context = { params: Promise<{ siteId: string }> }
export async function generateMetadata({ params }: Context): Promise<Metadata> {
  const { siteId } = await params
  return publicSiteMetadata(await readPublicSite(siteId))
}

export default async function PublicSitePage({ params, searchParams }: Context & {
  searchParams: Promise<{ p?: string }>
}) {
  const { siteId } = await params
  const [current, query, pageLinks] = await Promise.all([readPublicSite(siteId), searchParams, publicSatelliteLinks(siteId)])
  const { layout, base } = current
  const articles = siteNewsEnabled(layout)
    ? await getPublicArticles(siteId, current.allowed) : []
  const page = Math.min(Math.max(1, Math.ceil(articles.length / 10)), pageNumber(query.p))
  return <main className="min-h-dvh">
    <Visit siteId={siteId} />
    <SiteStructuredData layout={layout} displayName={current.site.displayName} homeUrl={current.homeUrl} />
    <SitePresentation layout={layout} displayName={current.site.displayName} contact={current.site.contact}
      articles={articles} base={base} imageBase={`/api/premium-public/sites/${siteId}/images`} page={page} pageLinks={pageLinks}
      chatContent={siteChatEnabled(layout) ? <PublicQuestionForm siteId={siteId} contact={current.site.contact} /> : undefined}
      salesContent={layout.sales ? <SalesForm siteId={siteId} label={layout.salesLabel} /> : undefined} />
  </main>
}
