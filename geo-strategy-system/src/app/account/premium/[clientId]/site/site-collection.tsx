"use client"

import Link from "next/link"
import { useCallback, useEffect, useState } from "react"
import { Globe2, Loader2, MapPin, Plus } from "lucide-react"

type SiteEntry = { siteId: string; kind: "primary" | "city" | "third-party"; displayName: string; enabled: boolean; parentSiteId: string | null }
type Collection = { sites: SiteEntry[]; sourceVersion?: number }
const labels = { primary: "企业官网", city: "城市分站", "third-party": "第三方网站" }

export function SiteCollection({ clientId, teamId, siteId, canEdit }: { clientId: string; teamId?: string; siteId?: string; canEdit: boolean }) {
  const query = teamId ? `?${new URLSearchParams({ teamId })}` : ""
  const endpoint = `/api/account/premium/${encodeURIComponent(clientId)}/site/satellites${query}`
  const [view, setView] = useState<Collection | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const load = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch(endpoint, { cache: "no-store", signal })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || "网站列表读取失败。")
    if (!signal?.aborted) setView(result)
  }, [endpoint])
  useEffect(() => {
    const controller = new AbortController()
    const update = () => void load(controller.signal).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "网站列表读取失败。") })
    update(); window.addEventListener("site:collection-refresh", update)
    return () => { controller.abort(); window.removeEventListener("site:collection-refresh", update) }
  }, [load])
  async function sync() {
    if (busy || !canEdit) return
    setBusy(true); setError(""); setNotice("")
    try {
      const latestResponse = await fetch(endpoint, { cache: "no-store" })
      const latest = await latestResponse.json()
      if (!latestResponse.ok) throw new Error(latest.error || "网站列表读取失败。")
      setView(latest)
      const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "sync", version: latest.sourceVersion }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || "独立站整理未完成。")
      await load()
      setNotice(result.createdSiteIds?.length ? `已整理 ${result.createdSiteIds.length} 个独立站草稿，请切换后预览发布。` : result.existingSiteIds?.length ? "独立站已在列表中，原有修改均保留。" : "请先在创建网站时勾选城市分站或第三方网站，并保存生成的草稿。")
    } catch (cause) { setError(cause instanceof Error ? cause.message : "独立站整理未完成。") }
    finally { setBusy(false) }
  }
  const sites = view?.sites || []
  const selected = sites.find(item => item.siteId === siteId) || sites.find(item => item.kind === "primary")
  return <section className="geo-panel px-4 py-3" aria-label="我的网站">
    <div className="flex flex-wrap items-center justify-between gap-3"><div className="flex min-w-0 items-center gap-2 text-sm"><Globe2 className="h-4 w-4 shrink-0 text-primary" /><span className="font-medium">{selected ? labels[selected.kind] : "我的网站"}</span>{selected && <span className="max-w-96 truncate text-muted-foreground">{selected.displayName}</span>}</div>{canEdit && <button type="button" onClick={() => void sync()} disabled={busy || !view?.sourceVersion} className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline disabled:opacity-50">{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <Plus className="h-3.5 w-3.5" />}整理独立站 · 免费</button>}</div>
    {sites.length > 1 && <nav className="mt-3 flex flex-wrap gap-2" aria-label="切换网站">{sites.map(item => <Link key={item.siteId} href={`/account/premium/${encodeURIComponent(clientId)}/site?${new URLSearchParams({ ...(teamId ? { teamId } : {}), ...(item.kind === "primary" ? {} : { siteId: item.siteId }), tab: "editor" })}`} aria-current={selected?.siteId === item.siteId ? "page" : undefined} className={`inline-flex min-w-0 max-w-full items-center gap-2 rounded-lg border px-3 py-2 text-xs ${selected?.siteId === item.siteId ? "border-primary bg-secondary font-medium text-primary" : "border-border hover:border-primary"}`}>{item.kind === "city" ? <MapPin className="h-3.5 w-3.5 shrink-0" /> : <Globe2 className="h-3.5 w-3.5 shrink-0" />}<span className="truncate">{item.kind === "primary" ? "企业官网" : item.displayName}</span><span className="shrink-0 text-[10px] text-muted-foreground">{item.enabled ? "已发布" : "草稿"}</span></Link>)}</nav>}
    {sites.length <= 1 && <p className="mt-2 text-xs leading-5 text-muted-foreground">在创建网站时勾选城市分站或第三方网站，生成后自动加入这里；各站可单独编辑和发布。</p>}
    {notice && <p className="mt-2 text-xs text-emerald-800" role="status">{notice}</p>}
    {error && <p className="mt-2 text-xs text-rose-700" role="alert">{error}</p>}
  </section>
}
