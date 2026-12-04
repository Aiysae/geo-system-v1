import type { PremiumScope } from "@/lib/premium/types"

export type SiteScope = PremiumScope & { siteId?: string }
export type SiteKind = "primary" | "city" | "third-party"
export type SiteSummary = {
  siteId: string
  kind: SiteKind
  displayName: string
  enabled: boolean
  parentSiteId: string | null
  sourcePageSlug: string | null
}

export const sectionLabels = {
  home: "首页",
  products: "产品与服务",
  cases: "客户案例",
  news: "企业资讯",
  about: "关于我们",
  contact: "联系",
} as const
export type SectionKey = keyof typeof sectionLabels
export type SiteFeatures = {
  cities: boolean
  chat: boolean
  news: boolean
  newsAdmin: boolean
  thirdParty: boolean
}
export const defaultSiteFeatures: SiteFeatures = {
  cities: false, chat: true, news: true, newsAdmin: true, thirdParty: false,
}
export type SiteImage = { assetId: string; alt: string }
export type SiteImages = Partial<Record<"logo" | "hero" | "products" | "cases" | "about", SiteImage>>
export type SitePage = {
  slug: string
  title: string
  description: string
  body: string
  kind?: "service" | "case" | "faq" | "about" | "city" | "third-party"
  image?: SiteImage
}
export type SiteLayout = {
  theme: "editorial" | "catalog" | "plain"
  nav: { key: SectionKey; label: string; visible: boolean }[]
  intro: string
  products: string
  cases: string
  about: string
  salesLabel: string
  chat: boolean
  sales: boolean
  pages?: SitePage[]
  features?: SiteFeatures
  officialUrl?: string
  images?: SiteImages
}
export function resolveSiteFeatures(layout: SiteLayout): SiteFeatures {
  const news = layout.nav.find(item => item.key === "news")?.visible ?? true
  return layout.features ?? { ...defaultSiteFeatures, chat: layout.chat, news, newsAdmin: news }
}
export const defaultLayout: SiteLayout = {
  theme: "editorial",
  nav: (Object.keys(sectionLabels) as SectionKey[]).map((key) => ({
    key,
    label: sectionLabels[key],
    visible: true,
  })),
  intro: "",
  products: "",
  cases: "",
  about: "",
  salesLabel: "联系销售",
  chat: true,
  sales: true,
}
export type ArticleStatus =
  | "generating"
  | "deferred"
  | "draft"
  | "approved"
  | "published"
  | "withdrawn"
  | "failed"
export type SiteArticle = {
  id: string
  title: string
  body: string
  version: number
  status: ArticleStatus
  origin: "original" | "workspace" | "ai"
  scheduledOn: string | null
  publishedAt: string | null
  issue: string
}
export type SiteLead = {
  id: string
  source: "site" | "card"
  sourceId: string
  entry: string
  contact: string
  message: string
  stage: "new" | "following" | "closed"
  createdAt: string
  inquiry: boolean
  material: boolean
}
