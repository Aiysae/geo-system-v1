import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { cache } from "react"
import { getPublicArticles } from "@/lib/premium-site/store"
import { SitePresentation } from "@/components/premium-site/site-presentation"
import { SiteStructuredData } from "@/components/premium-site/site-structured-data"
import { siteChatEnabled, siteNewsEnabled } from "@/components/premium-site/site-content"
import { publicSiteMetadata, readPublicSite } from "../../site-data"
import { PublicQuestionForm } from "../../question-form"
import { SalesForm, Visit } from "../../sales"

export const dynamic = "force-dynamic"
type Context = { params: Promise<{ siteId: string; articleId: string }> }
const read = cache(async (siteId: string, id: string) => {
  const current = await readPublicSite(siteId)
  if (!siteNewsEnabled(current.layout)) notFound()
  const [article] = await getPublicArticles(siteId, current.allowed, id)
  if (!article) notFound()
  return { current, article }
})
export async function generateMetadata({ params }: Context): Promise<Metadata> {
  const { siteId, articleId } = await params,
    { current, article } = await read(siteId, articleId)
  return publicSiteMetadata(current, { ...article, path: "/articles/" + articleId })
}
export default async function ArticlePage({ params }: Context) {
  const { siteId, articleId } = await params
  const { current, article } = await read(siteId, articleId)
  const { site, layout, base } = current
  return (
    <main className="min-h-dvh">
      <Visit siteId={siteId} />
      <SiteStructuredData layout={layout} displayName={site.displayName} homeUrl={current.homeUrl}
        pageUrl={`${current.origin}${base}/articles/${articleId}`} article={article} />
      <SitePresentation layout={layout} displayName={site.displayName} contact={site.contact} base={base} imageBase={`/api/premium-public/sites/${siteId}/images`} article={article}
        chatContent={siteChatEnabled(layout) ? <PublicQuestionForm siteId={siteId} contact={site.contact} /> : undefined}
        salesContent={layout.sales ? <SalesForm siteId={siteId} label={layout.salesLabel} /> : undefined} />
    </main>
  )
}
