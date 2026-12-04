import type { SiteLayout } from "./types"

export const siteImageIdPattern = /^amia_[a-f0-9]{32}$/
export const siteImageSlots = ["logo", "hero", "products", "cases", "about"] as const

/** Stored references, not arbitrary URLs, identify uploaded website pictures. */
export function siteImageIds(layout: SiteLayout): string[] {
  return [...new Set([
    ...siteImageSlots.map(slot => layout.images?.[slot]?.assetId),
    ...(layout.pages ?? []).map(page => page.image?.assetId),
  ].filter((id): id is string => Boolean(id)))]
}

export function visibleSiteImageIds(layout: SiteLayout): string[] {
  const visible = (key: string) => layout.nav.some(item => item.key === key && item.visible)
  return siteImageIds({
    ...layout,
    images: Object.fromEntries(siteImageSlots.filter(slot => slot === "logo" || slot === "hero" || visible(slot))
      .map(slot => [slot, layout.images?.[slot]])),
    pages: (layout.pages ?? []).filter(page => {
      if (page.kind === "city") return Boolean(layout.features?.cities)
      if (page.kind === "third-party") return Boolean(layout.features?.thirdParty)
      return page.kind === "service" ? visible("products") : page.kind === "case" ? visible("cases")
        : page.kind === "about" ? visible("about") : true
    }),
  })
}
