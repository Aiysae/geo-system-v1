import catalog from "../../integrations/local-publisher/vendor/content-platforms.json"
import portals from "../../integrations/local-publisher/vendor/login-urls.json"

/** Curated public links only: opening a site never creates a binding or updates a job. */
const localPortals = [
  { id: "CtripNotes", name: "携程笔记", entryUrl: "https://we.ctrip.com/publish/contentManagement" },
  { id: "Meipian", name: "美篇", entryUrl: "https://www.meipian.cn/mine" },
  { id: "Juejin", name: "掘金", entryUrl: "https://juejin.cn/editor/drafts/new" },
]
export function manualPublishingSites(): { id: string; name: string; url: string | null }[] {
  const sites: Record<string, { entryUrl?: string }> = portals
  return [...catalog.map(({ id,name }) => ({ id, name, entryUrl: sites[id]?.entryUrl })), ...localPortals].map(({ id,name,entryUrl }) => {
    let url: string | null = null
    if (entryUrl) try {
      const parsed = new URL(entryUrl)
      if (parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.search) url = parsed.href
    } catch { /* Invalid or insecure links are never exposed. */ }
    return { id,name,url }
  })
}
