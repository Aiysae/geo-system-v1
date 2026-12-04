import type { SiteLayout } from "@/lib/premium-site/types"
import { siteFaqEntries, siteOfficialUrl, siteTextExcerpt, visibleSitePages, type PresentationPage } from "./site-content"

export function SiteStructuredData({ layout, displayName, homeUrl, pageUrl = homeUrl, page, article }: {
  layout: SiteLayout
  displayName: string
  homeUrl: string
  pageUrl?: string
  page?: PresentationPage
  article?: { title: string; body: string; publishedAt: string }
}) {
  const organizationId = `${homeUrl}#organization`, websiteId = `${homeUrl}#website`
  const officialUrl = siteOfficialUrl(layout.officialUrl)
  const title = page?.title || article?.title || displayName
  const description = siteTextExcerpt(page?.description || article?.body || layout.intro, 200)
  const faqs = page?.kind === "faq" ? siteFaqEntries(page.body)
    : !page && !article ? visibleSitePages(layout).filter(item => item.kind === "faq").flatMap(item => siteFaqEntries(item.body)) : []
  const graph: Record<string, unknown>[] = [
    { "@type": "Organization", "@id": organizationId, name: displayName, url: homeUrl,
      description: siteTextExcerpt(layout.intro, 200), ...(officialUrl ? { sameAs: [officialUrl] } : {}) },
    { "@type": "WebSite", "@id": websiteId, url: homeUrl, name: displayName, inLanguage: "zh-CN", publisher: { "@id": organizationId } },
    { "@type": page?.kind === "about" ? "AboutPage" : page?.kind === "faq" && faqs.length ? "FAQPage" : "WebPage",
      "@id": `${pageUrl}#webpage`, url: pageUrl, name: title, description, inLanguage: "zh-CN", isPartOf: { "@id": websiteId },
      ...(page?.kind === "faq" && faqs.length ? { mainEntity: faqs.map(item => ({ "@type": "Question", name: item.question, acceptedAnswer: { "@type": "Answer", text: siteTextExcerpt(item.answer, 20_000) } })) } : {}) },
  ]
  if (page || article) graph.push({
    "@type": "BreadcrumbList", itemListElement: [
      { "@type": "ListItem", position: 1, name: "首页", item: homeUrl },
      { "@type": "ListItem", position: 2, name: title, item: pageUrl },
    ],
  })
  if (!page && !article && faqs.length) graph.push({
    "@type": "FAQPage", "@id": `${homeUrl}#faq`, isPartOf: { "@id": websiteId },
    mainEntity: faqs.map(item => ({ "@type": "Question", name: item.question, acceptedAnswer: { "@type": "Answer", text: siteTextExcerpt(item.answer, 20_000) } })),
  })
  if (page?.kind === "service") graph.push({
    "@type": "Service", name: page.title, description: page.description, url: pageUrl, provider: { "@id": organizationId },
  })
  if (article) graph.push({
    "@type": "Article", headline: article.title, description, url: pageUrl, datePublished: article.publishedAt,
    mainEntityOfPage: { "@id": `${pageUrl}#webpage` }, author: { "@id": organizationId }, publisher: { "@id": organizationId },
  })
  const json = JSON.stringify({ "@context": "https://schema.org", "@graph": graph })
    .replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029")
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json }} />
}
