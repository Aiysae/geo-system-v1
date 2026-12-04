"use client"

import Link from "next/link"
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react"
import { useRouter } from "next/navigation"
import {
  ArrowDown, ArrowRight, ArrowUp, Check, CheckCircle2, CircleHelp,
  ChevronDown, ExternalLink, FileText, Globe2, History, Loader2, Monitor,
  Plus, RefreshCw, Save, ShieldCheck, Smartphone, Sparkles, Trash2, UploadCloud,
} from "lucide-react"
import { KnowledgeImportPanel } from "@/components/knowledge/knowledge-import-panel"
import { SitePresentation } from "@/components/premium-site/site-presentation"
import { visibleSitePages } from "@/components/premium-site/site-content"
import type { BuilderField, BuilderGenerateInput, BuilderJob, BuilderView } from "@/lib/premium-site/builder-types"
import { PublicAuthorizationFields } from "@/app/premium-public/manage-brand-form"
import type { ManageSiteView } from "@/lib/premium-public/types"
import { resolveSiteFeatures, sectionLabels, type SiteFeatures, type SiteImage, type SiteLayout } from "@/lib/premium-site/types"
import { buildWorkspaceResultUrl } from "@/lib/workspace-navigation"
import { buildPremiumWorkspaceUrl } from "@/lib/premium/workspace-navigation"
import { SiteImageUpload } from "./site-image-upload"
import { HostingControls, type HostingView } from "./hosting-controls"

const fieldClass = "geo-control mt-1.5 block px-3 py-2 text-sm font-normal"
const buttonClass = "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-border bg-white px-3 py-2 text-sm font-medium text-foreground transition hover:border-primary hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50"
const primaryClass = "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground transition hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50"
const focusClass = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
const summaryClass = `flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium ${focusClass}`
const fieldNames: Record<BuilderField, string> = { intro: "首页简介", products: "产品与服务", cases: "客户案例", about: "企业介绍" }
const steps = [
  { label: "创建网站", shortLabel: "创建", detail: "整理资料，选择功能" },
  { label: "预览与修改", shortLabel: "预览", detail: "检查电脑与手机效果" },
  { label: "确认发布", shortLabel: "发布", detail: "审核后对外开放" },
] as const

const initialFeatures: SiteFeatures = { cities: false, chat: false, news: false, newsAdmin: false, thirdParty: false }

function featurePatch(layout: SiteLayout, features: SiteFeatures): Partial<SiteLayout> {
  return { features: { ...features, newsAdmin: features.news && features.newsAdmin }, chat: features.chat, nav: layout.nav.map(item => item.key === "news" ? { ...item, visible: features.news } : item) }
}

class BuilderRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

async function readJson<T>(endpoint: string, init?: RequestInit): Promise<T> {
  const response = await fetch(endpoint, { cache: "no-store", credentials: "same-origin", ...init })
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload) throw new BuilderRequestError(payload?.error || "请求结果尚未确认，请刷新状态后重试。", response.status)
  return payload as T
}

function dateLabel(value: string) {
  return new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
}

function receiptLabel(job: BuilderJob) {
  if (job.receipt.status === "released") return `已退回 ${job.credits} 分`
  if (job.receipt.status === "settled") return `已结算 ${job.credits} 分`
  return `已预留 ${job.credits} 分`
}

export function SiteBuilder({ userId, clientId, teamId, siteId, canEdit = true, canGenerate = true, articles, settingsOnly = false }: {
  userId: string
  clientId: string
  teamId?: string
  siteId?: string
  canEdit?: boolean
  canGenerate?: boolean
  articles: { id: string; title: string; body: string }[]
  settingsOnly?: boolean
}) {
  const router = useRouter()
  const scopeQuery = new URLSearchParams({ ...(teamId ? { teamId } : {}), ...(siteId ? { siteId } : {}) })
  const teamQuery = scopeQuery.size ? "?" + scopeQuery : ""
  const endpoint = `/api/account/premium/${encodeURIComponent(clientId)}/site/builder${teamQuery}`
  const editorHref = buildPremiumWorkspaceUrl("site", clientId, teamId) + (siteId ? `${teamId ? "&" : "?"}siteId=${encodeURIComponent(siteId)}` : "")
  const imageBase = `/api/account/premium/${encodeURIComponent(clientId)}/site/images`
  const materialsEndpoint = `/api/premium-public/manage/${encodeURIComponent(clientId)}${teamQuery}`
  const storageScope = `${userId}:${clientId}${teamId ? `:team:${teamId}` : ""}${siteId ? `:site:${siteId}` : ""}`
  const storageKey = `premium-site-builder:${storageScope}:pending`
  const draftStorageKey = `premium-site-builder:${storageScope}:unsaved`
  const draftVersionRef = useRef(0)
  const editRevisionRef = useRef(0)
  const lock = useRef(false)
  const pendingRef = useRef<BuilderGenerateInput | null>(null)
  const dirtyRef = useRef(false)
  const [view, setView] = useState<BuilderView | null>(null)
  const [materials, setMaterials] = useState<ManageSiteView | null>(null)
  const [layout, setLayout] = useState<SiteLayout | null>(null)
  const [step, setStep] = useState(0)
  const [brief, setBrief] = useState("")
  const [pending, setPending] = useState<BuilderGenerateInput | null>(null)
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [settingsConflict, setSettingsConflict] = useState(false)
  const [draftConflict, setDraftConflict] = useState(false)
  const [autoSavePaused, setAutoSavePaused] = useState(false)
  const [editingField, setEditingField] = useState<BuilderField>("intro")
  const [editingPage, setEditingPage] = useState<string | null>(null)
  const [features, setFeatures] = useState<SiteFeatures>(initialFeatures)
  const [notice, setNotice] = useState("")
  const [dirty, setDirty] = useState(false)
  const [approved, setApproved] = useState(false)
  const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop")
  const [reload, setReload] = useState(0)
  const [hostingRefresh, setHostingRefresh] = useState(0)

  const completeGeneratedSite = useCallback(async (next: BuilderView, request: BuilderGenerateInput | null) => {
    const job = request && next.jobs.find(item => item.requestId === request.requestId)
    if (!job || job.status !== "succeeded" || request?.field || !next.draft) return { view: next, message: "" }
    const messages: string[] = []
    let prepared = next
    try {
      const images = await readJson<{ view: BuilderView; message: string }>(`/api/account/premium/${encodeURIComponent(clientId)}/site/auto-images${teamQuery}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ version: next.draft.version }),
      })
      prepared = images.view
      messages.push(images.message)
    } catch { messages.push("网站已生成，自动配图尚未完成；可在预览页重试。") }
    if (!siteId && (resolveSiteFeatures(prepared.draft?.layout || prepared.liveLayout).cities || resolveSiteFeatures(prepared.draft?.layout || prepared.liveLayout).thirdParty)) {
      try {
        await readJson(`/api/account/premium/${encodeURIComponent(clientId)}/site/satellites${teamQuery}`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "sync", version: prepared.draft?.version }),
        })
        window.dispatchEvent(new Event("site:collection-refresh"))
        messages.push("独立站草稿已整理，可在上方切换后预览发布。")
      } catch { messages.push("网站已保存，独立站尚未整理；可点击上方“整理独立站”重试。") }
    }
    return { view: prepared, message: messages.filter(Boolean).join(" ") }
  }, [clientId, siteId, teamQuery])

  const rememberRequest = useCallback((request: BuilderGenerateInput | null) => {
    pendingRef.current = request
    setPending(request)
    try {
      if (request) sessionStorage.setItem(storageKey, JSON.stringify(request))
      else sessionStorage.removeItem(storageKey)
    } catch { /* Server jobs still provide recovery when browser storage is unavailable. */ }
  }, [storageKey])

  const applyView = useCallback((next: BuilderView, replaceDraft = false) => {
    setView(next)
    if (replaceDraft || !dirtyRef.current) {
      setLayout(next.draft?.layout || next.liveLayout)
      draftVersionRef.current = next.draft?.version || 0
      setDraftConflict(false)
      dirtyRef.current = false
      setDirty(false)
      setApproved(false)
    } else if ((next.draft?.version || 0) !== draftVersionRef.current) {
      setDraftConflict(true)
    }
    const request = pendingRef.current
    const job = request && next.jobs.find(item => item.requestId === request.requestId)
    if (job && job.status !== "generating") {
      rememberRequest(null)
      if (job.status === "succeeded") {
        setStep(1)
        setEditingPage(null)
        setFeatures(resolveSiteFeatures(next.draft?.layout || next.liveLayout))
        setNotice("网站草稿已保存。请预览并检查内容，再确认发布。")
      } else setError(job.issue || "本次生成未完成，请重试生成。")
    }
  }, [rememberRequest])

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      let recovered: BuilderGenerateInput | null = null
      try {
        const stored = JSON.parse(sessionStorage.getItem(storageKey) || "null") as BuilderGenerateInput | null
        if (canEdit && canGenerate && stored?.action === "builderGenerate" && typeof stored.requestId === "string" && Number.isSafeInteger(stored.version)) recovered = stored
      } catch { /* A server draft is authoritative if a local request is unavailable. */ }
      pendingRef.current = recovered
      try {
        const [loaded, sourceView] = await Promise.all([
          readJson<BuilderView>(endpoint, { signal: controller.signal }),
          readJson<ManageSiteView>(materialsEndpoint, { signal: controller.signal }),
        ])
        if (controller.signal.aborted) return
        let next = loaded
        const recoveredJob = recovered && loaded.jobs.find(job => job.requestId === recovered.requestId)
        if (recoveredJob?.status === "succeeded") {
          lock.current = true; setBusy("finishing")
          try {
            const completed = await completeGeneratedSite(loaded, recovered)
            next = completed.view
            if (controller.signal.aborted) return
            if (completed.message) setNotice(completed.message)
          } finally { lock.current = false; setBusy("") }
        }
        setPending(recovered)
        setMaterials(sourceView)
        setError("")
        setStep(next.draft || (!canEdit && next.config.siteId) ? 1 : 0)
        applyView(next, true)
        setFeatures(next.draft || next.config.enabled ? resolveSiteFeatures(next.draft?.layout || next.liveLayout) : initialFeatures)
        try {
          const recovered = JSON.parse(sessionStorage.getItem(draftStorageKey) || "null") as { version?: number; layout?: SiteLayout } | null
          const local = recovered?.layout
          if (canEdit && local && Number.isSafeInteger(recovered?.version) && Object.keys(fieldNames).every(key => typeof local[key as BuilderField] === "string") && Array.isArray(local.nav) && ["editorial", "catalog", "plain"].includes(local.theme)) {
            if (JSON.stringify(local) !== JSON.stringify(next.draft?.layout || next.liveLayout)) {
              setLayout(local); dirtyRef.current = true; setDirty(true)
              draftVersionRef.current = recovered!.version!; setDraftConflict(recovered!.version !== (next.draft?.version || 0))
              setNotice("已恢复离开前的未保存修改，请核对后继续。")
            } else sessionStorage.removeItem(draftStorageKey)
          }
        } catch { /* The server draft remains available if recovery storage is unavailable. */ }
      } catch (cause) {
        if (!controller.signal.aborted) {
          setPending(recovered)
          setError(cause instanceof Error ? cause.message : "建站工作台读取失败，请重新载入。")
        }
      }
    }
    void load()
    return () => controller.abort()
  }, [endpoint, materialsEndpoint, storageKey, draftStorageKey, applyView, reload, canEdit, canGenerate, completeGeneratedSite])

  const generating = Boolean(view?.jobs.some(job => job.status === "generating"))
  const blocked = !canEdit || Boolean(busy || generating || pending)
  const materialsDirty = Boolean(view && materials && (
    view.config.displayName !== materials.config.displayName
    || view.config.contact !== materials.config.contact
    || JSON.stringify(view.config.approvedSources) !== JSON.stringify(materials.config.approvedSources)
  ))

  useEffect(() => {
    if (!generating && !pending) return
    const controller = new AbortController()
    const timer = window.setInterval(() => {
      if (lock.current) return
      void readJson<BuilderView>(endpoint, { signal: controller.signal })
        .then(async next => {
          if (controller.signal.aborted) return
          const request = pendingRef.current
          const complete = request && next.jobs.find(item => item.requestId === request.requestId)?.status === "succeeded"
          if (!complete) { applyView(next); return }
          lock.current = true; setBusy("finishing")
          try {
            const result = await completeGeneratedSite(next, request)
            applyView(result.view, true)
            if (result.message) setNotice(result.message)
          } finally { lock.current = false; setBusy("") }
        })
        .catch(() => { /* Keep the saved request available for a deliberate retry. */ })
    }, 3000)
    return () => { controller.abort(); window.clearInterval(timer) }
  }, [generating, pending, endpoint, applyView, completeGeneratedSite])

  async function refreshState() {
    if (lock.current) return
    setError("")
    try { applyView(await readJson<BuilderView>(endpoint)) }
    catch (cause) { setError(cause instanceof Error ? cause.message : "状态读取失败，请重试。") }
  }

  async function refreshMaterials() {
    try {
      const [next, sourceView] = await Promise.all([readJson<BuilderView>(endpoint), readJson<ManageSiteView>(materialsEndpoint)])
      applyView(next)
      setMaterials(current => current ? { ...sourceView, config: {
        ...current.config,
        approvedSources: current.config.approvedSources.filter(ref => sourceView.sources.some(source => source.assetId === ref.assetId && source.version === ref.version)),
      } } : sourceView)
      setNotice("新资料已入库，可在资料设置中查看。")
    } catch (cause) { setError(cause instanceof Error ? cause.message : "资料读取失败，请重试。") }
  }

  async function reloadPublicSettings() {
    if (lock.current) return
    lock.current = true
    setBusy("settingsReload")
    try {
      const [next, sourceView] = await Promise.all([readJson<BuilderView>(endpoint), readJson<ManageSiteView>(materialsEndpoint)])
      applyView(next)
      setMaterials(sourceView)
      setSettingsConflict(false)
      setError("")
      setNotice("已重新载入最新公开设置，请重新检查资料选择后保存。")
    } catch (cause) { setError(cause instanceof Error ? cause.message : "公开设置读取失败，请重试。") }
    finally { lock.current = false; setBusy("") }
  }

  function editLayout(changes: Partial<SiteLayout>) {
    if (!canEdit) return
    if (changes.features) setFeatures(changes.features)
    setLayout(current => current ? { ...current, ...changes } : current)
    dirtyRef.current = true
    editRevisionRef.current += 1
    setDirty(true)
    setAutoSavePaused(false)
    setApproved(false)
    setNotice("")
  }

  function openStep(index: number) {
    if (busy === "upload") return
    setStep(index)
    window.requestAnimationFrame(() => document.getElementById(`site-step-${index}`)?.focus())
  }

  function selectPreviewPage(slug: string | null) {
    if (busy === "upload") return
    setEditingPage(slug)
  }

  async function uploadImage(file: File): Promise<SiteImage> {
    if (!canEdit || lock.current || draftConflict) throw new Error("请先处理当前保存状态，再上传图片。")
    lock.current = true
    setBusy("upload"); setError(""); setNotice(""); setApproved(false)
    try {
      const response = await fetch(`${imageBase}${teamQuery}`, {
        method: "POST", credentials: "same-origin", body: file,
        headers: { "Content-Type": file.type, "X-File-Name": encodeURIComponent(file.name) },
      })
      const payload = await response.json().catch(() => null)
      if (!response.ok) {
        const detail = typeof payload?.error === "string" ? payload.error : ""
        const message = response.status === 401 ? "登录已过期，请重新登录后上传。"
          : response.status === 403 ? "当前账号没有上传权限，请联系管理员。"
          : [400, 413, 415].includes(response.status) && detail ? detail
          : response.status === 413 ? "图片超过 12MB，请压缩后重新选择。"
          : response.status === 400 || response.status === 415 ? "图片格式不受支持，请选择有效的 JPG、PNG 或 WebP 图片。"
          : "图片上传未完成，请重新选择图片后重试。"
        throw new BuilderRequestError(message, response.status)
      }
      if (typeof payload?.image?.assetId !== "string" || typeof payload.image.alt !== "string") throw new Error("invalid image response")
      return payload.image as SiteImage
    } catch (cause) {
      if (cause instanceof BuilderRequestError) throw cause
      throw new Error("图片上传未完成，请检查连接后重新选择图片。")
    } finally { lock.current = false; setBusy("") }
  }

  async function matchImages() {
    if (!canEdit || lock.current || dirty || draftConflict || !view?.draft) return
    lock.current = true; setBusy("images"); setError(""); setNotice("")
    try {
      const result = await readJson<{ view: BuilderView; message: string }>(`/api/account/premium/${encodeURIComponent(clientId)}/site/auto-images${teamQuery}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ version: view.draft.version }),
      })
      applyView(result.view, true); setNotice(result.message)
    } catch (cause) { setError(cause instanceof Error ? cause.message : "自动配图未完成，请重试。") }
    finally { lock.current = false; setBusy("") }
  }

  async function persistMaterials() {
    if (!materials || !view) throw new Error("企业资料尚在载入，请稍后重试。")
    const { revision, displayName, contact, approvedSources } = materials.config
    const saved = await readJson<ManageSiteView>(materialsEndpoint, {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision, displayName, contact, approvedSources, enabled: view.config.enabled }),
    })
    setMaterials(saved)
    setSettingsConflict(false)
    return saved
  }

  async function saveMaterials(event: FormEvent) {
    event.preventDefault()
    if (!canEdit || lock.current || !materials || !view) return
    lock.current = true
    setBusy("materials"); setError(""); setNotice("")
    try {
      const saved = await persistMaterials()
      applyView(await readJson<BuilderView>(endpoint))
      setStep(0)
      setNotice(saved.config.approvedSources.length ? "资料设置已保存。" : "资料设置已保存，已撤回原文的公开授权。")
      router.refresh()
    } catch (cause) {
      if (cause instanceof BuilderRequestError && cause.status === 409) setSettingsConflict(true)
      setError(cause instanceof Error ? cause.message : "资料授权保存失败，请重试。")
    }
    finally { lock.current = false; setBusy("") }
  }

  const saveDraft = useCallback(async (automatic = false): Promise<boolean> => {
    if (!canEdit || lock.current || !layout || draftConflict) return false
    const editingRevision = editRevisionRef.current
    lock.current = true
    setBusy(automatic ? "autosave" : "save"); setError(""); setNotice("")
    try {
      const next = await readJson<BuilderView>(endpoint, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "builderEdit", version: draftVersionRef.current, layout }),
      })
      if (editingRevision === editRevisionRef.current) {
        applyView(next, true)
        try { sessionStorage.removeItem(draftStorageKey) } catch { /* Cloud save succeeded. */ }
      } else {
        // Edits made during this save belong to the next draft version.
        draftVersionRef.current = next.draft?.version || 0
        setView(next)
      }
      setAutoSavePaused(false)
      setNotice("草稿已保存；确认发布后才更新官网。")
      return true
    } catch (cause) {
      setDraftConflict(cause instanceof BuilderRequestError && cause.status === 409)
      setAutoSavePaused(true)
      setError(cause instanceof Error ? cause.message : "草稿保存失败，修改仍保留在当前页面，请重试。")
      return false
    } finally { lock.current = false; setBusy("") }
  }, [applyView, draftConflict, draftStorageKey, endpoint, layout, canEdit])

  useEffect(() => {
    if (!dirty || blocked || materialsDirty || !view?.config.siteId || draftConflict || autoSavePaused) return
    const timer = window.setTimeout(() => void saveDraft(true), 1200)
    return () => window.clearTimeout(timer)
  }, [dirty, blocked, materialsDirty, view?.config.siteId, draftConflict, autoSavePaused, saveDraft])

  useEffect(() => {
    if (!dirty || !layout) return
    try { sessionStorage.setItem(draftStorageKey, JSON.stringify({ version: draftVersionRef.current, layout })) } catch { /* Keep navigation protection when storage is unavailable. */ }
  }, [dirty, layout, view?.draft?.version, draftStorageKey])

  useEffect(() => {
    if (!dirty && !materialsDirty && busy !== "upload") return
    const unload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = "" }
    const leave = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null
      if (!link || link.target === "_blank" || link.getAttribute("href")?.startsWith("#")) return
      const message = busy === "upload" ? "图片正在上传，离开后可能需要重新上传。确认离开？" : "仍有未保存修改，确认离开？网站正文会在本次浏览器会话中保留，公开资料选择需重新确认。"
      if (!window.confirm(message)) { event.preventDefault(); event.stopPropagation() }
    }
    window.addEventListener("beforeunload", unload); document.addEventListener("click", leave, true)
    return () => { window.removeEventListener("beforeunload", unload); document.removeEventListener("click", leave, true) }
  }, [dirty, materialsDirty, busy])

  async function reloadDraft() {
    if (lock.current || !window.confirm("载入最新草稿会替换当前未保存修改。确认继续？")) return
    lock.current = true; setBusy("reload")
    try {
      applyView(await readJson<BuilderView>(endpoint), true)
      try { sessionStorage.removeItem(draftStorageKey) } catch { /* Latest server version is already loaded. */ }
      setAutoSavePaused(false); setError(""); setNotice("已载入最新草稿。")
    } catch (cause) { setError(cause instanceof Error ? cause.message : "草稿读取失败，请重试。") }
    finally { lock.current = false; setBusy("") }
  }

  async function generate(field?: BuilderField, retry?: BuilderGenerateInput) {
    if (!canEdit || !canGenerate || lock.current || !view || (!retry && (generating || pending || dirty || draftConflict || settingsConflict))) return
    let request = retry || null
    lock.current = true
    setBusy(retry ? "generate" : "prepare"); setError(""); setNotice(""); setApproved(false)
    try {
      if (!request) {
        if (materialsDirty) await persistMaterials()
        const prepared = await readJson<BuilderView>(endpoint, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "builderPrepare" }),
        })
        applyView(prepared, true)
        setMaterials(current => current ? { ...current, config: prepared.config } : current)
        request = { action: "builderGenerate", requestId: crypto.randomUUID(), version: prepared.draft?.version || 0, brief: brief.trim(),
          ...(field ? { field } : { features }) }
        rememberRequest(request)
        setBusy("generate")
      }
      const requestId = request.requestId
      const next = await readJson<BuilderView>(endpoint, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
      })
      const job = next.jobs.find(item => item.requestId === requestId)
      const completed = await completeGeneratedSite(next, request)
      applyView(completed.view, true)
      if (completed.message) setNotice(completed.message)
      if (job?.status === "failed") setError(job.issue || "本次生成未完成，请查看生成记录后重试。")
      else if (job?.status === "generating") setNotice("网站正在生成，刷新页面后仍可查看进度。")
    } catch (cause) {
      if (!request) {
        if (cause instanceof BuilderRequestError && cause.status === 409) setSettingsConflict(true)
        setError(cause instanceof Error ? cause.message : "资料整理未完成，请重试。")
        return
      }
      let confirmed = false
      const requestId = request.requestId
      try {
        const next = await readJson<BuilderView>(endpoint)
        const job = next.jobs.find(item => item.requestId === requestId)
        const completed = await completeGeneratedSite(next, request)
        applyView(completed.view)
        if (completed.message) setNotice(completed.message)
        confirmed = Boolean(job)
        if (job?.status === "succeeded") return
      } catch { /* Preserve the same request id until the server result is confirmed. */ }
      if (!confirmed && cause instanceof BuilderRequestError && cause.status >= 400 && cause.status < 500) rememberRequest(null)
      setError(cause instanceof Error ? cause.message : "连接中断，本次请求已保留，请刷新状态或重试本次生成。")
    } finally {
      lock.current = false; setBusy("")
      window.dispatchEvent(new Event("credits:refresh"))
    }
  }

  async function publish() {
    if (!canEdit || lock.current || !view?.draft || !layout?.intro.trim() || dirty || materialsDirty || draftConflict || !approved) return
    lock.current = true
    setBusy("publish"); setError(""); setNotice("")
    try {
      const next = await readJson<BuilderView>(endpoint, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "builderPublish", version: view.draft.version, liveRevision: view.liveRevision }),
      })
      applyView(next, true)
      setMaterials(current => current ? { ...current, config: next.config } : current)
      setStep(2)
      setNotice("网站内容已发布，正在检查公网访问。发布未扣除积分。")
      try {
        const hosting = await readJson<HostingView>(`/api/account/premium/${encodeURIComponent(clientId)}/site/deployment${teamQuery}`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "deploy" }),
        })
        setNotice(hosting.status === "live" ? "网站已上线，域名和 HTTPS 检查通过。发布未扣除积分。" : "网站内容已发布；公网访问状态请看下方“自动上线”。无需重新生成或扣分。")
      } catch { setNotice("网站内容已发布；公网访问检查尚未完成，可在下方重试。无需重新生成或扣分。") }
      setHostingRefresh(value => value + 1)
      window.dispatchEvent(new Event("site:collection-refresh"))
      router.refresh()
    } catch (cause) { setError(cause instanceof Error ? cause.message : "发布结果尚未确认，请刷新状态。") }
    finally { lock.current = false; setBusy("") }
  }

  const latestJob = view?.jobs[0]
  const currentPublished = Boolean(view?.config.enabled && view.draft && view.draft.publishedVersion === view.draft.version)
  const staleSources = Boolean(view?.draft?.sources.some(ref => !view.sources.some(source => source.assetId === ref.assetId && source.version === ref.version)))
  const missingIntro = !layout?.intro.trim()
  const preparation = view?.preparation
  const sourceCount = preparation?.sourceCount ?? view?.sources.length ?? 0

  if (settingsOnly) return <section className="geo-panel space-y-4 p-5">
    <h2 className="font-semibold">客服与客户留资</h2>
    <p className="text-sm leading-6 text-muted-foreground">修改自动存为网站草稿，预览并确认发布后对访客生效。</p>
    {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
    {draftConflict && <p role="alert" className="text-sm text-amber-800">另一处已更新草稿，自动保存已暂停。<button type="button" onClick={() => void reloadDraft()} className="ml-2 underline">载入最新草稿</button></p>}
    {view?.config.siteId && layout ? <>
      <fieldset disabled={!canEdit || (blocked && busy !== "autosave")}><ReceptionSettings layout={layout} patch={editLayout} /></fieldset>
      <div className="flex flex-wrap items-center gap-4 text-sm"><button type="button" disabled={blocked || draftConflict || !dirty} onClick={() => void saveDraft()} className={buttonClass}>{autoSavePaused ? "重试保存" : "保存设置草稿"}</button><span aria-live="polite" className={dirty ? "text-amber-800" : "text-emerald-800"}>{busy === "autosave" ? "正在保存…" : dirty ? "有未保存修改" : notice || "草稿已保存"}</span><Link href={editorHref} className="text-primary hover:underline">预览并确认发布</Link></div>
    </> : <p className="text-sm text-muted-foreground">{view ? <>生成网站后即可配置客服与留资。<Link href={editorHref} className={`ml-2 text-primary hover:underline ${focusClass}`}>前往创建网站</Link></> : "载入网站设置…"}</p>}
  </section>

  return <section className="geo-panel overflow-hidden" id="site-builder" aria-label="AI 企业官网工作台">
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border p-5">
      <div><h2 className="flex items-center gap-2 font-semibold"><Globe2 className="h-5 w-5 text-primary" />{!view ? "载入网站状态…" : view.config.enabled ? (dirty || (view.draft && !currentPublished) ? "已发布 · 有未发布更改" : "网站已发布") : "创建企业官网"}</h2><p className="mt-2 text-xs leading-5 text-muted-foreground">使用当前客户资料生成网站，预览满意后再发布。</p></div>
      {view?.config.enabled && <a className={`inline-flex items-center gap-1.5 text-sm text-primary hover:underline ${focusClass}`} href={`/premium-public/${view.config.siteId}`} target="_blank" rel="noreferrer">查看线上版本 <ExternalLink className="h-3.5 w-3.5" /></a>}
    </div>

    <nav className="grid grid-cols-3 border-b border-border bg-[#fbfdff]" aria-label="官网创建步骤">
      {steps.map((item, index) => <button key={item.label} type="button" onClick={() => openStep(index)} aria-current={step === index ? "step" : undefined}
        disabled={!view || busy === "upload" || (index >= 1 && !view.config.siteId)}
        className={`flex min-w-0 items-center gap-3 border-b-2 px-3 py-4 text-left transition focus-visible:outline-2 focus-visible:outline-offset-[-4px] focus-visible:outline-primary disabled:opacity-40 sm:px-5 ${step === index ? "border-primary bg-secondary/50" : "border-transparent hover:bg-secondary/30"}`}>
        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${step === index ? "bg-primary text-white" : "border border-border bg-white text-muted-foreground"}`}>{index + 1}</span>
        <span className="min-w-0"><span className={`block text-sm font-semibold ${step === index ? "text-secondary-foreground" : "text-foreground"}`}><span className="sm:hidden">{item.shortLabel}</span><span className="hidden sm:inline">{item.label}</span></span><span className="mt-1 hidden text-[11px] text-muted-foreground sm:block">{item.detail}</span></span>
      </button>)}
    </nav>

    {(error || notice || draftConflict || pending || generating || busy === "prepare" || (materialsDirty && step !== 0)) && <div className="space-y-2 border-b border-border px-5 py-3 text-sm" aria-live="polite">
      {draftConflict && <div className="space-y-2 text-amber-800" role="alert"><p>草稿已在另一处更新，已暂停自动保存。当前修改仍保留，先复制需要保留的内容，再载入最新草稿核对。</p><button type="button" disabled={Boolean(busy)} onClick={() => void reloadDraft()} className="font-medium underline">载入最新草稿</button></div>}
      {error && <div className="text-rose-700" role="alert"><p>{error} <button type="button" className="font-medium underline" disabled={Boolean(busy)} onClick={() => settingsConflict ? void reloadPublicSettings() : view ? void refreshState() : setReload(value => value + 1)}>{settingsConflict ? "重新载入公开设置" : view ? "刷新状态" : "重新载入"}</button></p>{settingsConflict && <p className="mt-1 text-xs leading-5">重新载入会以最新保存的公开设置替换当前资料表单。</p>}</div>}
      {notice && !error && <p className="flex items-start gap-2 text-emerald-800"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />{notice}</p>}
      {materialsDirty && step !== 0 && <p className="text-amber-800">资料设置有未保存修改，请先<button type="button" onClick={() => openStep(0)} className={`mx-1 font-medium underline ${focusClass}`}>返回创建网站</button>保存，再发布。</p>}
      {busy === "prepare" && <p className="flex items-center gap-2 text-primary"><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />正在整理当前客户资料…</p>}
      {generating && !pending && <p className="flex items-center gap-2 text-primary"><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />网站草稿正在生成，完成后自动更新。</p>}
      {pending && <div className="flex flex-wrap items-center gap-3 text-[#0958d9]">
        {busy === "generate" || generating ? <p className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />正在生成网站草稿，完成后自动更新。</p> : <><span>正在确认本次生成结果，已保留请求，重试会复用本次扣分记录。</span><button type="button" className="font-semibold underline" disabled={!canEdit || !canGenerate || Boolean(busy)} onClick={() => void generate(undefined, pending)}>重试本次生成</button></>}
      </div>}
    </div>}

    {!view || !materials || !layout ? <div className="flex min-h-64 items-center justify-center gap-2 p-5 text-sm text-muted-foreground" role="status"><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />载入网站草稿与品牌资料…</div> : <>
      {step === 0 && <div className="space-y-6 p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div><h3 id="site-step-0" tabIndex={-1} className={`text-lg font-semibold ${focusClass}`}>用现有资料，生成你的官网</h3><p className="mt-2 text-sm leading-6 text-muted-foreground">自动整理当前客户的企业介绍、产品服务和官网资料。选好功能后，即可生成完整网站。</p></div>
          {view.draft && <button type="button" className={buttonClass} onClick={() => openStep(1)}>{canEdit ? "继续编辑已有草稿" : "查看已有草稿"}<ArrowRight className="h-4 w-4" /></button>}
        </div>

        <div className="rounded-xl border border-border bg-[#f8fbff] px-4 py-4 sm:px-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3"><div className="rounded-lg border border-[#c7d8eb] bg-white p-2.5 text-primary"><FileText className="h-5 w-5" /></div><div className="min-w-0"><p className="break-words text-sm font-semibold">{view.config.displayName || materials.config.displayName || "当前客户"}</p><p className="mt-1 text-xs leading-5 text-muted-foreground">{sourceCount ? `已找到 ${sourceCount} 条可用资料，生成时自动整理` : "生成时将整理当前客户已有资料"}</p></div></div>
            <Link className={`inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline ${focusClass}`} href={buildWorkspaceResultUrl({ clientId, teamId, view: "knowledge-base" })}>管理企业资料<ExternalLink className="h-3.5 w-3.5" /></Link>
          </div>
          {(view.sources.length > 0 || preparation?.hasOfficialStrategy) && <div className="mt-4 border-t border-border pt-3 text-xs leading-6 text-muted-foreground">
            {preparation?.hasOfficialStrategy && <p className="flex items-center gap-1.5"><Check className="h-3.5 w-3.5 text-primary" />已包含官网栏目资料</p>}
            {view.sources.slice(0, 3).map(source => <p key={source.assetId} className="flex items-start gap-1.5"><Check className="mt-1.5 h-3.5 w-3.5 shrink-0 text-primary" /><span className="min-w-0 break-words">{source.title}</span></p>)}
            {view.sources.length > 3 && <p className="pl-5">及其他 {view.sources.length - 3} 条资料</p>}
          </div>}
        </div>

        <FeatureSelection features={features} onChange={setFeatures} disabled={blocked || !canGenerate} cityCount={preparation?.cityCount} thirdPartyCount={preparation?.thirdPartyCount} standalone={Boolean(siteId)} />

        <label className="block text-sm font-medium">补充要求 <span className="font-normal text-muted-foreground">（选填）</span><textarea value={brief} onChange={event => setBrief(event.target.value)} disabled={blocked || !canGenerate} maxLength={600} rows={3} placeholder="例如：面向采购负责人，突出产品应用和服务地域，表达简洁务实。" className={fieldClass} /></label>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-3 border-t border-border pt-5">
          <button type="button" className={`${primaryClass} min-h-11 px-6`} disabled={blocked || !canGenerate || dirty || draftConflict || settingsConflict || view.credits.available < view.prices.whole} onClick={() => void generate()}>
            {busy === "prepare" || busy === "generate" || generating ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <Sparkles className="h-4 w-4" />}{busy === "prepare" ? "正在整理资料…" : busy === "generate" || generating ? "正在生成网站…" : view.draft ? "按所选功能重新生成" : "一键生成网站"}
          </button>
          <p className="text-xs leading-5 text-muted-foreground">本次生成 {view.prices.whole} 积分 · 编辑、上传图片、预览和发布免费</p>
        </div>
        <p className="-mt-3 text-xs leading-5 text-muted-foreground">生成后自动匹配已有企业图片；也可在预览中上传或替换。{view.draft && "重新生成会替换当前草稿；确认发布后才更新线上网站。"}</p>
        {dirty && <p className="text-sm text-amber-800">有尚未保存的修改，先<button type="button" className={`mx-1 font-medium underline ${focusClass}`} onClick={() => openStep(1)}>返回编辑并保存</button>再生成。</p>}
        {view.credits.available < view.prices.whole && <p className="text-sm text-amber-800">本品牌当前可用 {view.credits.available} 积分，本次生成需要 {view.prices.whole} 积分。</p>}
        {!canGenerate && <p className="text-xs text-muted-foreground">{canEdit ? "可继续编辑已有网站；生成功能由有生成权限的成员操作。" : "当前账号可查看网站；生成功能由有生成权限的成员操作。"}</p>}

        <details className="group border-t border-border pt-4">
          <summary className={summaryClass}><span>调整资料与公开信息{materialsDirty ? " · 有未保存修改" : ""}</span><ChevronDown className="h-4 w-4 text-muted-foreground transition group-open:rotate-180 motion-reduce:transition-none" /></summary>
          <div className="mt-4 space-y-4">
            <p className="text-xs leading-6 text-muted-foreground">需要限定取材范围、修改对外名称或联系方式时，在这里调整。选中的资料原文也会用于访客问答。</p>
            <form onSubmit={saveMaterials} className="space-y-4">
              <PublicAuthorizationFields view={materials} disabled={blocked} unsaved={materialsDirty} onChange={changes => setMaterials(current => current ? { ...current, config: { ...current.config, ...changes } } : current)} />
              {materialsDirty && <div className="flex flex-wrap items-center gap-4"><button className={buttonClass} type="submit" disabled={blocked || settingsConflict}><Save className="h-4 w-4" />保存资料设置</button><span className="text-xs leading-5 text-muted-foreground">也可直接生成网站，一并保存本次调整。</span></div>}
            </form>
          </div>
        </details>
        <details className="group border-t border-border pt-4">
          <summary className={summaryClass}><span className="inline-flex items-center gap-2"><UploadCloud className="h-4 w-4 text-primary" />补充新的企业资料</span><span className="inline-flex items-center gap-2 text-xs font-normal text-muted-foreground"><span className="hidden sm:inline">Word、PDF、Excel、图片等</span><ChevronDown className="h-4 w-4 transition group-open:rotate-180 motion-reduce:transition-none" /></span></summary>
          <div className="mt-4"><KnowledgeImportPanel clientId={clientId} teamId={teamId} canEdit={!blocked} onCommitted={() => void refreshMaterials()} /></div>
        </details>
      </div>}

      {step === 1 && <div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4">
          <div><h3 id="site-step-1" tabIndex={-1} className={`text-sm font-semibold ${focusClass}`}>预览与修改</h3><p className="mt-1 text-xs text-muted-foreground">{view.draft ? `草稿 v${view.draft.version} · ${dateLabel(view.draft.updatedAt)}` : "可先生成整站，也可手动填写网站内容。"}<span className={"ml-2 " + (dirty ? "text-amber-800" : "text-emerald-800")} aria-live="polite">{busy === "upload" ? "正在上传图片…" : busy === "autosave" || busy === "save" ? "正在保存…" : draftConflict ? "版本冲突 · 自动保存已暂停" : autoSavePaused ? "保存失败 · 修改仍保留" : dirty ? "等待自动保存…" : "已保存"}</span></p></div>
          <div className="flex flex-wrap items-center gap-2"><button type="button" className={buttonClass} onClick={() => openStep(0)}>资料与功能</button><button type="button" className={buttonClass} disabled={blocked || dirty || draftConflict || !view.draft} onClick={() => void matchImages()}>{busy === "images" ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <Sparkles className="h-4 w-4" />}匹配企业图片 · 免费</button><button type="button" className={buttonClass} disabled={blocked || draftConflict || (!dirty && Boolean(view.draft))} onClick={() => void saveDraft()}>{busy === "save" ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <Save className="h-4 w-4" />}{autoSavePaused ? "重试保存草稿" : "保存草稿"}</button><button type="button" className={primaryClass} disabled={Boolean(busy) || dirty || !view.draft} onClick={() => openStep(2)}>{currentPublished || !canEdit ? "查看发布状态" : "前往确认发布"} <ArrowRight className="h-4 w-4" /></button></div>
        </div>
        <div className="grid min-w-0 xl:grid-cols-[minmax(0,1fr)_320px]">
          <DraftEditor layout={layout} patch={editLayout} selected={editingField} onSelect={field => { setEditingField(field); setEditingPage(null) }} selectedPage={editingPage} onSelectPage={selectPreviewPage} disabled={!canEdit || draftConflict || (blocked && busy !== "autosave")} imageDisabled={blocked || draftConflict} imageBase={imageBase} imageQuery={teamQuery} onUploadImage={uploadImage} dirty={dirty} fieldPrice={view.prices.field} canGenerate={Boolean(canGenerate && !materialsDirty && view.draft && view.sources.length && view.credits.available >= view.prices.field)} onGenerate={field => void generate(field)} />
          <div className="order-1 min-w-0 bg-[#f0f4f9] p-3 sm:p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"><ShieldCheck className="h-3.5 w-3.5" />{teamId ? "团队内可见的草稿预览" : "仅自己可见的草稿预览"}</span><div className="inline-flex rounded-lg border border-border bg-white p-1"><button aria-label="桌面预览" aria-pressed={viewport === "desktop"} type="button" onClick={() => setViewport("desktop")} className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs ${focusClass} ${viewport === "desktop" ? "bg-secondary font-semibold text-secondary-foreground" : "text-muted-foreground"}`}><Monitor className="h-3.5 w-3.5" />桌面</button><button aria-label="手机预览" aria-pressed={viewport === "mobile"} type="button" onClick={() => setViewport("mobile")} className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs ${focusClass} ${viewport === "mobile" ? "bg-secondary font-semibold text-secondary-foreground" : "text-muted-foreground"}`}><Smartphone className="h-3.5 w-3.5" />手机</button></div></div>
            {Boolean(layout.pages?.length) && <label className="mb-3 flex items-center gap-3 text-xs font-medium">预览页面<select aria-label="预览页面" disabled={busy === "upload"} className="geo-control min-w-0 flex-1 px-3 py-2 text-xs" value={visibleSitePages(layout).some(page => page.slug === editingPage) ? editingPage! : ""} onChange={event => selectPreviewPage(event.target.value || null)}><option value="">官网首页</option>{visibleSitePages(layout).map(page => <option key={page.slug} value={page.slug}>{page.title}</option>)}</select></label>}
            <div className={`mx-auto overflow-hidden rounded-xl border border-[#c7d8eb] bg-white shadow-sm ${viewport === "mobile" ? "max-w-[390px]" : "w-full"}`} data-site-preview={viewport}>
              <div className="flex h-9 items-center gap-1.5 border-b border-border bg-[#fbfdff] px-3"><span className="h-1.5 w-1.5 rounded-full bg-[#c7d8eb]" /><span className="h-1.5 w-1.5 rounded-full bg-[#c7d8eb]" /><span className="h-1.5 w-1.5 rounded-full bg-[#c7d8eb]" /><span className="ml-2 truncate text-[10px] text-muted-foreground">{view.config.displayName} · 草稿预览</span></div>
              <div className="max-h-[600px] overflow-y-auto" onClick={event => {
                if (busy === "upload") { event.preventDefault(); return }
                const target = event.target instanceof Element ? event.target : null
                const anchor = target?.closest<HTMLAnchorElement>("a[href^='#preview-']")?.getAttribute("href")?.slice(1)
                const id = anchor || target?.closest("[id^='preview-']")?.id
                const fields: Record<string, BuilderField> = { "preview-home": "intro", "preview-products": "products", "preview-cases": "cases", "preview-about": "about" }
                if (id && fields[id]) {
                  setEditingField(fields[id])
                  setEditingPage(null)
                  if (window.innerWidth < 1280) {
                    if (anchor) event.preventDefault()
                    window.requestAnimationFrame(() => {
                      document.getElementById("site-draft-fields")?.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" })
                      document.getElementById("site-content-editor")?.focus({ preventScroll: true })
                    })
                  }
                }
              }}><SitePresentation layout={layout} displayName={view.config.displayName} contact={view.config.contact} articles={articles} preview activePageSlug={editingPage} onPreviewPageChange={selectPreviewPage} imageBase={imageBase} imageQuery={teamQuery} /></div>
            </div>
            <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-5 text-muted-foreground"><CircleHelp className="mt-0.5 h-3.5 w-3.5 shrink-0" />{canEdit ? "点选预览中的栏目可修改内容。修改即时预览并自动保存草稿，确认发布后生效。" : "可切换桌面与手机预览，点选栏目查看对应内容。"}</p>
          </div>
        </div>
      </div>}

      {step === 2 && <div className="grid gap-6 p-5 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="space-y-5">
          <HostingControls clientId={clientId} teamId={teamId} siteId={siteId} canEdit={canEdit} compact refresh={hostingRefresh} />
          <div><h3 id="site-step-2" tabIndex={-1} className={`flex items-center gap-2 font-semibold ${focusClass}`}>{currentPublished ? <CheckCircle2 className="h-5 w-5 text-emerald-600" /> : <Globe2 className="h-5 w-5 text-primary" />}{currentPublished ? "当前草稿已发布" : "确认后，网站才会对外更新"}</h3><p className="mt-2 text-sm leading-6 text-muted-foreground">发布当前保存的网站草稿，沿用企业官网地址、已发布文章与客户咨询入口。</p></div>
          <div className="divide-y divide-border rounded-lg border border-border text-sm"><div className="flex flex-wrap justify-between gap-2 px-4 py-3"><span className="text-muted-foreground">网站名称</span><strong className="font-medium">{view.config.displayName}</strong></div><div className="flex flex-wrap justify-between gap-2 px-4 py-3"><span className="text-muted-foreground">公开联系方式</span><span className="break-all">{view.config.contact || "待补充"}</span></div><div className="flex flex-wrap justify-between gap-2 px-4 py-3"><span className="text-muted-foreground">本次草稿</span><span>{view.draft ? `v${view.draft.version} · ${dateLabel(view.draft.updatedAt)}` : "尚未保存"}</span></div><div className="flex flex-wrap justify-between gap-2 px-4 py-3"><span className="text-muted-foreground">公开栏目</span><span>{layout.nav.filter(item => item.visible).map(item => item.label).join("、")}</span></div></div>
          {(dirty || staleSources || !view.draft || missingIntro || !view.config.contact) && <div className="rounded-lg bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-800">{dirty ? "请先保存当前手动修改，再发布。" : staleSources ? "草稿使用的资料版本已变化，请重新确认资料授权并生成草稿。" : !view.draft ? "请先生成或保存网站草稿。" : missingIntro ? "请先补充首页简介，再发布。" : "请先补充对外联系方式。"}</div>}
          {!currentPublished && <label className="flex items-start gap-3 text-sm leading-6"><input type="checkbox" className="mt-1 h-4 w-4 shrink-0 accent-primary" checked={approved} onChange={event => setApproved(event.target.checked)} disabled={blocked || dirty || materialsDirty || staleSources || !view.draft || missingIntro || !view.config.contact} /><span>我已检查网站内容，确认对外发布</span></label>}
          <div className="flex flex-wrap gap-3">{currentPublished ? <a href={`/premium-public/${view.config.siteId}`} target="_blank" rel="noreferrer" className={primaryClass}>打开已发布官网 <ExternalLink className="h-4 w-4" /></a> : <button type="button" className={primaryClass} disabled={blocked || dirty || materialsDirty || staleSources || !view.draft || missingIntro || !approved || !view.config.contact} onClick={() => void publish()}>{busy === "publish" ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <Globe2 className="h-4 w-4" />}确认发布官网</button>}<button type="button" className={buttonClass} onClick={() => setStep(1)}>返回预览与修改</button></div>
        </div>
        <aside className="rounded-lg border border-border bg-[#f8fbff] p-4"><h4 className="text-sm font-semibold">发布前检查</h4><ul className="mt-4 space-y-3 text-xs leading-6 text-muted-foreground">{["对外名称与联系方式准确", "产品、案例和数据均有资料依据", "桌面与手机预览中的文字和图片完整", "导航栏目与客服、留资开关符合需要"].map(item => <li key={item} className="flex items-start gap-2"><Check className="mt-1 h-3.5 w-3.5 shrink-0 text-primary" />{item}</li>)}</ul><p className="mt-5 border-t border-border pt-4 text-xs leading-6 text-muted-foreground">发布不扣分。后续可继续修改草稿，确认发布时再更新公开页面。</p></aside>
      </div>}

      <details className="border-t border-border px-5 py-3">
        <summary className={`flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 text-xs ${focusClass}`}><span className="inline-flex items-center gap-2 text-muted-foreground"><History className="h-3.5 w-3.5" />积分与生成记录</span>{latestJob && <span className={latestJob.status === "failed" ? "text-amber-700" : latestJob.status === "generating" ? "text-primary" : "text-emerald-700"}>{latestJob.status === "generating" ? "生成中" : latestJob.status === "failed" ? "生成未完成" : "生成完成"}</span>}</summary>
        <div className="mt-3 flex flex-wrap justify-between gap-3 text-xs leading-6 text-muted-foreground"><p>本品牌可用 {view.credits.available} 积分。整站生成 {view.prices.whole} 积分，单栏生成 {view.prices.field} 积分；成功后结算，失败退回预留积分。</p>{!teamId && <Link className={`shrink-0 text-primary hover:underline ${focusClass}`} href={`/account/premium?brand=${encodeURIComponent(clientId)}#usage`}>查看积分明细</Link>}</div>
        <div className="mt-3 divide-y divide-border">{view.jobs.map(job => <div key={job.id} className="py-3 text-xs"><div className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium">{job.field ? fieldNames[job.field] : "整站生成"}{job.draftVersion ? ` · 草稿 v${job.draftVersion}` : ""}</span><span className="text-muted-foreground">{dateLabel(job.createdAt)} · {receiptLabel(job)}</span></div>{job.issue && <p className="mt-2 leading-5 text-amber-800">{job.issue}</p>}</div>)}</div>
      </details>
    </>}
  </section>
}

function FeatureSelection({ features, onChange, disabled, compact = false, cityCount, thirdPartyCount, standalone = false }: {
  features: SiteFeatures
  onChange: (features: SiteFeatures) => void
  disabled: boolean
  compact?: boolean
  cityCount?: number
  thirdPartyCount?: number
  standalone?: boolean
}) {
  const choices = [
    { key: "cities" as const, label: "独立城市分站", description: cityCount ? `依据 ${cityCount} 条地区线索创建独立站，可单独编辑、发布和绑定域名` : "按已有服务地区创建可单独管理的网站" },
    { key: "chat" as const, label: "智能客服", description: "使用已授权的企业资料回答访客问题" },
    { key: "news" as const, label: "资讯中心", description: "在官网展示企业新闻与资讯" },
    { key: "thirdParty" as const, label: "独立第三方网站", description: thirdPartyCount ? `复用 ${thirdPartyCount} 条建站策略创建独立行业网站` : "创建独立的行业参考与选型指南网站" },
  ]
  return <fieldset disabled={disabled} className="min-w-0 space-y-3">
    <legend className="mb-3 text-sm font-semibold">网站功能</legend>
    <div className="flex items-start gap-3 rounded-lg border border-border bg-[#fbfdff] p-3.5"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" /><div><p className="text-sm font-medium">基础官网 <span className="ml-1 text-xs font-normal text-muted-foreground">已包含</span></p><p className="mt-1 text-xs leading-5 text-muted-foreground">首页、产品服务、客户案例、企业介绍与联系方式</p></div></div>
    <div className={`grid gap-3 ${compact ? "" : "sm:grid-cols-2"}`}>
      {choices.filter(choice => !standalone || (choice.key !== "cities" && choice.key !== "thirdParty")).map(choice => <div key={choice.key} className={`rounded-lg border p-3.5 transition-colors motion-reduce:transition-none ${features[choice.key] ? "border-[#91caff] bg-[#f8fbff]" : "border-border bg-white"}`}>
        <label className="flex cursor-pointer items-start gap-3"><input type="checkbox" aria-label={choice.label} className={`mt-0.5 h-4 w-4 shrink-0 accent-primary ${focusClass}`} checked={features[choice.key]} onChange={event => onChange({ ...features, [choice.key]: event.target.checked, ...(choice.key === "news" && !event.target.checked ? { newsAdmin: false } : {}) })} /><span><span className="block text-sm font-medium">{choice.label}</span><span className="mt-1 block text-xs leading-5 text-muted-foreground">{choice.description}</span></span></label>
        {choice.key === "news" && <label className={`ml-7 mt-3 flex items-center gap-2 border-t border-border pt-3 text-xs ${features.news ? "text-foreground" : "text-muted-foreground"}`}><input type="checkbox" className={`h-3.5 w-3.5 accent-primary ${focusClass}`} checked={features.news && features.newsAdmin} disabled={disabled || !features.news} onChange={event => onChange({ ...features, newsAdmin: event.target.checked })} />新闻管理后台</label>}
      </div>)}
    </div>
  </fieldset>
}

function DraftEditor({ layout, patch, selected, onSelect, selectedPage, onSelectPage, disabled, imageDisabled, imageBase, imageQuery, onUploadImage, dirty, fieldPrice, canGenerate, onGenerate }: {
  layout: SiteLayout
  patch: (changes: Partial<SiteLayout>) => void
  selected: BuilderField
  onSelect: (field: BuilderField) => void
  selectedPage: string | null
  onSelectPage: (slug: string | null) => void
  disabled: boolean
  imageDisabled: boolean
  imageBase: string
  imageQuery: string
  onUploadImage: (file: File) => Promise<SiteImage>
  dirty: boolean
  fieldPrice: number
  canGenerate: boolean
  onGenerate: (field: BuilderField) => void
}) {
  const pages = layout.pages || []
  const page = pages.find(item => item.slug === selectedPage)
  const features = resolveSiteFeatures(layout)
  function patchImage(key: keyof NonNullable<SiteLayout["images"]>, image: SiteImage | undefined) {
    const images = { ...layout.images }
    if (image) images[key] = image
    else delete images[key]
    patch({ images })
  }
  function move(index: number, offset: number) {
    const nav = layout.nav.slice()
    const [item] = nav.splice(index, 1)
    nav.splice(index + offset, 0, item)
    patch({ nav })
  }
  function addPage() {
    if (pages.length >= 16) return
    let suffix = 1
    while (pages.some(item => item.slug === `page-${suffix}`)) suffix += 1
    const slug = `page-${suffix}`
    patch({ pages: [...pages, { slug, title: "新页面", description: "", body: "", kind: "service" }] })
    onSelectPage(slug)
    window.requestAnimationFrame(() => document.getElementById("site-page-title")?.focus())
  }
  function patchPage(changes: Partial<NonNullable<SiteLayout["pages"]>[number]>) {
    if (!page) return
    patch({ pages: pages.map(item => item.slug === page.slug ? { ...item, ...changes } : item) })
    if (changes.slug) onSelectPage(changes.slug)
  }
  function removePage() {
    if (!page || !window.confirm(`删除“${page.title}”？确认发布后才会从线上网站移除。`)) return
    patch({ pages: pages.filter(item => item.slug !== page.slug) })
    onSelectPage(null)
    window.requestAnimationFrame(() => document.getElementById("site-content-editor")?.focus())
  }
  return <fieldset id="site-draft-fields" disabled={disabled} className="order-2 min-w-0 scroll-mt-20 space-y-4 border-t border-border p-5 xl:border-t-0 xl:border-l">
    <legend className="sr-only">编辑网站内容</legend>
    <label className="block text-sm font-medium">官网版式<select aria-label="官网版式" className={fieldClass} value={layout.theme} onChange={event => patch({ theme: event.target.value as SiteLayout["theme"] })}><option value="editorial">品牌叙事</option><option value="catalog">产品目录</option><option value="plain">简明介绍</option></select></label>
    <SiteImageUpload label="企业 Logo" hint="在所有页面的页头显示。" logo image={layout.images?.logo} imageBase={imageBase} imageQuery={imageQuery} disabled={imageDisabled} onUpload={onUploadImage} onChange={image => patchImage("logo", image)} />
    <label className="block text-sm font-medium">编辑页面<select aria-label="编辑页面" className={fieldClass} value={page?.slug || ""} onChange={event => onSelectPage(event.target.value || null)}><option value="">官网首页</option>{pages.map(item => <option key={item.slug} value={item.slug}>{item.title}</option>)}</select></label>
    {page ? <div className="space-y-4">
      <label className="block text-sm font-medium">页面标题<input id="site-page-title" className={fieldClass} value={page.title} maxLength={100} onChange={event => patchPage({ title: event.target.value })} /></label>
      <label className="block text-sm font-medium">页面摘要<textarea aria-label="页面摘要" className={fieldClass} value={page.description} rows={3} maxLength={240} onChange={event => patchPage({ description: event.target.value })} /></label>
      <SiteImageUpload key={page.slug} label="页面封面" hint="用于栏目卡片和详情页，建议横图。" image={page.image} imageBase={imageBase} imageQuery={imageQuery} disabled={imageDisabled} onUpload={onUploadImage} onChange={image => patchPage({ image })} />
      <label className="block text-sm font-medium">页面正文<textarea aria-label="页面正文" id="site-content-editor" className={fieldClass} value={page.body} rows={14} maxLength={6000} onChange={event => patchPage({ body: event.target.value })} /></label>
      <p className="text-right text-[10px] tabular-nums text-muted-foreground">{page.body.length} / 6000</p>
      <details className="group border-t border-border pt-3"><summary className={summaryClass}>页面设置<ChevronDown className="h-4 w-4 text-muted-foreground group-open:rotate-180" /></summary><div className="mt-3 space-y-3">
        <label className="block text-xs font-medium">页面类型<select aria-label="页面类型" className={fieldClass} value={page.kind || "service"} onChange={event => patchPage({ kind: event.target.value as NonNullable<SiteLayout["pages"]>[number]["kind"] })}><option value="service">产品服务</option><option value="case">客户案例</option><option value="faq">常见问题</option><option value="about">企业介绍</option><option value="city">城市页面</option><option value="third-party">第三方内容</option></select></label>
        <PageAddress key={page.slug} value={page.slug} existing={pages.filter(item => item.slug !== page.slug).map(item => item.slug)} onChange={slug => patchPage({ slug })} />
        <button type="button" className={`inline-flex min-h-9 items-center gap-1.5 text-xs text-rose-700 hover:underline ${focusClass}`} onClick={removePage}><Trash2 className="h-3.5 w-3.5" />删除此页面</button>
      </div></details>
      {((page.kind === "city" && !features.cities) || (page.kind === "third-party" && !features.thirdParty)) && <p className="text-xs leading-5 text-amber-800">此页面已保留。启用对应网站功能后，访客才会看到。</p>}
    </div> : <>
      <div className="flex flex-wrap gap-2" aria-label="选择要编辑的栏目">{(Object.entries(fieldNames) as [BuilderField, string][]).map(([key, label]) => <button key={key} type="button" aria-pressed={selected === key} onClick={() => onSelect(key)} className={`min-h-9 rounded-md border border-border px-2.5 py-2 text-xs aria-pressed:border-primary aria-pressed:bg-secondary aria-pressed:text-primary ${focusClass}`}>{label}</button>)}</div>
      <div>
        <label className="block text-sm font-medium">{fieldNames[selected]}<textarea aria-label={fieldNames[selected]} id="site-content-editor" className={fieldClass} value={layout[selected]} rows={selected === "intro" ? 5 : 10} maxLength={selected === "intro" ? 300 : 3000} onChange={event => patch({ [selected]: event.target.value })} /></label>
        <div className="mt-1.5 flex items-center justify-between gap-2"><span className="text-[10px] tabular-nums text-muted-foreground">{layout[selected].length} / {selected === "intro" ? 300 : 3000}</span><button type="button" disabled={!canGenerate || dirty} onClick={() => onGenerate(selected)} title={dirty ? "请先保存手动修改" : `重新生成${fieldNames[selected]}`} aria-label={`重新生成${fieldNames[selected]} · ${fieldPrice} 积分`} className={`inline-flex min-h-8 items-center gap-1 text-[11px] font-medium text-primary hover:underline disabled:cursor-not-allowed disabled:text-muted-foreground disabled:no-underline ${focusClass}`}><RefreshCw className="h-3 w-3" />重新生成本栏 · {fieldPrice} 积分</button></div>
      </div>
      <SiteImageUpload key={selected} label={selected === "intro" ? "首页主图" : "栏目配图"} hint={selected === "intro" ? "用于首页首屏，建议横图。" : "显示在本栏目正文前，建议横图。"} image={layout.images?.[selected === "intro" ? "hero" : selected]} imageBase={imageBase} imageQuery={imageQuery} disabled={imageDisabled} onUpload={onUploadImage} onChange={image => patchImage(selected === "intro" ? "hero" : selected, image)} />
    </>}
    <button type="button" className={`${buttonClass} w-full`} disabled={pages.length >= 16} onClick={addPage}><Plus className="h-4 w-4" />新增页面<span className="ml-auto text-xs font-normal text-muted-foreground">{pages.length} / 16</span></button>
    <details className="group border-t border-border pt-4"><summary className={summaryClass}>栏目名称、显示与顺序<ChevronDown className="h-4 w-4 text-muted-foreground group-open:rotate-180" /></summary><div className="mt-3 space-y-3">{layout.nav.map((item, index) => <div key={item.key} className="rounded-lg border border-border p-2.5"><div className="flex items-center justify-between gap-2"><label className="flex items-center gap-2 text-xs"><input type="checkbox" className={`h-3.5 w-3.5 accent-primary ${focusClass}`} disabled={item.key === "home"} checked={item.visible} onChange={event => patch({ nav: layout.nav.map((row, at) => at === index ? { ...row, visible: event.target.checked } : row), ...(item.key === "news" ? { features: { ...features, news: event.target.checked, newsAdmin: event.target.checked && features.newsAdmin } } : {}) })} />{sectionLabels[item.key]}</label><div className="flex gap-1"><button type="button" aria-label={`上移${sectionLabels[item.key]}`} disabled={index === 0} className={`rounded p-1.5 text-muted-foreground hover:bg-secondary hover:text-primary disabled:opacity-30 ${focusClass}`} onClick={() => move(index, -1)}><ArrowUp className="h-3.5 w-3.5" /></button><button type="button" aria-label={`下移${sectionLabels[item.key]}`} disabled={index === layout.nav.length - 1} className={`rounded p-1.5 text-muted-foreground hover:bg-secondary hover:text-primary disabled:opacity-30 ${focusClass}`} onClick={() => move(index, 1)}><ArrowDown className="h-3.5 w-3.5" /></button></div></div><input aria-label={`${sectionLabels[item.key]}导航名称`} className={fieldClass} value={item.label} required maxLength={24} onChange={event => patch({ nav: layout.nav.map((row, at) => at === index ? { ...row, label: event.target.value } : row) })} /></div>)}</div></details>
    <details className="group border-t border-border pt-4"><summary className={summaryClass}>网站功能与联系入口<ChevronDown className="h-4 w-4 text-muted-foreground group-open:rotate-180" /></summary><div className="mt-4 space-y-4"><FeatureSelection features={features} onChange={next => patch(featurePatch(layout, next))} disabled={disabled} compact /><label className="block text-sm font-medium">企业官网地址<input type="url" className={fieldClass} value={layout.officialUrl || ""} placeholder="https://www.example.com" maxLength={1000} onChange={event => patch({ officialUrl: event.target.value })} /></label><ReceptionSettings layout={layout} patch={patch} hideChat /></div></details>
  </fieldset>
}

function PageAddress({ value, existing, onChange }: { value: string; existing: string[]; onChange: (slug: string) => void }) {
  const [editing, setEditing] = useState<string | null>(null)
  const [issue, setIssue] = useState("")
  function commit() {
    const slug = (editing ?? value).trim().toLowerCase()
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 80) { setIssue("使用小写字母、数字和中间的连字符，最多 80 字符。"); return }
    if (existing.includes(slug)) { setIssue("这个页面地址已在使用，请换一个。"); return }
    setIssue(""); setEditing(null)
    if (slug !== value) onChange(slug)
  }
  return <div><label className="block text-xs font-medium">页面地址<input aria-describedby="site-page-address-hint" className={fieldClass} value={editing ?? value} maxLength={80} spellCheck={false} aria-invalid={Boolean(issue)} onChange={event => { setEditing(event.target.value); setIssue("") }} onBlur={commit} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); commit() } }} /></label><span id="site-page-address-hint" className={`mt-1 block text-[11px] font-normal leading-5 ${issue ? "text-rose-700" : "text-muted-foreground"}`}>{issue || "用于此页面的网址，例如 product-service。"}</span></div>
}

function ReceptionSettings({ layout, patch, hideChat = false }: { layout: SiteLayout; patch: (changes: Partial<SiteLayout>) => void; hideChat?: boolean }) {
  return <div className="space-y-4 text-sm">
    {!hideChat && <label className="flex items-center gap-2"><input type="checkbox" className={`accent-primary ${focusClass}`} checked={resolveSiteFeatures(layout).chat} onChange={event => patch(featurePatch(layout, { ...resolveSiteFeatures(layout), chat: event.target.checked }))} />显示智能客服</label>}
    <label className="flex items-center gap-2"><input type="checkbox" className={`accent-primary ${focusClass}`} checked={layout.sales} onChange={event => patch({ sales: event.target.checked })} />接收客户留资</label>
    <label className="block font-medium">留资按钮文字<input className={fieldClass} required maxLength={32} value={layout.salesLabel} onChange={event => patch({ salesLabel: event.target.value })} /></label>
  </div>
}
