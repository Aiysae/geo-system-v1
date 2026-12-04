"use client"

import { useCallback, useEffect, useId, useRef, useState } from "react"
import { MediaMark } from "@/app/account/premium/media-mark"
import dynamic from "next/dynamic"
import { ArrowRight, ChevronDown, FilePenLine, LoaderCircle, Newspaper, Pause, Play, Send, Square, Workflow, X } from "lucide-react"
import { createBackgroundRequestId } from "@/lib/background-job-client"
import { WORKSPACE_NAVIGATION_EVENT } from "@/lib/workspace-navigation"
import type { GeoWorkflowInput, GeoWorkflowPreview, GeoWorkflowRun, GeoWorkflowWritingInput } from "@/lib/geo-workflow/types"
import type { MediaChannel } from "@/lib/premium-media/types"
import type { PublishingSnapshot } from "@/lib/local-publishing/types"
import type { ArticleModelProviderKey, ArticleQuestionMaterial, Client, ModelKey } from "@/types"
import type { AiProviderPublicSetting } from "@/types/ai-settings"

import { ModelIdentity } from "@/components/model-identity"
import { publishingStatusNames } from "@/components/publishing/status-labels"
import { PlatformIdentity } from "@/components/platform-identity"
import { modelLabels, ScopeIdentities, writingPlatforms as platforms } from "./workflow-identities"
import WorkflowProgress, { runStatusLabels } from "./workflow-progress"

const publishOptions = [
  { id: "drafts", label: "先准备稿件", text: "生成稿件与发布规划", icon: FilePenLine },
  { id: "owned", label: "发布至自有账号", text: "发布后自动复测", icon: Send },
  { id: "news", label: "投放新闻媒体", text: "等待媒体回执后复测", icon: Newspaper },
  { id: "mandate", label: "按目标托管", text: "在自有账号持续优化", icon: Workflow },
] as const
const choiceClass = "flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-800 transition-colors hover:border-blue-400 has-[:checked]:border-[#1968c2] has-[:checked]:bg-[#eef5ff] has-[:checked]:font-semibold has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-blue-600 motion-reduce:transition-none"
const fieldClass = "mt-1.5 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
const primaryClass = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[#0958D9] px-4 py-2 text-sm font-medium text-white hover:bg-[#084ab7] disabled:cursor-not-allowed disabled:opacity-50"
const secondaryClass = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
const ArticleQuestionMaterialPanel = dynamic(() => import("@/components/article/article-question-material-panel"))

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init })
  const body = await response.json()
  if (!response.ok) throw new Error(String(body.error || "请求暂未完成，请稍后再试"))
  return body as T
}
const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
const message = (error: unknown) => error instanceof Error ? error.message : "请求暂未完成"
function WritingPreview({ preview }: { preview: GeoWorkflowPreview }) {
  if (!preview.writingTasks?.length) return null
  const tasks = Array.from({ length: preview.input.articleCount || 1 }, (_, index) => preview.writingTasks![index % preview.writingTasks!.length])
  return <div className="space-y-2">
    <p className="text-sm text-slate-600">已有选题可直接创作，跳过策略生成（0 积分）。</p>
    <details className="text-sm"><summary className="min-h-8 cursor-pointer text-[#0958D9]">本轮选题与对应优势</summary>
      <ol className="mt-1 space-y-2">{tasks.map((task, index) => <li key={index} className="rounded-lg bg-white/80 p-3">
        <p className="break-words font-medium">{task.question}</p>
        {task.matchedAdvantage ? <p className="mt-1 break-words text-xs leading-5 text-slate-600">{task.matchedAdvantage}</p> : null}
      </li>)}</ol>
    </details>
  </div>
}
export default function WorkflowPanel({ client, teamId, initialRunId, onClose }: {
  client: Client; teamId?: string; initialRunId?: string; onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const formId = useId()
  const previewSection = useRef<HTMLElement>(null)
  const scrollArea = useRef<HTMLDivElement>(null)
  const configRevision = useRef(0)
  const [runs, setRuns] = useState<GeoWorkflowRun[]>([])
  const [selectedId, setSelectedId] = useState(initialRunId || "")
  const [run, setRun] = useState<GeoWorkflowRun | null>(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<GeoWorkflowPreview | null>(null)
  const [goal, setGoal] = useState(`提升${client.ourBrand || client.name}在 AI 搜索中的可见度`)
  const [articleCount, setArticleCount] = useState(1)
  const [maxCredits, setMaxCredits] = useState("")
  const [publishMode, setPublishMode] = useState<"drafts" | "owned" | "news">("drafts")
  const [managed, setManaged] = useState(false)
  const [deadline, setDeadline] = useState("")
  const [maxRounds, setMaxRounds] = useState(3)
  const [targetPercent, setTargetPercent] = useState("50")
  const [authorized, setAuthorized] = useState(false)
  const [questionCount, setQuestionCount] = useState(Math.min(client.questions?.length || 3, 3))
  const [questions, setQuestions] = useState("")
  const [writingSource, setWritingSource] = useState<GeoWorkflowWritingInput["source"]>("auto")
  const [writingTopics, setWritingTopics] = useState("")
  const [materials, setMaterials] = useState<ArticleQuestionMaterial[]>([])
  const [materialsLoading, setMaterialsLoading] = useState(false)
  const [materialsError, setMaterialsError] = useState("")
  const [materialIds, setMaterialIds] = useState<string[]>([])
  const [questionIds, setQuestionIds] = useState<string[]>([])
  const [models, setModels] = useState<ModelKey[]>([client.selectedModels?.[0] || "deepseek"])
  const [defaultModel, setDefaultModel] = useState<{ providerKey: ArticleModelProviderKey; model: string }>()
  const [modelChoice, setModelChoice] = useState("")
  const [modelOptions, setModelOptions] = useState<Array<{ value: string; label: string }>>([])
  const [selectedPlatforms, setSelectedPlatforms] = useState(["zhihu"])
  const [delayHours, setDelayHours] = useState(72)
  const [importText, setImportText] = useState("")
  const [autoCommit, setAutoCommit] = useState(false)
  const [imageText, setImageText] = useState(false)
  const [site, setSite] = useState(false)
  const [accounts, setAccounts] = useState<PublishingSnapshot["accounts"]>([])
  const [accountIds, setAccountIds] = useState<string[]>([])
  const [channels, setChannels] = useState<MediaChannel[]>([])
  const [mediaIds, setMediaIds] = useState<string[]>([])
  const [channelSearch, setChannelSearch] = useState("")
  const [channelError, setChannelError] = useState("")
  const [channelLoading, setChannelLoading] = useState(false)
  const [confirmStop, setConfirmStop] = useState(false)
  const scope = new URLSearchParams({ clientId: client.id, ...(teamId ? { teamId } : {}) }).toString()

  const refreshMaterials = useCallback(async () => {
    setMaterialsLoading(true); setMaterialsError("")
    try {
      const result = await api<{ materials: ArticleQuestionMaterial[] }>(`/api/article-generation/question-materials?${scope}`)
      setMaterials(result.materials)
      configRevision.current++; setPreview(null)
    } catch (e) { setMaterialsError(message(e)) }
    finally { setMaterialsLoading(false) }
  }, [scope])
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => { element?.close() }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void api<{ runs: GeoWorkflowRun[] }>(`/api/geo-workflows?${scope}`, { signal: controller.signal })
      .then(data => setRuns(data.runs)).catch(e => { if (!controller.signal.aborted) setError(message(e)) })
    void api<{ providers: AiProviderPublicSetting[]; defaultModel?: { providerKey: ArticleModelProviderKey; model: string } }>("/api/article-generation/settings", { signal: controller.signal })
      .then(data => {
        const options = data.providers.filter(provider => provider.hasApiKey && provider.model)
          .map(provider => ({ value: JSON.stringify([provider.key, provider.model]), label: `${provider.label} · ${provider.model}` }))
        if (data.defaultModel) {
          setDefaultModel(data.defaultModel)
          const value = JSON.stringify([data.defaultModel.providerKey, data.defaultModel.model])
          if (!options.some(option => option.value === value)) options.unshift({ value, label: `默认 · ${data.defaultModel.model}` })
        }
        setModelOptions(options)
      }).catch(() => { /* The server's configured model remains available. */ })
    return () => controller.abort()
  }, [scope])

  const refreshRun = useCallback(async (id: string, signal?: AbortSignal) => {
    const result = await api<{ run: GeoWorkflowRun }>(`/api/geo-workflows/${encodeURIComponent(id)}`, { signal })
    if (!signal?.aborted) {
      setRun(result.run)
      setRuns(existing => [result.run, ...existing.filter(item => item.id !== result.run.id)])
    }
    return result.run
  }, [])
  useEffect(() => {
    if (!selectedId) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      let interval = 5_000
      try {
        const current = await refreshRun(selectedId, controller.signal)
        if (["succeeded", "cancelled"].includes(current.status)) return
        if (["waiting", "blocked", "paused", "failed"].includes(current.status)) interval = 20_000
      } catch (e) { if (!controller.signal.aborted) setError(message(e)) }
      if (!controller.signal.aborted) timer = setTimeout(() => {
        if (document.visibilityState === "visible") void poll()
        else timer = setTimeout(poll, 20_000)
      }, interval)
    }
    void poll()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [selectedId, refreshRun])

  useEffect(() => {
    if (publishMode === "drafts") return
    const controller = new AbortController()
    const load = publishMode === "owned"
      ? api<PublishingSnapshot>("/api/local-publishing?action=state", { signal: controller.signal }).then(data => setAccounts(data.accounts))
      : api<{ channels: MediaChannel[] }>(`/api/account/premium/${encodeURIComponent(client.id)}/media${teamId ? `?teamId=${encodeURIComponent(teamId)}` : ""}`, { signal: controller.signal }).then(data => setChannels(data.channels.filter(channel => channel.kind === "news")))
    void load.catch(e => { if (!controller.signal.aborted) setChannelError(message(e)) })
      .finally(() => { if (!controller.signal.aborted) setChannelLoading(false) })
    return () => controller.abort()
  }, [publishMode, client.id, teamId])

  const invalidate = () => { configRevision.current++; setPreview(null); setError("") }
  useEffect(() => {
    if (preview) {
      previewSection.current?.focus({ preventScroll: true })
      previewSection.current?.scrollIntoView({ block: "start" })
    }
  }, [preview])
  useEffect(() => { scrollArea.current?.scrollTo({ top: 0 }) }, [selectedId])
  function openResult(event: React.MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const url = new URL(event.currentTarget.href)
    if (url.origin !== window.location.origin || url.pathname !== "/workspace") return
    event.preventDefault()
    onClose()
    window.dispatchEvent(new CustomEvent(WORKSPACE_NAVIGATION_EVENT, { detail: { url: `${url.pathname}${url.search}` } }))
  }
  const toggle = <T extends string,>(items: T[], value: T) => items.includes(value) ? items.filter(item => item !== value) : [...items, value]
  async function inspect(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const revision = configRevision.current
    setBusy(true); setError(""); setPreview(null)
    try {
      const chosen = modelChoice ? JSON.parse(modelChoice) as [ArticleModelProviderKey, string] : undefined
      const outputPlatforms = publishMode === "owned"
        ? [...new Set(accounts.filter(account => accountIds.includes(account.id)).map(account => account.platform))]
        : selectedPlatforms
      if (managed && (!deadline || !(Date.parse(deadline) > Date.now()))) throw new Error("请选择将来的托管截止时间。")
      if (managed && !(Number(targetPercent) > 0 && Number(targetPercent) <= 100)) throw new Error("品牌提及率目标须大于 0%，且最高为 100%。")
      if (managed && (accountIds.length !== 1 || outputPlatforms.length !== 1)) throw new Error("请选择一个自有发布账号。")
      const input: GeoWorkflowInput = {
        clientId: client.id, teamId, requestId: createBackgroundRequestId("workflow"), goal, articleCount,
        maxCredits: Number(maxCredits), questionCount, models, platforms: outputPlatforms,
        writing: { source: writingSource,
          ...(writingSource === "custom" ? { topics: writingTopics.split(/\n/).map(line => line.trim()).filter(Boolean) } : {}),
          ...(writingSource === "materials" ? { materialIds } : {}),
          ...(writingSource === "strategy" ? { questionIds } : {}),
        },
        ...(questions.trim() ? { questions: questions.split(/\n/).map(line => line.trim()).filter(Boolean) } : {}),
        ...(chosen ? { modelProvider: chosen[0], model: chosen[1] } : {}),
        publishMode, publishAuthorized: publishMode !== "drafts" && authorized,
        ...(managed ? { mandate: { deadline: new Date(deadline).toISOString(), maxRounds, targetMentionPercent: Number(targetPercent) } } : {}),
        ...(publishMode === "owned" ? { accountIds } : {}),
        ...(publishMode === "news" ? { mediaIds, maxNewsPublishes: mediaIds.length } : {}),
        retestDelayHours: delayHours,
        knowledge: importText.trim() ? { mode: "import", text: importText.trim(), name: "自动执行补充资料.txt", autoCommit } : { mode: "reuse" },
        extensions: { imageText, ...(site ? { site: { enabled: true } } : {}) },
      }
      const result = await api<{ preview: GeoWorkflowPreview }>("/api/geo-workflows", json({ ...input, dryRun: true }))
      if (configRevision.current === revision) setPreview(result.preview)
    } catch (e) { if (configRevision.current === revision) setError(message(e)) } finally { setBusy(false) }
  }
  async function start() {
    if (!preview?.canStart || busy) return
    setBusy(true); setError("")
    try {
      const result = await api<{ run: GeoWorkflowRun }>("/api/geo-workflows", json({ ...preview.input, dryRun: false }))
      setSelectedId(result.run.id); setRun(result.run)
      setRuns(existing => [result.run, ...existing.filter(item => item.id !== result.run.id)])
    } catch (e) { setError(message(e)) } finally { setBusy(false) }
  }
  async function control(action: "pause" | "resume" | "cancel" | "handoff") {
    if (!run || busy) return
    setBusy(true); setError("")
    try {
      const result = await api<{ run: GeoWorkflowRun }>(`/api/geo-workflows/${encodeURIComponent(run.id)}`, { ...json({ action }), method: "PATCH" })
      setRun(result.run); setRuns(existing => existing.map(item => item.id === result.run.id ? result.run : item)); setConfirmStop(false)
    } catch (e) { setError(message(e)) } finally { setBusy(false) }
  }
  const ownedPlatforms = [...new Set(accounts.filter(account => accountIds.includes(account.id)).map(account => account.platform))]
  const outputCount = publishMode === "owned" ? ownedPlatforms.length : selectedPlatforms.length
  const selectedModel = modelChoice ? JSON.parse(modelChoice) as [string, string] : defaultModel && [defaultModel.providerKey, defaultModel.model]
  const availableChannels = channels.filter(channel => `${channel.name} ${channel.hostname} ${channel.category || ""}`.toLowerCase().includes(channelSearch.toLowerCase()))
  return <dialog ref={dialog} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); onClose() }}
    onClick={event => { if (event.target === event.currentTarget) { const box = event.currentTarget.getBoundingClientRect(); if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) onClose() } }}
    className="m-auto max-h-[min(94dvh,68rem)] w-[min(58rem,calc(100vw-1rem))] max-w-none flex-col overflow-hidden rounded-2xl border-0 bg-white p-0 text-slate-900 shadow-2xl open:flex backdrop:bg-slate-950/45 sm:w-[min(58rem,calc(100vw-3rem))]">
    <header className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 sm:px-7 sm:py-4">
      <div><h2 id={titleId} className="flex items-center gap-2.5 text-[21px] font-bold leading-tight sm:text-2xl"><Workflow aria-hidden="true" className="size-6 shrink-0 text-[#0958D9]" />GEO 自动执行</h2><p className="mt-1 break-words text-sm text-slate-600">{client.name}{selectedId ? " · 关闭窗口后任务继续" : ""}</p></div>
      <button type="button" onClick={onClose} aria-label="关闭自动执行" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"><X className="h-5 w-5" /></button>
    </header>
    <div ref={scrollArea} className="min-h-0 space-y-5 overflow-y-auto overscroll-contain px-4 py-4 sm:px-7 sm:py-5">
      {runs.length > 0 || selectedId ? <label className="block text-sm font-medium">查看任务<select aria-label="查看自动执行任务" value={selectedId} onChange={event => { setSelectedId(event.target.value); setConfirmStop(false); invalidate() }} className={fieldClass}><option value="">新建自动执行</option>{runs.map(item => <option key={item.id} value={item.id}>{new Date(item.createdAt).toLocaleString("zh-CN")} · {item.input.mandate ? "按目标托管 · " : ""}{runStatusLabels[item.status]}</option>)}{selectedId && !runs.some(item => item.id === selectedId) ? <option value={selectedId}>正在打开任务</option> : null}</select></label> : null}
      {error && selectedId ? <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{error}</p> : null}
      {selectedId ? run?.id === selectedId ? <WorkflowProgress run={run} openResult={openResult} requestHandoff={() => void control("handoff")} busy={busy}>
        {!['succeeded', 'cancelled', 'cancelling'].includes(run.status) ? <div className="mt-3 flex flex-wrap items-center gap-3">{["queued", "running", "waiting"].includes(run.status) ? <button type="button" disabled={busy} onClick={() => void control("pause")} className={secondaryClass}><Pause className="h-4 w-4" />暂停</button> : null}{["paused", "blocked", "failed", "waiting"].includes(run.status) ? <button type="button" disabled={busy} onClick={() => void control("resume")} className={primaryClass}><Play className="h-4 w-4" />继续执行</button> : null}<button type="button" disabled={busy} onClick={() => setConfirmStop(true)} className={secondaryClass}><Square className="h-3.5 w-3.5" />停止任务</button></div> : null}
        {confirmStop ? <div role="group" aria-label="确认停止任务" className="rounded-lg border border-amber-200 bg-amber-50 p-3"><p className="text-sm leading-6 text-amber-900">已完成的成果保留，进行中的任务按原规则结算，尚未使用的积分或次数退回。</p><div className="mt-3 flex gap-3"><button type="button" disabled={busy} onClick={() => void control("cancel")} className={secondaryClass}>确认停止</button><button type="button" onClick={() => setConfirmStop(false)} className={secondaryClass}>继续保留</button></div></div> : null}
      </WorkflowProgress> : <div role="status" className="flex items-center gap-2 py-10 text-sm text-slate-500"><LoaderCircle className="h-4 w-4 animate-spin" />正在读取任务</div> : <form id={formId} onSubmit={event => void inspect(event)} onChange={invalidate} className="space-y-5">
        {preview && <section ref={previewSection} tabIndex={-1} aria-label="执行前确认" className="space-y-4 rounded-xl bg-blue-50 p-4 focus-visible:outline-2 focus-visible:outline-blue-600 sm:p-5">
          <h3 className="text-lg font-bold">执行前确认</h3>
          <p className="text-sm leading-6 text-slate-700">{preview.billing === "premium" && preview.questionWalletCredits
            ? `自动生成检测题使用 ${preview.questionWalletCredits} 普通积分，其余步骤预计使用 ${preview.estimatedCredits - preview.questionWalletCredits} 高级版积分。`
            : preview.billing === "premium" ? "从本客户高级版积分扣除。" : "从普通积分余额扣除。"}按各步骤实际结果结算，未完成部分按原规则退回。预算上限 {preview.maxCredits.toLocaleString()} 积分{preview.newsPublishes ? `，另使用新闻投放次数 ${preview.newsPublishes} 次` : ""}。</p>
          <ScopeIdentities models={preview.input.models} platforms={preview.input.platforms} />
          {preview.input.mandate && <p className="text-sm leading-6 text-slate-700">
            固定检测题的品牌提及率目标为 <strong>{preview.input.mandate.targetMentionPercent}%</strong>，最多 {preview.input.mandate.maxRounds} 轮，至 {new Date(preview.input.mandate.deadline).toLocaleString("zh-CN")}。
            各轮共用 {preview.maxCredits.toLocaleString()} 积分上限。
          </p>}
          {publishMode === "owned" && <div><h4 className="mb-1 text-sm font-medium">本轮发布账号</h4><div className="flex flex-wrap gap-2">{accounts.filter(item => preview.input.accountIds?.includes(item.id)).map(account => <span key={account.id} className="rounded-md bg-white px-2 py-1 text-sm"><PlatformIdentity platform={account.platform} label={account.label || account.remote_name || account.platform}/></span>)}</div></div>}
          {publishMode === "news" && <div><h4 className="mb-1 text-sm font-medium">本轮新闻投放</h4><div className="flex flex-wrap gap-2">{channels.filter(item => preview.input.mediaIds?.includes(item.id)).map(channel => <span key={channel.id} className="flex items-center gap-1 rounded-md bg-white px-2 py-1 text-sm"><MediaMark channel={channel}/>{channel.name}</span>)}</div></div>}
          <WritingPreview preview={preview} />
          <details className="text-sm"><summary className="cursor-pointer font-medium">本轮 {preview.steps.length} 个步骤与费用</summary>
            <ol className="mt-2 divide-y divide-blue-100">{preview.steps.map(step => <li key={step.id} className="flex justify-between gap-2 py-1.5"><span>{step.label}</span><span className="shrink-0 tabular-nums">{step.estimatedCredits} 积分</span></li>)}</ol>
          </details>
          {preview.warnings.map((warning, index) => <p key={index} className="text-sm font-medium text-amber-800">{warning}</p>)}
        </section>}
        <label className="block text-base font-semibold">本次目标<input required maxLength={1000} value={goal} onChange={event => setGoal(event.target.value)} className={fieldClass} /></label>
        <fieldset><legend className="text-base font-semibold">执行到哪一步</legend>
          <div className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-4 sm:gap-2">{publishOptions.map(option => <label key={option.id} className="relative flex min-h-11 cursor-pointer flex-col items-start gap-1.5 rounded-lg border border-slate-300 p-2.5 text-sm leading-5 transition-colors has-[:checked]:border-blue-600 has-[:checked]:bg-blue-50 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-blue-600 motion-reduce:transition-none sm:p-3">
            <span className="flex w-full items-center justify-between gap-1"><option.icon aria-hidden="true" className="size-4 text-blue-700" />
            <input type="radio" name="publish-mode" value={option.id} checked={(managed ? "mandate" : publishMode) === option.id} onChange={() => {
              const mode = option.id === "mandate" ? "owned" : option.id
              setPublishMode(mode); setManaged(option.id === "mandate")
              if (option.id === "mandate") { setArticleCount(1); setAccountIds(existing => existing.length === 1 ? existing : []) }
              if (option.id === "news") { setArticleCount(1); setSelectedPlatforms([selectedPlatforms[0] || "zhihu"]) }
              setAuthorized(false)
              if (publishMode !== mode) { setChannelError(""); setChannelLoading(mode !== "drafts") }
            }} className="accent-blue-700" /></span>
            <span className="font-semibold">{option.label}</span><span className="hidden text-xs text-slate-600 sm:block">{option.text}</span>
          </label>)}</div>
        </fieldset>
        {managed && <fieldset className="space-y-3 rounded-xl border border-slate-200 p-4">
          <legend className="px-1 text-sm font-semibold">托管目标</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-sm font-medium">品牌提及率目标（%）<input type="number" required min={0} max={100} step="any" value={targetPercent} onChange={event => { setTargetPercent(event.target.value); setAuthorized(false) }} className={fieldClass} /></label>
            <label className="text-sm font-medium">最多检测轮数<input type="number" required min={2} max={8} value={maxRounds || ""} onChange={event => { setMaxRounds(Number(event.target.value)); setAuthorized(false) }} className={fieldClass} /></label>
            <label className="text-sm font-medium">截止时间（本地时间）<input type="datetime-local" required value={deadline} onChange={event => { setDeadline(event.target.value); setAuthorized(false) }} className={fieldClass} /></label>
          </div>
          <p className="text-xs leading-5 text-slate-600">发布 {delayHours} 小时后按相同问题和 AI 平台复测。可在「更多设置」调整间隔、指定问题。未指定时沿用客户问题或首轮生成的问题。</p>
        </fieldset>}
        <div className="grid grid-cols-2 gap-3 sm:gap-4"><label className="text-sm font-medium">文章主题数<input required type="number" min={1} max={publishMode === "news" || managed ? 1 : 30} readOnly={publishMode === "news" || managed} value={articleCount} onChange={event => setArticleCount(Number(event.target.value))} className={fieldClass} /></label><label className="text-sm font-medium">{managed ? "托管总积分上限" : "本次最多使用多少积分"}<input required type="number" min={0} max={1000000} placeholder="填写积分上限" value={maxCredits} onChange={event => { setMaxCredits(event.target.value); if (managed) setAuthorized(false) }} className={fieldClass} /></label></div>
        <section aria-label="本轮写作选题" className="space-y-3">
          <label className="block text-sm font-medium">本轮写作选题<select value={writingSource} onChange={event => { const source = event.target.value as GeoWorkflowWritingInput["source"]; setWritingSource(source); if (source === "materials") void refreshMaterials() }} className={fieldClass}>
            <option value="auto">自动使用现有选题</option><option value="custom">指定关键词或疑问句</option><option value="materials">使用导入的问题与优势</option><option value="strategy">选择已有策略问题</option>
          </select></label>
          {writingSource === "auto" ? <p className="text-xs leading-5 text-slate-500">优先使用已有写作选题；资料够用时跳过策略生成。</p> : null}
          {writingSource === "custom" ? <label className="block text-sm font-medium">写作关键词或疑问句（每行一个）<textarea required value={writingTopics} onChange={event => setWritingTopics(event.target.value)} rows={3} maxLength={15000} placeholder="这一轮只围绕这里填写的选题创作。" className={fieldClass} /></label> : null}
          {writingSource === "materials" ? <>
            <fieldset className="max-h-56 space-y-2 overflow-y-auto rounded-lg border border-slate-200 p-3"><legend className="px-1 text-sm">选择问题与优势（已选 {materialIds.length} 条）</legend>
              {materials.map(material => <label key={material.id} className="flex cursor-pointer items-start gap-2 text-sm"><input type="checkbox" checked={materialIds.includes(material.id)} onChange={() => setMaterialIds(toggle(materialIds, material.id))} className="mt-1 accent-blue-600" /><span className="min-w-0"><span className="block break-words">{material.question}</span><span className="block break-words text-xs leading-5 text-slate-500">{material.matchedAdvantage || "未填写优势"}</span></span></label>)}
              {!materials.length ? <p className="text-sm text-slate-500">{materialsLoading ? "正在读取选题" : "暂无导入选题，可在下面导入文件。"}</p> : null}
            </fieldset>
            {materialsError ? <p role="alert" className="text-sm text-amber-800">{materialsError}</p> : null}
            <details><summary className="cursor-pointer text-sm text-[#0958D9]">导入或管理选题</summary><div className="mt-2"><ArticleQuestionMaterialPanel clientId={client.id} teamId={teamId} materials={materials} loading={materialsLoading} loadError={materialsError} onRefresh={refreshMaterials} onUseMaterial={material => { setMaterialIds([material.id]); invalidate() }} /></div></details>
          </> : null}
          {writingSource === "strategy" ? <fieldset className="max-h-56 space-y-2 overflow-y-auto rounded-lg border border-slate-200 p-3"><legend className="px-1 text-sm">选择策略问题（已选 {questionIds.length} 条）</legend>{(client.keywordStrategy?.questions || []).map(question => <label key={question.id} className="flex cursor-pointer items-start gap-2 text-sm"><input type="checkbox" checked={questionIds.includes(question.id)} onChange={() => setQuestionIds(toggle(questionIds, question.id))} className="mt-1 accent-blue-600" /><span className="min-w-0 break-words">{question.question}{question.matched_advantage ? <span className="block text-xs leading-5 text-slate-500">{question.matched_advantage}</span> : null}</span></label>)}{!client.keywordStrategy?.questions?.length ? <p className="text-sm text-slate-500">暂无策略问题，可指定选题或导入已有问题与优势。</p> : null}</fieldset> : null}
          {writingSource !== "auto" ? <p className="text-xs leading-5 text-slate-500">每个平台按所选顺序生成指定篇数。</p> : null}
        </section>
        {publishMode !== "drafts" ? <section className="space-y-3 rounded-xl border border-slate-200 p-4" aria-label="发布范围">
          <h3 className="text-sm font-medium">{publishMode === "owned" ? "选择本次发布账号" : `选择新闻媒体（已选 ${mediaIds.length}/20）`}</h3>
          {channelLoading ? <p role="status" className="text-sm text-slate-500">正在读取可用渠道…</p> : null}
          {channelError ? <p role="alert" className="text-sm text-amber-800">{channelError}</p> : null}
          {publishMode === "owned" ? <div className="max-h-48 space-y-2 overflow-y-auto">{accounts.map(account => <label key={account.id} className="flex min-h-11 cursor-pointer flex-wrap items-center gap-2 rounded-lg px-2 text-sm hover:bg-slate-50"><input type={managed ? "radio" : "checkbox"} name={managed ? "mandate-account" : undefined} required={managed} checked={accountIds.includes(account.id)} onChange={() => { setAccountIds(managed ? [account.id] : toggle(accountIds, account.id)); setAuthorized(false) }} className="accent-blue-600" />{account.label || account.remote_name || account.platform}<span className="text-xs text-slate-500"><PlatformIdentity platform={account.platform} /> · {publishingStatusNames[account.state] || account.state}</span></label>)}{!channelLoading && !accounts.length ? <p className="text-sm text-slate-600">暂无账号，请先到发布投放添加并登录账号。</p> : null}</div> : <><input aria-label="搜索新闻媒体" placeholder="搜索媒体名称或网址" value={channelSearch} onChange={event => setChannelSearch(event.target.value)} className={fieldClass} /><div className="grid max-h-56 gap-2 overflow-y-auto sm:grid-cols-2">{availableChannels.map(channel => <label key={channel.id} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-2 hover:bg-slate-50"><input type="checkbox" checked={mediaIds.includes(channel.id)} disabled={!mediaIds.includes(channel.id) && mediaIds.length >= 20} onChange={() => { setMediaIds(toggle(mediaIds, channel.id)); setAuthorized(false) }} className="accent-blue-600" /><MediaMark channel={channel} /><span className="min-w-0 truncate text-sm" title={channel.name}>{channel.name}</span></label>)}</div><p className="text-xs leading-5 text-slate-500">使用新闻投放次数，每篇在每个媒体计一次；商业媒体额度独立。本轮选媒投放一篇稿件。</p></>}
          <label className="flex items-start gap-2 text-sm leading-6"><input required type="checkbox" checked={authorized} onChange={event => setAuthorized(event.target.checked)} className="mt-1.5 accent-blue-600" />{managed ? "我授权在上述期限和总预算内，按托管决策向所选账号发布各轮稿件。" : "我确认按以上范围发布本次生成的稿件。"}</label>
        </section> : null}
        <section className="space-y-4 border-y border-slate-200 py-4" aria-label="平台选择">
          <fieldset><legend className="text-base font-semibold">检测平台 <span className="ml-1 text-sm font-normal text-slate-600">已选 {models.length} 个 AI</span></legend>
            <div className="mt-2 flex flex-wrap gap-2">{Object.entries(modelLabels).map(([id, label]) => {
              const model = id as ModelKey
              return <label key={model} className={choiceClass}><input type="checkbox" checked={models.includes(model)} onChange={() => setModels(toggle(models, model))} className="accent-blue-700" />
                <ModelIdentity model={model} label={label} size="sm" /></label>
            })}</div>
          </fieldset>
          <fieldset><legend className="text-base font-semibold">稿件适配平台 <span className="ml-1 text-sm font-normal text-slate-600">{publishMode === "owned" ? "依发布账号自动适配" : publishMode === "news" ? "单选" : `已选 ${selectedPlatforms.length} 个`}</span></legend>
            <div className="mt-2 flex flex-wrap gap-2">{publishMode === "owned" ? ownedPlatforms.length
              ? ownedPlatforms.map(platform => <PlatformIdentity key={platform} platform={platform} size="sm" />)
              : <p className="text-sm text-slate-600">选择发布账号后显示对应平台。</p>
              : platforms.map(platform => <label key={platform.id} className={choiceClass}>
                <input type={publishMode === "news" ? "radio" : "checkbox"} name="article-platform" checked={selectedPlatforms.includes(platform.id)} onChange={() => setSelectedPlatforms(publishMode === "news" ? [platform.id] : toggle(selectedPlatforms, platform.id))} className="accent-blue-700" />
                <PlatformIdentity platform={platform.id} label={platform.label} size="sm" />
              </label>)}</div>
          </fieldset>
        </section>
        <details className="rounded-xl border border-slate-200"><summary className="flex min-h-11 cursor-pointer list-none items-center justify-between px-4 text-sm font-medium">更多设置<ChevronDown className="h-4 w-4 text-slate-400" /></summary><div className="space-y-4 border-t border-slate-100 p-4">
          <div className="grid gap-4 sm:grid-cols-2"><label className="text-sm font-medium">本次检测问题数<input required type="number" min={1} max={84} value={questionCount} onChange={event => setQuestionCount(Number(event.target.value))} className={fieldClass} /></label><label className="text-sm font-medium">发布后多少小时复测<input required type="number" min={0} max={2160} value={delayHours} onChange={event => setDelayHours(Number(event.target.value))} className={fieldClass} /></label></div>
          <label className="block text-sm font-medium">创作模型
            {selectedModel && <span className="ml-2"><ModelIdentity model={selectedModel[1]} provider={selectedModel[0]} /></span>}
            <select aria-label="创作模型" value={modelChoice} onChange={event => setModelChoice(event.target.value)} className={fieldClass}><option value="">系统默认模型</option>{modelOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
          </label>
          <label className="block text-sm font-medium">指定检测问题（选填，每行一个）<textarea value={questions} onChange={event => setQuestions(event.target.value)} rows={3} maxLength={42000} placeholder="只影响基线检测与复测。留空时复用客户问题；没有时自动生成。" className={fieldClass} /></label>
          <label className="block text-sm font-medium">补充企业资料（选填）<textarea value={importText} onChange={event => setImportText(event.target.value)} rows={3} maxLength={500000} placeholder="留空时复用现有企业资料库。" className={fieldClass} /></label>
          {importText.trim() ? <label className="flex items-start gap-2 text-sm leading-6"><input type="checkbox" checked={autoCommit} onChange={event => setAutoCommit(event.target.checked)} className="mt-1.5 accent-blue-600" />将没有重复、冲突或待审问题的资料自动入库；其余资料留待确认。</label> : null}
          <fieldset><legend className="text-sm font-medium">同时制作（选填）</legend><div className="mt-2 space-y-2"><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={imageText} onChange={event => setImageText(event.target.checked)} className="accent-blue-600" />将第一篇成稿制作成图文</label><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={site} onChange={event => setSite(event.target.checked)} className="accent-blue-600" />生成官网预览（高级版，保留已有草稿）</label></div></fieldset>
        </div></details>
      </form>}
    </div>
    {!selectedId && <footer className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 pb-[max(.75rem,env(safe-area-inset-bottom))] sm:px-7">
      {error && <p role="alert" className="mb-2 max-h-20 overflow-y-auto break-words text-sm text-red-700">{error}</p>}
      <div className="flex items-center justify-between gap-2 sm:gap-5">
        <div className="min-w-0">
          <p className="text-sm font-medium text-slate-700">{preview ? <>{preview.input.mandate ? "首轮预计" : "预计使用"} <strong className="text-xl font-bold tabular-nums text-blue-800">{preview.estimatedCredits.toLocaleString()}</strong> 积分</> : "费用待估算"}</p>
          <p className="mt-0.5 text-xs leading-5 text-slate-600">{preview ? `${preview.input.mandate ? "托管总上限" : "预算上限"} ${preview.maxCredits.toLocaleString()} 积分` : `${models.length} 个检测 AI · ${outputCount} 个稿件平台`}</p>
        </div>
        {preview ? <button type="button" disabled={busy || !preview.canStart} onClick={() => void start()} className={primaryClass}>
          {busy ? <LoaderCircle className="size-4 motion-safe:animate-spin"/> : <Play size={16}/>}确认并开始
        </button> : <button type="submit" form={formId} disabled={busy || !models.length || (publishMode !== "owned" && !selectedPlatforms.length)} className={primaryClass}>
          {busy ? <LoaderCircle className="size-4 motion-safe:animate-spin"/> : null}检查流程与费用<ArrowRight size={16}/>
        </button>}
      </div>
    </footer>}
  </dialog>
}
