import type { SiteLayout } from "@/lib/premium-site/types"

export type PresentationPage = NonNullable<SiteLayout["pages"]>[number]

export const pageKindLabels = {
  service: "产品与服务", case: "客户案例", faq: "常见问题", about: "关于我们",
  city: "城市服务", "third-party": "行业参考",
} as const

export function siteChatEnabled(layout: SiteLayout) {
  return layout.features?.chat ?? layout.chat
}

export function siteNewsEnabled(layout: SiteLayout) {
  return layout.features?.news !== false && layout.nav.some(item => item.key === "news" && item.visible)
}

/** The same visibility rules drive previews, public routes, navigation and sitemap. */
export function visibleSitePages(layout: SiteLayout): PresentationPage[] {
  return (layout.pages ?? []).filter(page => {
    if (page.kind === "city" && !layout.features?.cities) return false
    if (page.kind === "third-party" && !layout.features?.thirdParty) return false
    const section = page.kind === "service" ? "products" : page.kind === "case" ? "cases" : page.kind === "about" ? "about" : null
    return !section || layout.nav.some(item => item.key === section && item.visible)
  })
}

export function sitePageHref(base: string, slug: string) {
  return `${base}/pages/${encodeURIComponent(slug)}`
}

export function siteTextExcerpt(value: string, length = 150) {
  const text = value.replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/[*_`~>|]/g, "").replace(/\s+/g, " ").trim()
  return text.length > length ? text.slice(0, length).trimEnd() + "…" : text
}

export function siteOfficialUrl(value: string | undefined) {
  if (!value) return null
  try {
    const url = new URL(value)
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : null
  } catch { return null }
}

/** Explicit question headings and labelled Q&A become FAQ entries; other prose stays prose. */
export function siteFaqEntries(body: string): { question: string; answer: string }[] {
  const lines = body.split("\n"), entries: { question: string; answer: string }[] = []
  let current: { question: string; answer: string[] } | null = null
  const flush = () => {
    if (current?.answer.join("\n").trim()) entries.push({ question: current.question, answer: current.answer.join("\n").trim() })
    current = null
  }
  for (const line of lines) {
    const heading = /^\s{0,3}#{1,4}\s+(.+?)\s*#*\s*$/.exec(line)
    const labelled = /^\s*(?:Q\d*|问\d*)\s*[：:]\s*(.+?)\s*$/i.exec(line)
    if (heading || labelled) {
      flush()
      const title = heading?.[1] || labelled![1]
      const question = title.replace(/^(?:Q\d*|问\d*)\s*[：:.、]\s*/i, "").trim()
      if (labelled || /[?？]$/.test(question) || /^(?:Q\d*|问\d*)\s*[：:.、]/i.test(title)) current = { question, answer: [] }
    } else if (current) {
      current.answer.push(current.answer.some(part => part.trim()) ? line : line.replace(/^\s*(?:A\d*|答\d*)\s*[：:]\s*/i, ""))
    }
  }
  flush()
  return entries
}
