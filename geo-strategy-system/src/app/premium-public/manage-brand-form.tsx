"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useCallback, useEffect, useState, type FormEvent } from "react"
import type { ManageSiteView } from "@/lib/premium-public/types"
import { buildPremiumWorkspaceUrl } from "@/lib/premium/workspace-navigation"

const inputClass = "geo-control mt-1 block px-3 py-2 text-sm"

/** One explicit public-source selection for both the brand page and site builder. */
export function PublicAuthorizationFields({ view, onChange, disabled = false, unsaved = false }: {
  view: ManageSiteView
  onChange: (changes: Partial<ManageSiteView["config"]>) => void
  disabled?: boolean
  unsaved?: boolean
}) {
  const [editing, setEditing] = useState(false)
  const approved = view.sources.filter(source => view.config.approvedSources.some(ref => ref.assetId === source.assetId && ref.version === source.version))
  const stale = view.config.approvedSources.length - approved.length
  const expanded = editing || !approved.length || stale > 0
  return <fieldset disabled={disabled} className="min-w-0 space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <p className="text-sm font-medium">{approved.length ? `${unsaved ? "本次已选" : "已授权"} ${approved.length} 条企业资料` : "选择准许公开的资料"}</p>
        <p className="mt-1 text-sm leading-6 text-muted-foreground">知识库资料保留在品牌内。只有这里逐条授权的版本，才可用于官网与访客问答。</p>
        {approved.length > 0 && !expanded && <p className="mt-2 text-xs leading-5 text-muted-foreground">{view.config.displayName} · {view.config.contact || "待补充公开联系方式"}<br />{approved.slice(0, 3).map(source => source.title).join("、")}{approved.length > 3 ? `等 ${approved.length} 条` : ""}</p>}
      </div>
      {approved.length > 0 && stale === 0 && <button type="button" className="shrink-0 text-sm font-medium text-primary hover:underline" onClick={() => setEditing(value => !value)}>{expanded ? "收起授权详情" : "修改公开资料"}</button>}
    </div>
    {stale > 0 && <p role="alert" className="text-sm text-amber-800">{stale} 条已授权资料的版本发生变化，请查看原文并重新勾选。未重新授权的版本不对外使用。</p>}
    {expanded && <>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm font-medium">对外名称<input className={inputClass} value={view.config.displayName} required maxLength={80} onChange={event => onChange({ displayName: event.target.value })} /></label>
        <label className="block text-sm font-medium">公开联系方式<input className={inputClass} value={view.config.contact} required={view.config.enabled} maxLength={200} onChange={event => onChange({ contact: event.target.value })} placeholder="企业公开电话或客服联系方式" /></label>
      </div>
      <fieldset>
        <legend className="mb-2 text-sm font-medium">准许公开的资料片段</legend>
        {view.sources.length ? <div className="max-h-72 divide-y divide-border overflow-y-auto rounded-lg border border-border">
          {view.sources.map(source => <div key={source.assetId} className="p-3">
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 accent-primary" checked={approved.some(ref => ref.assetId === source.assetId)} onChange={event => {
              setEditing(true)
              onChange({ approvedSources: [...view.config.approvedSources.filter(ref => ref.assetId !== source.assetId), ...(event.target.checked ? [{ assetId: source.assetId, version: source.version }] : [])] })
            }} /><span className="break-words">{source.title}</span></label>
            <details className="ml-5 mt-1 text-xs text-muted-foreground"><summary className="cursor-pointer">查看将公开的原文</summary><p className="mt-2 whitespace-pre-wrap break-words leading-6">{source.text}</p></details>
          </div>)}
        </div> : <p className="text-sm leading-6 text-muted-foreground">先添加并审核企业资料，再逐条授权。私有文件不会因入库而公开。</p>}
      </fieldset>
    </>}
  </fieldset>
}

export function PremiumPublicManageForm({ clientId, teamId, siteId, canEdit = true }: { clientId: string; teamId?: string; siteId?: string; canEdit?: boolean }) {
  return <ManageBrand key={`${teamId || "owner"}:${clientId}:${siteId || "primary"}`} clientId={clientId} teamId={teamId} siteId={siteId} canEdit={canEdit} />
}

class SettingsError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}
async function readView(endpoint: string, init: RequestInit): Promise<ManageSiteView> {
  const response = await fetch(endpoint, init)
  const data = await response.json()
  if (!response.ok) throw new SettingsError(data.error || "设置保存失败，请重试。", response.status)
  return data
}

function ManageBrand({ clientId, teamId, siteId, canEdit }: { clientId: string; teamId?: string; siteId?: string; canEdit: boolean }) {
  const router = useRouter()
  const query = new URLSearchParams({ ...(teamId ? { teamId } : {}), ...(siteId ? { siteId } : {}) })
  const endpoint = "/api/premium-public/manage/" + encodeURIComponent(clientId) + (query.size ? "?" + query : "")
  const [view, setView] = useState<ManageSiteView | null>(null)
  const [saved, setSaved] = useState<ManageSiteView | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [conflict, setConflict] = useState(false)
  const [notice, setNotice] = useState("")
  const [reload, setReload] = useState(0)
  const dirty = Boolean(view && saved && JSON.stringify(view.config) !== JSON.stringify(saved.config))
  const applySaved = useCallback((data: ManageSiteView) => {
    setView(data); setSaved(data); setError(""); setNotice(""); setConflict(false)
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    readView(endpoint, { cache: "no-store", signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) applySaved(data)
    }, cause => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "设置载入失败。")
    })
    return () => controller.abort()
  }, [endpoint, applySaved, reload])
  useEffect(() => {
    if (!dirty) return
    const unload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = "" }
    const leave = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null
      if (link && link.getAttribute("target") !== "_blank" && !window.confirm("公开设置尚未保存，确认离开并放弃本次修改？")) { event.preventDefault(); event.stopPropagation() }
    }
    window.addEventListener("beforeunload", unload); document.addEventListener("click", leave, true)
    return () => { window.removeEventListener("beforeunload", unload); document.removeEventListener("click", leave, true) }
  }, [dirty])

  function edit(changes: Partial<ManageSiteView["config"]>) {
    if (!canEdit) return
    setView(current => current ? { ...current, config: { ...current.config, ...changes } } : current)
    setNotice("")
  }
  async function save(event: FormEvent) {
    event.preventDefault()
    if (!canEdit || busy || !view || conflict) return
    setBusy(true); setError(""); setNotice("")
    const { enabled, revision, displayName, contact, approvedSources } = view.config
    try {
      const data = await readView(endpoint, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled, revision, displayName, contact, approvedSources }) })
      applySaved(data); setNotice("公开设置已保存。"); router.refresh()
    } catch (cause) {
      setConflict(cause instanceof SettingsError && cause.status === 409)
      setError(cause instanceof Error ? cause.message : "保存失败，请重试。")
    } finally { setBusy(false) }
  }
  return <section className="geo-panel p-5">
    <h2 className="geo-panel-title">公开用途授权</h2>
    {!view && !error && <p role="status" className="mt-4 text-sm text-muted-foreground">载入公开设置…</p>}
    {error && <div role="alert" className="mt-3 text-sm text-red-700">{error} <button type="button" disabled={busy} onClick={() => { if (!dirty || window.confirm("重新载入会替换未保存的公开设置，确认继续？")) setReload(value => value + 1) }} className="underline">重新载入最新设置</button></div>}
    {view && <form className="mt-4 space-y-5" onSubmit={save}>
      <PublicAuthorizationFields view={view} onChange={edit} disabled={!canEdit || busy} unsaved={dirty} />
      <details className="border-t border-border pt-4"><summary className="cursor-pointer text-sm font-medium">官网访问状态 · {saved?.config.enabled ? "已开放" : "未开放"}</summary>
        <label className="mt-3 flex items-start gap-2 text-sm leading-6"><input type="checkbox" className="mt-1" disabled={!canEdit || busy} checked={view.config.enabled} onChange={event => edit({ enabled: event.target.checked })} /><span>开放企业官网与访客问答。关闭后暂停访客访问与稿件发布。</span></label>
        <p className="mt-2 text-xs leading-5 text-muted-foreground">此项保存后立即生效。网站内容请先在网站编辑中预览，再确认发布。</p>
      </details>
      <div className="flex flex-wrap items-center gap-4">
        <button disabled={!canEdit || busy || conflict || (!dirty && Boolean(saved?.config.siteId))} type="submit" className="rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50">{busy ? "保存中…" : "保存公开设置"}</button>
        <span aria-live="polite" className={"text-sm " + (dirty ? "text-amber-800" : "text-emerald-800")}>{dirty ? "有未保存修改" : notice}</span>
        <Link href={buildPremiumWorkspaceUrl("site", clientId, teamId) + (siteId ? `${teamId ? "&" : "?"}siteId=${encodeURIComponent(siteId)}` : "")} className="text-sm text-primary hover:underline">生成与编辑网站</Link>
        {saved?.config.enabled && <a className="text-sm text-primary hover:underline" href={"/premium-public/" + saved.config.siteId} target="_blank" rel="noreferrer">查看已发布官网</a>}
      </div>
    </form>}
  </section>
}
