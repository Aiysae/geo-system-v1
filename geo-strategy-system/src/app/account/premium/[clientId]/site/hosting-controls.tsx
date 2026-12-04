"use client"

import { useCallback, useEffect, useState } from "react"
import { CheckCircle2, ExternalLink, Globe2, Loader2 } from "lucide-react"

export type HostingView = {
  siteId: string | null
  status: "unconfigured" | "unpublished" | "pending" | "live"
  hostname: string | null
  url: string | null
  checkedAt: string | null
  checks: { key: string; status: "pass" | "fail" | "pending"; detail: string }[]
}

export function HostingControls({ clientId, teamId, siteId, canEdit = true, compact = false, refresh = 0 }: {
  clientId: string; teamId?: string; siteId?: string; canEdit?: boolean; compact?: boolean; refresh?: number
}) {
  const query = new URLSearchParams({ ...(teamId ? { teamId } : {}), ...(siteId ? { siteId } : {}) })
  const endpoint = `/api/account/premium/${encodeURIComponent(clientId)}/site/deployment${query.size ? `?${query}` : ""}`
  const [view, setView] = useState<HostingView | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const load = useCallback((signal: AbortSignal) => fetch(endpoint, { cache: "no-store", signal })
    .then(async response => {
      const next = await response.json()
      if (!response.ok) throw new Error(next.error || "上线状态读取失败。")
      if (!signal.aborted) { setView(next); setError("") }
    }).catch(cause => { if (!signal.aborted) setError(cause instanceof Error ? cause.message : "上线状态读取失败。") }), [endpoint])
  useEffect(() => { const controller = new AbortController(); void load(controller.signal); return () => controller.abort() }, [load, refresh])

  async function deploy() {
    if (busy || !canEdit) return
    setBusy(true); setError("")
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "deploy" }) })
      const next = await response.json()
      if (!response.ok) throw new Error(next.error || "上线检查未完成，请重试。")
      setView(next)
    } catch (cause) { setError(cause instanceof Error ? cause.message : "上线检查未完成，请重试。") }
    finally { setBusy(false) }
  }

  return <section aria-label="自动上线" className={compact ? "space-y-3 rounded-lg border border-border bg-[#f8fbff] p-4" : "geo-panel space-y-4 p-5"}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="flex items-center gap-2 text-sm font-semibold"><Globe2 className="h-4 w-4 text-primary" />{view?.status === "live" ? "网站已上线" : "自动上线"}</h2>
      {view?.status === "live" && view.url && <a className="inline-flex items-center gap-1 text-sm text-primary hover:underline" href={view.url} target="_blank" rel="noreferrer">打开网站<ExternalLink className="h-3.5 w-3.5" /></a>}
    </div>
    <p className="text-xs leading-6 text-muted-foreground">{!view ? "正在读取上线状态…" : view.status === "live" ? "域名、HTTPS 和网站访问已检查通过。后续发布沿用此地址。" : view.status === "unconfigured" ? "本地网站已可预览；公网托管需服务方先完成平台域名配置。配置后，再次检查即可上线。" : view.status === "unpublished" ? "先预览并确认发布网站，系统会继续安排域名和 HTTPS 检查。" : "网站已发布，公网访问仍在等待检查。无需重新生成网站或再次扣分。"}</p>
    {view?.hostname && <p className="break-all text-sm font-medium">{view.hostname}</p>}
    {view && view.status !== "live" && view.checks.length > 0 && <details><summary className="cursor-pointer text-xs text-muted-foreground">查看上线进度</summary><ul className="mt-2 space-y-2 text-xs leading-5">{view.checks.map(check => <li key={check.key} className="flex items-start gap-2"><CheckCircle2 className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${check.status === "pass" ? "text-emerald-600" : "text-muted-foreground"}`} />{check.detail}</li>)}</ul></details>}
    {canEdit && view && !["unconfigured", "unpublished"].includes(view.status) && <button type="button" disabled={busy} onClick={() => void deploy()} className="inline-flex items-center gap-2 rounded-lg border border-border bg-white px-3 py-2 text-xs font-medium hover:border-primary hover:text-primary disabled:opacity-50">{busy && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />}{busy ? "检查中…" : view.status === "live" ? "重新检查访问" : "继续上线检查"}</button>}
    {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
  </section>
}
