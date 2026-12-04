"use client"

import { KIND_OPTIONS, EVIDENCE_OPTIONS, STATUS_OPTIONS } from "./knowledge-options"

import { useEffect, useMemo, useState, type ReactNode } from "react"
import {
  BookOpenCheck,
  Link2,
  Loader2,
  PencilLine,
  Plus,
  Save,
  Trash2,
  UploadCloud,
  UsersRound,
  X,
} from "lucide-react"
import {
  getKnowledgeBaseHealth,
  normalizeClientKnowledgeBase,
} from "@/lib/client-knowledge-base"
import type {
  ClientKnowledgeBase,
  GeoEvidenceLevel,
  GeoKnowledgeAsset,
  GeoKnowledgeAssetKind,
  GeoKnowledgeAssetStatus,
} from "@/types/geo-methodology"
import type { AnalysisSubjectType } from "@/types"
import { KnowledgeImportPanel } from "@/components/knowledge/knowledge-import-panel"
import { AudiencePersonaPanel } from "@/components/knowledge/audience-persona-panel"
import { MAX_AUDIENCE_PERSONAS, type AudiencePersona } from "@/lib/audience-personas"
import type { KeywordStrategyState } from "@/types/geo-strategy"
import { ModuleBadge, ModuleIcon } from "@/components/ui/module-icon"
import { buildWorkspaceResultUrl, WORKSPACE_NAVIGATION_EVENT } from "@/lib/workspace-navigation"


type Versions = Record<string, number>

type AssetDraft = {
  kind: GeoKnowledgeAssetKind
  title: string
  content: string
  evidenceLevel: GeoEvidenceLevel
  status: GeoKnowledgeAssetStatus
  sourceUrls: string
  tags: string
}

const EMPTY_ASSET: AssetDraft = {
  kind: "advantage",
  title: "",
  content: "",
  evidenceLevel: "primary",
  status: "provided",
  sourceUrls: "",
  tags: "",
}

function lines(value: string): string[] {
  return [...new Set(value.split(/\r?\n|[,，、；;]/).map(item => item.trim()).filter(Boolean))]
}

function assetDraft(asset: GeoKnowledgeAsset): AssetDraft {
  return {
    kind: asset.kind,
    title: asset.title,
    content: asset.content,
    evidenceLevel: asset.evidenceLevel,
    status: asset.status,
    sourceUrls: asset.sourceUrls.join("\n"),
    tags: asset.tags.join("、"),
  }
}

function generatedAssetId(): string {
  return `asset_manual_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

export function ClientKnowledgeBaseDialog({
  clientId,
  clientName,
  subjectType,
  subjectName,
  teamId,
  canEdit,
  initialView,
  onClose,
  onUnsavedChange,
}: {
  clientId: string
  clientName: string
  subjectType: AnalysisSubjectType
  subjectName: string
  teamId?: string
  canEdit: boolean
  initialView?: "personas"
  onClose: () => void
  onUnsavedChange?: (dirty: boolean) => void
}) {
  const [knowledgeBase, setKnowledgeBase] = useState<ClientKnowledgeBase | null>(null)
  const [versions, setVersions] = useState<Versions>({})
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState("")
  const [asset, setAsset] = useState<AssetDraft>(EMPTY_ASSET)
  const [editingAssetId, setEditingAssetId] = useState<string | null>(null)
  const [activeView, setActiveView] = useState<"overview" | "personas" | "import">(initialView || "overview")
  const [savedBase, setSavedBase] = useState<ClientKnowledgeBase | null>(null)
  const [personaDirty, setPersonaDirty] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [importDirty, setImportDirty] = useState(false)

  const query = teamId ? `&teamId=${encodeURIComponent(teamId)}` : ""
  const health = useMemo(() => getKnowledgeBaseHealth(knowledgeBase || undefined), [knowledgeBase])
  const editingAsset = knowledgeBase?.assets.find(item => item.id === editingAssetId)
  const assetChanged = JSON.stringify(asset) !== JSON.stringify(editingAsset ? assetDraft(editingAsset) : EMPTY_ASSET)
  const hasUnsavedChanges = dirty || assetChanged || importDirty || personaDirty

  useEffect(() => {
    onUnsavedChange?.(hasUnsavedChanges || saving)
    return () => onUnsavedChange?.(false)
  }, [hasUnsavedChanges, saving, onUnsavedChange])

  useEffect(() => {
    if (!hasUnsavedChanges) return
    const protectDraft = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", protectDraft)
    return () => window.removeEventListener("beforeunload", protectDraft)
  }, [hasUnsavedChanges])

  useEffect(() => {
    let cancelled = false
    async function load() {
      setLoading(true)
      try {
        const response = await fetch(
          `/api/workspace/clients/${encodeURIComponent(clientId)}?sections=knowledgeBase${query}`,
          { cache: "no-store", credentials: "same-origin" },
        )
        const payload = await response.json().catch(() => ({})) as {
          snapshot?: { sections?: { knowledgeBase?: { knowledgeBase?: unknown } }; versions?: Versions }
          error?: string
        }
        if (!response.ok || !payload.snapshot) throw new Error(payload.error || "资料库读取失败")
        if (cancelled) return
        const base = normalizeClientKnowledgeBase(
          payload.snapshot.sections?.knowledgeBase?.knowledgeBase,
          { subjectType, subjectName },
        )
        setKnowledgeBase(base)
        setSavedBase(base)
        setVersions(payload.snapshot.versions || {})
      } catch (error) {
        if (!cancelled) setNotice(error instanceof Error ? error.message : "资料库读取失败")
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => { cancelled = true }
  }, [clientId, query, subjectName, subjectType])

  function patchBase(next: Partial<ClientKnowledgeBase>) {
    setKnowledgeBase(current => current ? { ...current, ...next } : current)
    setDirty(true)
    setNotice("")
  }

  function updateAsset(next: Partial<AssetDraft>) {
    setAsset(current => ({ ...current, ...next }))
    setNotice("")
  }

  function switchView(next: typeof activeView) {
    if (saving || next === activeView) return
    if (next === "import" && hasUnsavedChanges) {
      setNotice("请先保存或取消当前编辑，再进入批量导入")
      return
    }
    if (activeView === "import" && next !== "import" && importDirty
      && !window.confirm("导入资料的修改尚未入库，确认放弃本次修改并切换？")) return
    setActiveView(next)
    setNotice("")
  }

  function withPendingAsset(base: ClientKnowledgeBase): ClientKnowledgeBase {
    if (!assetChanged) return base
    if (!asset.title.trim() || !asset.content.trim()) throw new Error("请填写资料标题和内容，再保存到云端")
    const now = new Date().toISOString()
    const nextAsset: GeoKnowledgeAsset = {
      id: editingAssetId || generatedAssetId(),
      kind: asset.kind,
      title: asset.title.trim(),
      content: asset.content.trim(),
      evidenceLevel: asset.evidenceLevel,
      status: asset.status,
      sourceUrls: lines(asset.sourceUrls).filter(url => /^https?:\/\//i.test(url)),
      tags: lines(asset.tags),
      subjectName: base.subjectName,
      updatedAt: now,
    }
    const assets = editingAssetId
      ? base.assets.map(item => item.id === editingAssetId ? nextAsset : item)
      : [nextAsset, ...base.assets]
    return { ...base, assets, updatedAt: now }
  }

  function editAsset(item: GeoKnowledgeAsset) {
    if (assetChanged && !window.confirm("当前资料尚未保存，放弃这条编辑并打开所选资料？")) return
    setAsset(assetDraft(item))
    setEditingAssetId(item.id)
    setNotice("")
  }

  function close() {
    if (saving) return
    if (hasUnsavedChanges && !window.confirm("资料尚未保存到云端，确认放弃本次修改并关闭？")) return
    onClose()
  }

  function createArticle() {
    if (saving) return
    if (hasUnsavedChanges) {
      setNotice("请先保存或入库当前修改，再开始写文章")
      return
    }
    const url = buildWorkspaceResultUrl({ clientId, teamId, module: "article" })
    if (window.location.pathname === "/workspace") {
      window.dispatchEvent(new CustomEvent(WORKSPACE_NAVIGATION_EVENT, { detail: { url, forceRefresh: true } }))
    } else {
      window.location.assign(url)
    }
  }

  function cancelAsset() {
    if (assetChanged && !window.confirm("确认放弃当前这条资料的未保存修改？")) return
    setEditingAssetId(null)
    setAsset(EMPTY_ASSET)
  }

  function removeAsset(id: string) {
    if (!knowledgeBase || !window.confirm("确认从资料库移除这条资料？")) return
    patchBase({
      assets: knowledgeBase.assets.filter(item => item.id !== id),
      updatedAt: new Date().toISOString(),
    })
    if (editingAssetId === id) {
      setEditingAssetId(null)
      setAsset(EMPTY_ASSET)
    }
  }

  async function persistBase(base: ClientKnowledgeBase) {
    const next = normalizeClientKnowledgeBase({
      ...base,
      revision: base.revision + 1,
      updatedAt: new Date().toISOString(),
    }, { subjectType, subjectName })
    const response = await fetch(
      `/api/workspace/clients/${encodeURIComponent(clientId)}${teamId ? `?teamId=${encodeURIComponent(teamId)}` : ""}`,
      {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ patch: { knowledgeBase: next }, expectedVersions: versions }),
      },
    )
    const payload = await response.json().catch(() => ({})) as {
      snapshot?: { sections?: { knowledgeBase?: { knowledgeBase?: unknown } }; versions?: Versions }
      error?: string
      code?: string
    }
    if (!response.ok || !payload.snapshot) {
      if (payload.code === "WORKSPACE_CONFLICT") {
        throw new Error("资料已在其他设备更新。本次编辑已保留，请复制需要保留的内容后重新打开资料库合并。")
      }
      throw new Error(payload.error || "资料库保存失败")
    }
    const persisted = normalizeClientKnowledgeBase(
      payload.snapshot.sections?.knowledgeBase?.knowledgeBase || next,
      { subjectType, subjectName },
    )
    setSavedBase(persisted)
    setVersions(payload.snapshot.versions || versions)
    return persisted
  }

  async function save() {
    if (!knowledgeBase || !canEdit || saving) return
    setSaving(true)
    setNotice("")
    try {
      setKnowledgeBase(await persistBase(withPendingAsset(knowledgeBase)))
      setDirty(false)
      setAsset(EMPTY_ASSET)
      setEditingAssetId(null)
      setNotice("资料库已同步到云端")
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "资料库保存失败")
    } finally {
      setSaving(false)
    }
  }

  async function savePersona(persona: AudiencePersona) {
    if (!savedBase || !canEdit || saving) return false
    setSaving(true)
    setNotice("")
    try {
      const existing = savedBase.audiencePersonas || []
      const replacing = existing.some(item => item.id === persona.id)
      if (!replacing && existing.length >= MAX_AUDIENCE_PERSONAS) throw new Error(`最多可保存 ${MAX_AUDIENCE_PERSONAS} 张客群画像。`)
      const audiencePersonas = replacing
        ? existing.map(item => item.id === persona.id ? persona : item)
        : [...existing, persona]
      const persisted = await persistBase({ ...savedBase, audiencePersonas })
      setKnowledgeBase(current => current && ({
        ...current,
        audiencePersonas: persisted.audiencePersonas,
        updatedAt: persisted.updatedAt,
        revision: persisted.revision,
      }))
      setNotice(persona.status === "confirmed" ? "画像已确认并保存" : "画像草稿已保存")
      return true
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "画像保存失败")
      return false
    } finally {
      setSaving(false)
    }
  }

  async function loadStrategyAudience() {
    const response = await fetch(
      `/api/workspace/clients/${encodeURIComponent(clientId)}?sections=keywordStrategy${query}`,
      { cache: "no-store", credentials: "same-origin" },
    )
    if (response.status === 403) return ""
    if (!response.ok) throw new Error("策略资料读取失败，请稍后重试")
    const payload = await response.json() as {
      snapshot?: { sections?: { keywordStrategy?: { keywordStrategy?: KeywordStrategyState } } }
    }
    const strategy = payload.snapshot?.sections?.keywordStrategy?.keywordStrategy
    return strategy?.extractedProfile?.audience || strategy?.audience || strategy?.strategyPlan?.profile?.audience || ""
  }

  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-slate-950/50 p-0 backdrop-blur-sm sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={`${clientName}资料库`}>
      <div className="flex h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-t-lg bg-white shadow-2xl sm:h-[88vh] sm:rounded-lg">
        <header className="flex items-center justify-between gap-4 border-b border-slate-200 bg-[linear-gradient(110deg,#001D66,#0958D9_56%,#00AEEA)] px-4 py-4 text-white sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            <ModuleBadge module="knowledge" tone="dark" />
            <div className="min-w-0"><h2 className="truncate text-sm font-bold">{clientName}资料库</h2><p className="mt-0.5 truncate text-[11px] text-cyan-50/75">文章生成只调用与本次问题匹配且状态有效的资料</p></div>
          </div>
          <button type="button" onClick={close} disabled={saving} className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/10 transition hover:bg-white/20" aria-label="关闭资料库"><X className="h-4 w-4" /></button>
        </header>

        {loading ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-sm text-slate-500"><Loader2 className="h-5 w-5 animate-spin text-[#1677FF]" />正在读取资料库</div>
        ) : !knowledgeBase ? (
          <div className="flex flex-1 items-center justify-center px-6 text-center text-sm text-rose-600">{notice || "资料库读取失败"}</div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto bg-[#F5F9FE] p-4 sm:p-5">
            <p className="text-xs text-slate-600">事实资料 {knowledgeBase.assets.length} 条 · 可用 {health.usable} 条 · 待审核或冲突 {health.pendingReview + health.conflicted} 条</p>

            <div className="mt-4 flex items-center gap-1 border-b border-[#D8E7F7]">
              <button type="button" onClick={() => switchView("overview")} className={`inline-flex h-10 items-center gap-1.5 border-b-2 px-4 text-xs font-semibold transition ${activeView === "overview" ? "border-[#1677FF] text-[#0958D9]" : "border-transparent text-slate-500 hover:text-slate-800"}`}><ModuleIcon module="knowledge" className="h-3.5 w-3.5" />资料清单</button>
              <button type="button" onClick={() => switchView("personas")} className={`inline-flex h-10 items-center gap-1.5 border-b-2 px-4 text-xs font-semibold transition ${activeView === "personas" ? "border-[#1677FF] text-[#0958D9]" : "border-transparent text-slate-500 hover:text-slate-800"}`}><UsersRound className="h-3.5 w-3.5" />客群画像</button>
              <button type="button" onClick={() => switchView("import")} className={`inline-flex h-10 items-center gap-1.5 border-b-2 px-4 text-xs font-semibold transition ${activeView === "import" ? "border-[#1677FF] text-[#0958D9]" : "border-transparent text-slate-500 hover:text-slate-800"}`}><UploadCloud className="h-3.5 w-3.5" aria-hidden="true" />导入资料</button>
            </div>

            <div hidden={activeView !== "personas"}>
              <AudiencePersonaPanel knowledgeBase={knowledgeBase} canEdit={canEdit} saving={saving}
                onSave={savePersona} onDirtyChange={setPersonaDirty} loadStrategyAudience={loadStrategyAudience} />
            </div>
            {activeView === "overview" ? <>
            <div className="mt-4 space-y-4">
              <details className="rounded-lg border border-[#D8E7F7] bg-white p-4">
                <summary className="cursor-pointer text-sm font-semibold text-slate-800"><BookOpenCheck className="mr-2 inline h-4 w-4 text-[#1677FF]" />企业基础资料 · {knowledgeBase.subjectName}</summary>
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <Field label="主体名称"><input value={knowledgeBase.subjectName} disabled={!canEdit || saving} onChange={event => patchBase({ subjectName: event.target.value })} className="kb-input" /></Field>
                  <Field label="别名（每行一个）"><textarea value={knowledgeBase.aliases.join("\n")} disabled={!canEdit || saving} onChange={event => patchBase({ aliases: lines(event.target.value) })} className="kb-input min-h-20 resize-y" /></Field>
                  <Field label="产品"><textarea value={knowledgeBase.products.join("\n")} disabled={!canEdit || saving} onChange={event => patchBase({ products: lines(event.target.value) })} className="kb-input min-h-20 resize-y" /></Field>
                  <Field label="服务"><textarea value={knowledgeBase.services.join("\n")} disabled={!canEdit || saving} onChange={event => patchBase({ services: lines(event.target.value) })} className="kb-input min-h-20 resize-y" /></Field>
                  <Field label="目标受众"><textarea value={knowledgeBase.audiences.join("\n")} disabled={!canEdit || saving} onChange={event => patchBase({ audiences: lines(event.target.value) })} className="kb-input min-h-20 resize-y" /></Field>
                  <Field label="服务地域"><textarea value={knowledgeBase.regions.join("\n")} disabled={!canEdit || saving} onChange={event => patchBase({ regions: lines(event.target.value) })} className="kb-input min-h-20 resize-y" /></Field>
                  <Field label="主体概述" wide><textarea value={knowledgeBase.summary} disabled={!canEdit || saving} onChange={event => patchBase({ summary: event.target.value })} className="kb-input min-h-28 resize-y" /></Field>
                  <Field label="适用边界（每行一个）" wide><textarea value={knowledgeBase.boundaries.join("\n")} disabled={!canEdit || saving} onChange={event => patchBase({ boundaries: lines(event.target.value) })} className="kb-input min-h-24 resize-y" /></Field>
                </div>
              </details>

              <section className="rounded-lg border border-[#D8E7F7] bg-white p-4">
                <div className="flex items-center justify-between gap-3"><div className="flex items-center gap-2"><Plus className="h-4 w-4 text-[#1677FF]" /><h3 className="text-sm font-bold text-slate-900">{editingAssetId ? "编辑事实资料" : "新增事实资料"}</h3></div>{editingAssetId || assetChanged ? <button type="button" disabled={saving} onClick={cancelAsset} className="text-[11px] font-semibold text-slate-500 hover:text-[#0958D9]">取消本条编辑</button> : null}</div>
                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <Field label="资料类型"><select value={asset.kind} disabled={!canEdit || saving} onChange={event => updateAsset({ kind: event.target.value as GeoKnowledgeAssetKind })} className="kb-input">{KIND_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></Field>

                  <Field label="资料标题" wide><input value={asset.title} disabled={!canEdit || saving} onChange={event => updateAsset({ title: event.target.value })} placeholder="例如：服务认证或项目案例" className="kb-input" /></Field>
                  <Field label="资料内容" wide><textarea value={asset.content} disabled={!canEdit || saving} onChange={event => updateAsset({ content: event.target.value })} placeholder="填写可被文章准确引用的事实" className="kb-input min-h-28 resize-y" /></Field>
                  <details className="sm:col-span-2">
                    <summary className="cursor-pointer text-xs font-medium text-slate-600">来源、分类与审核状态</summary>
                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <Field label="审核状态"><select value={asset.status} disabled={!canEdit || saving} onChange={event => updateAsset({ status: event.target.value as GeoKnowledgeAssetStatus })} className="kb-input">{STATUS_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></Field>
                  <Field label="证据等级"><select value={asset.evidenceLevel} disabled={!canEdit || saving} onChange={event => updateAsset({ evidenceLevel: event.target.value as GeoEvidenceLevel })} className="kb-input">{EVIDENCE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></Field>
                  <Field label="标签"><input value={asset.tags} disabled={!canEdit || saving} onChange={event => updateAsset({ tags: event.target.value })} placeholder="认证、服务、地区" className="kb-input" /></Field>
                  <Field label="来源网址（每行一个）" wide><textarea value={asset.sourceUrls} disabled={!canEdit || saving} onChange={event => updateAsset({ sourceUrls: event.target.value })} placeholder="https://..." className="kb-input min-h-20 resize-y" /></Field>
                    </div>
                  </details>
                </div>
                <p className="mt-3 text-xs text-slate-500">填写后点击底部“保存到云端”，事实资料与基础信息会一起保存。</p>
              </section>
            </div>

            <section className="mt-4 overflow-hidden rounded-lg border border-[#D8E7F7] bg-white">
              <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3"><div><h3 className="text-sm font-bold text-slate-900">事实资料清单</h3><p className="mt-0.5 text-[11px] text-slate-500">冲突、过期、待审核和已归档资料不会进入文章生成。</p></div><span className="text-xs text-slate-400">{knowledgeBase.assets.length} 条</span></div>
              {knowledgeBase.assets.length === 0 ? <div className="px-4 py-10 text-center text-xs text-slate-400">尚未添加事实资料</div> : <div className="divide-y divide-slate-100">{knowledgeBase.assets.map(item => (
                <div key={item.id} className="grid gap-3 px-4 py-3 sm:grid-cols-[130px_minmax(0,1fr)_auto] sm:items-start">
                  <div><span className="rounded-md bg-blue-50 px-2 py-1 text-[10px] font-semibold text-[#0958D9]">{KIND_OPTIONS.find(option => option.value === item.kind)?.label || "其他"}</span><div className="mt-2 text-[10px] text-slate-400">{STATUS_OPTIONS.find(option => option.value === item.status)?.label || item.status}</div></div>
                  <div className="min-w-0"><div className="truncate text-xs font-semibold text-slate-800">{item.title}</div><p className="mt-1 line-clamp-2 text-[11px] leading-5 text-slate-500">{item.content}</p>{item.sourceUrls.length > 0 ? <div className="mt-1 inline-flex items-center gap-1 text-[10px] text-emerald-600"><Link2 className="h-3 w-3" />{item.sourceUrls.length} 个来源</div> : null}</div>
                  {canEdit ? <div className="flex items-center gap-1"><button type="button" disabled={saving} onClick={() => editAsset(item)} className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition hover:bg-blue-50 hover:text-[#0958D9]" aria-label={`编辑${item.title}`}><PencilLine className="h-3.5 w-3.5" /></button><button type="button" disabled={saving} onClick={() => removeAsset(item.id)} className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition hover:bg-rose-50 hover:text-rose-600" aria-label={`删除${item.title}`}><Trash2 className="h-3.5 w-3.5" /></button></div> : null}
                </div>
              ))}</div>}
            </section>
            </> : activeView === "import" ? (
              <div className="mt-4">
                <KnowledgeImportPanel
                  key={JSON.stringify([clientId, teamId])}
                  clientId={clientId}
                  teamId={teamId}
                  canEdit={canEdit}
                  onUnsavedChange={setImportDirty}
                  onCreateArticle={createArticle}
                  onCommitted={(nextKnowledgeBase, nextVersions) => {
                    const base = normalizeClientKnowledgeBase(nextKnowledgeBase, { subjectType, subjectName })
                    setKnowledgeBase(base)
                    setSavedBase(base)
                    setVersions(nextVersions)
                    setDirty(false)
                    setNotice("审核通过的资料已同步到云端")
                  }}
                />
              </div>
            ) : null}
          </div>
        )}

        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-white px-4 py-3 sm:px-5">
          <p className={`min-h-4 text-[11px] ${notice.includes("失败") || notice.includes("其他设备") ? "text-rose-600" : "text-slate-500"}`} role="status">{loading ? "正在读取资料库" : saving ? "正在保存到云端…" : notice || (hasUnsavedChanges ? "有未保存修改" : canEdit ? "所有修改已保存到云端" : "当前为只读资料库")}</p>
          <div className="flex items-center gap-2"><button type="button" onClick={close} disabled={saving} className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-600">关闭</button>{canEdit && knowledgeBase && activeView === "overview" ? <button type="button" onClick={() => void save()} disabled={saving || !(dirty || assetChanged)} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#1677FF] hover:bg-[#0958D9] px-4 text-xs font-semibold text-white disabled:opacity-50">{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}保存到云端</button> : null}</div>
        </footer>
      </div>
      <style jsx global>{`.kb-input{width:100%;min-height:2.5rem;border:1px solid #dbe7f3;border-radius:.5rem;background:#f8fbff;padding:.6rem .75rem;font-size:.75rem;line-height:1.25rem;color:#1e293b;outline:none;transition:border-color .15s,box-shadow .15s,background .15s}.kb-input:focus{border-color:#69b1ff;background:#fff;box-shadow:0 0 0 3px rgba(22,119,255,.1)}.kb-input:disabled{cursor:not-allowed;background:#f1f5f9;color:#64748b}`}</style>
    </div>
  )
}

function Field({ label, wide = false, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return <label className={`text-[11px] font-medium text-slate-500 ${wide ? "sm:col-span-2" : ""}`}><span className="mb-1 block">{label}</span>{children}</label>
}
