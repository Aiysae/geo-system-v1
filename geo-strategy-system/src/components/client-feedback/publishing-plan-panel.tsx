"use client"

import { shanghaiDateOnly as today } from "@/lib/penetration/automation-time"

import { useCallback, useEffect, useMemo, useState } from "react"
import { createPortal } from "react-dom"
import {
  AlertTriangle,
  Bot,
  CalendarDays,
  Check,
  ChevronDown,
  CircleDollarSign,
  ClipboardCheck,
  CopyCheck,
  FileText,
  Loader2,
  Plus,
  Save,
  Settings2,
  Trash2,
  UsersRound,
  X,
} from "lucide-react"
import type { Client } from "@/types"
import { PlatformIdentity } from "@/components/platform-identity"
import sheet from "./publishing-plan-panel.module.css"
import { ModuleIcon } from "@/components/ui/module-icon"
import type { ClientExecutionProfile } from "@/types/client-feedback"
import type { ClientPublicationProgress } from "@/types/client-feedback"
import { toUserFacingError } from "@/lib/user-facing-errors"
import type {
  PublishingContentType,
  PublishingContentAsset,
  PublishingPlan,
  PublishingPlanInput,
  PublishingPlanRecommendation,
  PublishingPlatformConfig,
  PublishingTask,
  PublishingTaskStatus,
} from "@/types/publishing-plan"

type Payload = {
  plans: PublishingPlan[]
  current: PublishingPlan | null
  canEdit: boolean
  canManage: boolean
  costsVisible: boolean
  profile?: ClientExecutionProfile
}

const STATUS_LABELS: Record<PublishingTaskStatus, string> = {
  planned: "待执行",
  claimed: "执行中",
  completed: "已完成",
  failed: "未完成",
  skipped: "已跳过",
}

const CONTENT_LABELS: Record<PublishingContentType, string> = {
  article: "自媒体文章",
  authority_article: "权威稿件",
  video: "短视频",
}

function recommendationStatus(recommendation: PublishingPlanRecommendation): {
  label: string
  className: string
} {
  if (recommendation.recommendationMode === "ai_enhanced") {
    return { label: "AI 增强已完成", className: "border-[#A7E6D1] bg-[#EDFFF8] text-[#087A5B]" }
  }
  if (recommendation.recommendationMode === "ai_repaired") {
    return { label: "建议已校验", className: "border-[#A9D9FF] bg-[#EEF8FF] text-[#0958D9]" }
  }
  return { label: "报告建议已生成", className: "border-[#D4E0EA] bg-white text-[#526A83]" }
}

export default function PublishingPlanPanel({
  client,
  profile,
  onExecutionChanged,
  mode = "full",
  selectedDate: summaryDate,
  refreshKey = "",
}: {
  client: Client
  profile?: ClientExecutionProfile
  onExecutionChanged?: () => void
  mode?: "full" | "summary"
  selectedDate?: string
  refreshKey?: string
}) {
  const endpointPath = `/api/client-feedback/${encodeURIComponent(client.id)}/publishing-plans`
  const endpointFor = useCallback((suffix = "") => {
    const teamId = currentWorkspaceTeamId()
    return `${endpointPath}${suffix}${teamId ? `?teamId=${encodeURIComponent(teamId)}` : ""}`
  }, [endpointPath])
  const [payload, setPayload] = useState<Payload | null>(null)
  const [loading, setLoading] = useState(true)
  const [pending, setPending] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [editorOpen, setEditorOpen] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(true)
  const [draft, setDraft] = useState<PublishingPlanInput>(() => defaultInput(profile))
  const [recommendation, setRecommendation] = useState<PublishingPlanRecommendation | null>(null)
  const [view, setView] = useState<"quota" | "daily" | "reuse">("quota")
  const [selectedDate, setSelectedDate] = useState(today())
  const [completionTask, setCompletionTask] = useState<PublishingTask | null>(null)
  const [completionTitle, setCompletionTitle] = useState("")
  const [completionUrl, setCompletionUrl] = useState("")
  const [publicationProgress, setPublicationProgress] = useState<ClientPublicationProgress | null>(null)

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    setError("")
    try {
      const baseUrl = endpointFor()
      const response = await fetch(
        mode === "summary"
          ? `${baseUrl}${baseUrl.includes("?") ? "&" : "?"}summary=1`
          : baseUrl,
        { cache: "no-store" },
      )
      const body = await response.json().catch(() => null)
      if (!response.ok) throw new Error(body?.error || "发布规划读取失败")
      const next = body as Payload
      setPayload(next)
      setDraft(next.current?.input
        ? draftInputForEditor(next.current.input)
        : defaultInput(next.profile || profile))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "发布规划读取失败")
    } finally {
      if (!silent) setLoading(false)
    }
  }, [endpointFor, mode, profile])

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0)
    return () => window.clearTimeout(timer)
  }, [load, refreshKey])

  const plan = payload?.current || null
  const tasks = useMemo(() => plan?.calculation.tasks || [], [plan])
  const dates = useMemo(() => Array.from(new Set(tasks.map(task => task.plannedDate))).sort(), [tasks])
  const effectiveSelectedDate = dates.includes(selectedDate)
    ? selectedDate
    : dates.find(date => date >= today()) || dates[0] || selectedDate
  const selectedTasks = useMemo(
    () => tasks.filter(task => task.plannedDate === effectiveSelectedDate),
    [effectiveSelectedDate, tasks],
  )
  const completedCount = tasks.filter(task => task.status === "completed").length
  const completionRate = tasks.length > 0 ? completedCount / tasks.length : 0
  const progressDate = mode === "summary" ? summaryDate || today() : effectiveSelectedDate

  useEffect(() => {
    if (!plan?.id || !progressDate) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      const query = new URLSearchParams({
        date: progressDate,
        limit: "10000",
        progressOnly: "1",
      })
      const teamId = currentWorkspaceTeamId()
      if (teamId) query.set("teamId", teamId)
      void fetch(`${endpointPath}/${encodeURIComponent(plan.id)}/tasks?${query.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      }).then(async response => {
        const body = await response.json().catch(() => null)
        if (!response.ok) throw new Error(body?.error || "发布进度读取失败")
        if (!controller.signal.aborted) setPublicationProgress(body.progress || null)
      }).catch(caught => {
        if (caught instanceof DOMException && caught.name === "AbortError") return
        if (!controller.signal.aborted) setPublicationProgress(null)
      })
    }, 0)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [endpointPath, plan?.id, progressDate, refreshKey])

  function updateDraft(patch: Partial<PublishingPlanInput>) {
    setDraft(current => ({ ...current, ...patch }))
  }

  function updatePlatform(index: number, patch: Partial<PublishingPlatformConfig>) {
    setDraft(current => ({
      ...current,
      platformConfigs: current.platformConfigs.map((platform, currentIndex) => (
        currentIndex === index ? { ...platform, ...patch } : platform
      )),
    }))
  }

  async function generateRecommendation() {
    setPending("recommend")
    setError("")
    setNotice("")
    try {
      const response = await fetch(endpointFor("/recommend"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teamId: currentWorkspaceTeamId() || undefined,
          customerStage: draft.customerStage,
          useAi: true,
        }),
      })
      const body = await response.json().catch(() => null)
      if (!response.ok) throw new Error(toUserFacingError(body?.error, {
        status: response.status,
        subject: "平台建议",
        fallback: "平台建议暂未生成，请稍后重试。",
      }))
      const next = body.recommendation as PublishingPlanRecommendation
      setRecommendation(next)
      updateDraft({ platformConfigs: next.platformConfigs })
      setNotice(recommendationStatus(next).label)
    } catch (caught) {
      setError(toUserFacingError(caught, {
        subject: "平台建议",
        fallback: "平台建议暂未生成，请稍后重试。",
      }))
    } finally {
      setPending("")
    }
  }

  async function createDraft() {
    setPending("save")
    setError("")
    setNotice("")
    try {
      const response = await fetch(endpointFor(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teamId: currentWorkspaceTeamId() || undefined,
          input: draft,
          sourceSnapshot: recommendation?.sourceSnapshot || plan?.sourceSnapshot || [],
          recommendationModel: recommendation?.model,
          recommendationGeneratedAt: recommendation?.generatedAt,
        }),
      })
      const body = await response.json().catch(() => null)
      if (!response.ok) throw new Error(body?.error || "规划草案创建失败")
      const created = body.plan as PublishingPlan
      setPayload(current => current ? {
        ...current,
        current: created,
        plans: [created, ...current.plans.filter(item => item.id !== created.id)],
      } : current)
      setDraft(created.input)
      setEditorOpen(false)
      setDetailsOpen(true)
      setNotice(`第 ${created.version} 版规划草案已生成，请确认后启用`)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "规划草案创建失败")
    } finally {
      setPending("")
    }
  }

  async function activatePlan() {
    if (!plan || plan.status !== "draft") return
    setPending("activate")
    setError("")
    try {
      const response = await fetch(endpointFor(`/${encodeURIComponent(plan.id)}`), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "activate", teamId: currentWorkspaceTeamId() || undefined }),
      })
      const body = await response.json().catch(() => null)
      if (!response.ok) throw new Error(body?.error || "规划启用失败")
      setNotice("发布规划已启用，Agent 和团队成员现在可以读取每日任务")
      await load(true)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "规划启用失败")
    } finally {
      setPending("")
    }
  }

  async function viewPlan(planId: string) {
    if (!planId || planId === plan?.id) return
    setPending("view")
    setError("")
    try {
      const response = await fetch(endpointFor(`/${encodeURIComponent(planId)}`), { cache: "no-store" })
      const body = await response.json().catch(() => null)
      if (!response.ok) throw new Error(body?.error || "规划版本读取失败")
      const selected = body.plan as PublishingPlan
      setPayload(current => current ? { ...current, current: selected } : current)
      setDraft(selected.input)
      setDetailsOpen(true)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "规划版本读取失败")
    } finally {
      setPending("")
    }
  }

  async function deleteDraft() {
    if (!plan || plan.status !== "draft" || !window.confirm(`确认删除第 ${plan.version} 版规划草案吗？`)) return
    setPending("delete")
    setError("")
    try {
      const response = await fetch(endpointFor(`/${encodeURIComponent(plan.id)}`), { method: "DELETE" })
      const body = await response.json().catch(() => null)
      if (!response.ok) throw new Error(body?.error || "规划草案删除失败")
      setNotice("规划草案已删除")
      await load(true)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "规划草案删除失败")
    } finally {
      setPending("")
    }
  }

  async function completeTask() {
    if (!plan || !completionTask) return
    setPending(`complete:${completionTask.id}`)
    setError("")
    try {
      const response = await fetch(endpointFor(`/${encodeURIComponent(plan.id)}/tasks/${encodeURIComponent(completionTask.id)}`), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "complete",
          teamId: currentWorkspaceTeamId() || undefined,
          title: completionTitle,
          publishedUrl: completionUrl,
        }),
      })
      const body = await response.json().catch(() => null)
      if (!response.ok) throw new Error(body?.error || "发布任务完成失败")
      setCompletionTask(null)
      setCompletionTitle("")
      setCompletionUrl("")
      setNotice("发布任务已完成，并同步写入执行反馈")
      await load(true)
      onExecutionChanged?.()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "发布任务完成失败")
    } finally {
      setPending("")
    }
  }

  if (loading) {
    return <section className="flex min-h-36 items-center justify-center rounded-lg border border-[#D7E5F2] bg-white"><Loader2 className="h-5 w-5 animate-spin text-[#1677FF]" /></section>
  }

  if (mode === "summary") {
    return (
      <section className="overflow-hidden rounded-lg border border-[#BFDDF5] bg-white shadow-[0_16px_38px_-34px_rgba(0,78,180,.55)]">
        <div className="flex flex-col gap-3 border-b border-[#E3EDF6] bg-[linear-gradient(110deg,#F2F8FF,#F0FCFF)] px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#1677FF] text-white"><ClipboardCheck className="h-4 w-4" /></span>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-[#102A43]">{progressDate} 发布达成</h3>
              <p className="mt-0.5 text-xs text-[#51677d]">
                {plan ? `计划第 ${plan.version} 版 · 上传发布网址后自动核销` : "尚未在关键词策略中制定发布规划"}
              </p>
            </div>
          </div>
          {publicationProgress?.plannedCount ? (
            <span className="font-mono text-lg font-bold text-[#0958D9]">{Math.round(publicationProgress.completionRate * 100)}%</span>
          ) : null}
        </div>
        {plan && publicationProgress ? <PublicationProgressCompact progress={publicationProgress} /> : null}
        {error ? <p className="mt-2 text-xs text-rose-600">{error}</p> : null}
      </section>
    )
  }

  return (
    <section className="overflow-hidden rounded-lg border border-[#B9DDFC] bg-white shadow-[0_18px_44px_-36px_rgba(0,78,180,.55)]">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#DCEAF6] bg-[linear-gradient(120deg,#F2F8FF_0%,#F0FCFF_55%,#F7F5FF_100%)] px-4 py-4">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-[#1677FF] via-[#00AEEA] to-[#13C2C2] text-white shadow-sm"><ModuleIcon module="plan" className="h-5 w-5" /></span>
          <div className="min-w-0">
            <h3 className="text-lg font-bold text-[#102A43]">内容发布规划</h3>
            <p className="mt-1 text-xs text-[#51677d]">把关键词策略转成平台配额、内容资产和每日发布任务</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {plan ? <span className={`rounded-md px-2.5 py-1 text-xs font-bold ${plan.status === "active" ? "bg-emerald-100 text-emerald-700" : plan.status === "draft" ? "bg-amber-100 text-amber-700" : "bg-slate-100 text-slate-600"}`}>第 {plan.version} 版 · {plan.status === "active" ? "执行中" : plan.status === "draft" ? "待确认" : "历史版本"}</span> : null}
          {payload?.canManage && payload.plans.length > 1 && plan ? <select aria-label="查看发布规划版本" value={plan.id} onChange={event => void viewPlan(event.target.value)} disabled={pending === "view"} className="min-h-11 rounded-lg border border-[#C8D9E8] bg-white px-2 text-xs font-semibold text-[#526A83] outline-none focus:border-[#1677FF]">{payload.plans.map(item => <option key={item.id} value={item.id}>第 {item.version} 版 · {item.status === "active" ? "执行中" : item.status === "draft" ? "草案" : "历史"}</option>)}</select> : null}
          {payload?.canManage ? (
            <button type="button" onClick={() => { setDraft(plan?.input || defaultInput(payload?.profile || profile)); setEditorOpen(true) }} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[#91CAFF] bg-white px-3 text-xs font-semibold text-[#0958D9] transition hover:bg-[#EAF4FF]"><Settings2 className="h-3.5 w-3.5" />{plan ? "重新规划" : "制定规划"}</button>
          ) : null}
          {plan ? <button type="button" onClick={() => setDetailsOpen(value => !value)} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[#D7E5F2] bg-white px-3 text-xs font-semibold text-[#526A83]"><ChevronDown className={`h-3.5 w-3.5 transition ${detailsOpen ? "rotate-180" : ""}`} />{detailsOpen ? "收起" : "展开"}</button> : null}
        </div>
      </header>

      {error ? <div className="border-b border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">{error}</div> : null}
      {notice ? <div className="flex items-center gap-2 border-b border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-700"><Check className="h-3.5 w-3.5" />{notice}</div> : null}

      {!plan ? (
        <div className="flex min-h-44 flex-col items-center justify-center px-5 py-8 text-center">
          <ModuleIcon module="plan" className="h-8 w-8 text-[#1677FF]" />
          <p className="mt-3 text-sm font-semibold text-[#102A43]">还没有制定发布规划</p>
          <p className="mt-1 max-w-lg text-xs leading-5 text-[#51677d]">管理员可从已有检测和关键词策略中生成平台建议，再按客户预算形成每日任务。</p>
        </div>
      ) : detailsOpen ? (
        <div>
          <div className={`grid grid-cols-2 gap-px bg-[#DCE8F4] ${payload?.costsVisible ? "sm:grid-cols-2 xl:grid-cols-5" : "sm:grid-cols-2 xl:grid-cols-4"}`}>
            {payload?.costsVisible ? <Metric label="执行预算" value={money(plan.calculation.summary.executionBudgetCents)} icon={<CircleDollarSign />} /> : null}
            <Metric label="计划发布" value={`${plan.calculation.summary.totalPublicationCount} 次`} icon={<ClipboardCheck />} />
            <Metric label="需制作内容" value={`${plan.calculation.summary.uniqueContentCount} 篇/条`} icon={<FileText />} />
            <Metric label="跨平台复用" value={`${Math.round(plan.calculation.summary.reuseRate * 100)}%`} icon={<CopyCheck />} />
            <Metric label="账号缺口" value={`${plan.calculation.summary.accountGap} 个`} icon={<UsersRound />} alert={plan.calculation.summary.accountGap > 0} />
          </div>

          <div className="border-b border-[#E7EFF6] px-4 py-3">
            <div className="mb-2 flex items-center justify-between text-sm text-[#51677d]"><span>整体执行完成度</span><span className="font-mono font-bold text-[#0958D9]">{completedCount}/{tasks.length}</span></div>
            <div className="h-2 overflow-hidden rounded-full bg-[#E7EFF7]"><div className="h-full rounded-full bg-gradient-to-r from-[#1677FF] via-[#00AEEA] to-[#13C2C2]" style={{ width: `${Math.round(completionRate * 100)}%` }} /></div>
          </div>

          {plan.calculation.warnings.length > 0 && payload?.costsVisible ? (
            <div className="flex flex-wrap gap-2 border-b border-amber-100 bg-amber-50/70 px-4 py-2.5">
              {plan.calculation.warnings.map(message => <span key={message} className="inline-flex items-center gap-1 text-xs text-amber-700"><AlertTriangle className="h-3 w-3" />{message}</span>)}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E7EFF6] px-4 py-3">
            <div className="grid grid-cols-3 gap-1 rounded-lg bg-[#EEF5FC] p-1 text-xs font-semibold">
              {(["quota", "daily", "reuse"] as const).map(item => <button key={item} type="button" aria-pressed={view === item} onClick={() => setView(item)} className={`min-h-11 rounded-md px-3 transition ${view === item ? "bg-white text-[#0958D9] shadow-sm" : "text-[#51677d]"}`}>{item === "quota" ? "平台配额" : item === "daily" ? "每日任务" : "复用矩阵"}</button>)}
            </div>
            {plan.status === "draft" && payload?.canManage ? (
              <div className="flex gap-2">
                <button type="button" onClick={() => void deleteDraft()} disabled={Boolean(pending)} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-rose-200 px-2.5 text-xs font-semibold text-rose-600 disabled:opacity-50"><Trash2 className="h-3 w-3" />删除草案</button>
                <button type="button" onClick={() => void activatePlan()} disabled={Boolean(pending)} className="inline-flex min-h-11 items-center gap-1.5 rounded-md bg-[#0958D9] px-3 text-xs font-semibold text-white disabled:opacity-50">{pending === "activate" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}确认启用</button>
              </div>
            ) : null}
          </div>

          {view === "quota" ? <QuotaTable plan={plan} costsVisible={payload?.costsVisible === true} /> : null}
          {view === "daily" ? <DailyTasks dates={dates} selectedDate={effectiveSelectedDate} onDateChange={setSelectedDate} tasks={selectedTasks} assets={plan.calculation.assets} canEdit={payload?.canEdit === true && plan.status === "active"} onComplete={task => { setCompletionTask(task); setCompletionTitle(task.title || ""); setCompletionUrl("") }} /> : null}
          {view === "reuse" ? <ReuseMatrix plan={plan} /> : null}
        </div>
      ) : null}

      {editorOpen && typeof document !== "undefined" ? createPortal(
        <PlanEditor
          input={draft}
          recommendation={recommendation}
          pending={pending}
          onChange={updateDraft}
          onPlatformChange={updatePlatform}
          onRecommend={() => void generateRecommendation()}
          onSave={() => void createDraft()}
          onClose={() => setEditorOpen(false)}
        />,
        document.body,
      ) : null}

      {completionTask && typeof document !== "undefined" ? createPortal(
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-[#001B44]/45 p-4 backdrop-blur-sm" role="dialog" aria-modal="true">
          <div className="w-full max-w-lg rounded-lg border border-[#B9DDFC] bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#E7EFF6] px-4 py-3"><div><h4 className="text-sm font-bold">完成发布任务</h4><p className="mt-1 text-xs text-[#51677d]"><PlatformIdentity platform={completionTask.platformKey} label={completionTask.platformName} /> · 账号槽位 {completionTask.accountSlot}</p></div><button type="button" onClick={() => setCompletionTask(null)} className="rounded-md p-2 text-[#51677d] hover:bg-[#EEF5FC]" aria-label="关闭发布任务"><X className="h-4 w-4" /></button></div>
            <div className="space-y-4 p-4">
              <Field label="文章标题"><input value={completionTitle} onChange={event => setCompletionTitle(event.target.value)} className={inputClass()} placeholder="填写实际发布标题" /></Field>
              <Field label="发布后的文章网址"><input value={completionUrl} onChange={event => setCompletionUrl(event.target.value)} className={inputClass()} placeholder="https://..." /></Field>
              <button type="button" onClick={() => void completeTask()} disabled={!completionUrl.trim() || pending.startsWith("complete:")} className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-[#1677FF] to-[#00AEEA] text-xs font-bold text-white disabled:opacity-50">{pending.startsWith("complete:") ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}完成并写入执行反馈</button>
            </div>
          </div>
        </div>,
        document.body,
      ) : null}
    </section>
  )
}

function PlanEditor({
  input,
  recommendation,
  pending,
  onChange,
  onPlatformChange,
  onRecommend,
  onSave,
  onClose,
}: {
  input: PublishingPlanInput
  recommendation: PublishingPlanRecommendation | null
  pending: string
  onChange: (patch: Partial<PublishingPlanInput>) => void
  onPlatformChange: (index: number, patch: Partial<PublishingPlatformConfig>) => void
  onRecommend: () => void
  onSave: () => void
  onClose: () => void
}) {
  function addPlatform() {
    const index = input.platformConfigs.length + 1
    onChange({
      platformConfigs: [...input.platformConfigs, {
        id: `custom_${Date.now()}`,
        platformKey: `custom:${Date.now()}`,
        platformName: `自定义平台 ${index}`,
        category: "self_media",
        contentType: "article",
        enabled: true,
        weightBps: 1_000,
        dailyLimitPerAccount: 3,
        safeUtilizationBps: 8_000,
        existingAccountCount: 0,
        publishUnitCostCents: 300,
        maxReusePlatforms: 5,
      }],
    })
  }

  return (
    <div className="fixed inset-0 z-[80] overflow-y-auto bg-[#001B44]/48 p-3 backdrop-blur-sm sm:p-6" role="dialog" aria-modal="true" aria-label="制定发布规划">
      <div className="mx-auto w-full max-w-4xl overflow-hidden rounded-lg border border-[#B9DDFC] bg-white shadow-2xl">
        <header className="sticky top-0 z-10 flex items-center justify-between border-b border-[#DCEAF6] bg-white px-4 py-3 sm:px-5"><div><h3 className="text-base font-bold text-[#102A43]">制定发布规划</h3><p className="mt-1 text-xs text-[#51677d]">填写服务信息、选择平台，即可生成规划草案。</p></div><button type="button" onClick={onClose} className="rounded-md p-2 text-[#51677d] hover:bg-[#EEF5FC]" aria-label="关闭发布规划"><X className="h-4 w-4" /></button></header>
        <div className="space-y-5 p-4 sm:p-5">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="客户总服务费（元）"><input type="number" min="1" value={input.totalServiceFeeCents / 100} onChange={event => onChange({ totalServiceFeeCents: Math.round(Number(event.target.value || 0) * 100) })} className={inputClass()} /></Field>
            <Field label="服务开始日期"><input type="date" value={input.startDate} onChange={event => onChange({ startDate: event.target.value })} className={inputClass()} /></Field>
            <Field label="服务结束日期"><input type="date" value={input.endDate} onChange={event => onChange({ endDate: event.target.value })} className={inputClass()} /></Field>
            <Field label="客户阶段"><select value={input.customerStage} onChange={event => onChange({ customerStage: event.target.value === "maintenance" ? "maintenance" : "new_launch" })} className={inputClass()}><option value="new_launch">新客户冲刺</option><option value="maintenance">老客户维护</option></select></Field>
          </div>
          <section className="rounded-lg border border-[#D7E5F2] bg-[#F8FBFF] p-4" aria-label="发布平台">
            <div className="flex flex-wrap items-center justify-between gap-3"><h4 className="text-sm font-bold text-[#102A43]">发布平台</h4><div className="flex flex-wrap gap-2"><button type="button" onClick={addPlatform} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-[#C8D9E8] bg-white px-3 text-xs font-semibold text-[#526A83]"><Plus className="h-3.5 w-3.5" />添加平台</button><button type="button" onClick={onRecommend} disabled={pending === "recommend"} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-[#1677FF] px-3 text-xs font-semibold text-white hover:bg-[#0958D9] disabled:opacity-50">{pending === "recommend" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Bot className="h-3.5 w-3.5" />}AI读取报告推荐</button></div></div>
            {recommendation ? (() => {
              const status = recommendationStatus(recommendation)
              return <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className={`inline-flex min-h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold ${status.className}`}><Check className="h-3.5 w-3.5" />{status.label}</span>
                {recommendation.webEvidenceUsed ? <span className="text-xs text-[#51677d]">已结合 {recommendation.webSourceCount || 0} 条实时资料</span> : null}
              </div>
            })() : null}
            {recommendation && recommendation.notes.length > 0 ? <details className="mt-3 text-xs text-[#526A83]"><summary className="cursor-pointer">查看推荐依据</summary>{recommendation.notes.map(note => <p key={note} className="mt-2 leading-5">{note}</p>)}</details> : null}
            <div className="mt-4 space-y-3">
              {input.platformConfigs.length === 0 ? <p className="rounded-lg border border-dashed border-[#C8D9E8] px-4 py-6 text-center text-xs text-[#51677d]">先添加发布平台，或根据已有报告获取 AI 推荐。</p> : null}
              {input.platformConfigs.map((platform, index) => (
                <div key={platform.id} className="rounded-lg border border-[#DCE8F4] bg-white p-3">
                  <label className="mb-3 flex w-fit items-center gap-2 text-xs font-semibold text-[#526A83]"><input type="checkbox" checked={platform.enabled} onChange={event => onPlatformChange(index, { enabled: event.target.checked })} className="h-4 w-4 accent-[#1677FF]" /><PlatformIdentity platform={platform.platformKey} label={platform.platformName} size="xs" />启用</label>
                  <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_110px]">
                    <Field label="平台名称"><input value={platform.platformName} onChange={event => onPlatformChange(index, { platformName: event.target.value })} className={inputClass()} /></Field>
                    <Field label="内容类型"><select value={platform.contentType} onChange={event => onPlatformChange(index, { contentType: event.target.value as PublishingContentType })} className={inputClass()}><option value="article">自媒体文章</option><option value="authority_article">权威稿件</option><option value="video">短视频</option></select></Field>
                    <Field label="已有账号数"><input type="number" min="0" value={platform.existingAccountCount} onChange={event => onPlatformChange(index, { existingAccountCount: Number(event.target.value || 0) })} className={inputClass()} /></Field>
                  </div>
                </div>
              ))}
            </div>
          </section>
          <details className="group rounded-lg border border-[#D7E5F2] bg-white">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-semibold text-[#526A83] [&::-webkit-details-marker]:hidden"><span>高级设置</span><ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" /></summary>
            <div className="space-y-5 border-t border-[#E7EFF6] p-4">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="执行成本比例"><div className="relative"><input type="number" min="30" max="35" step="0.1" value={input.executionCostRateBps / 100} onChange={event => onChange({ executionCostRateBps: Math.round(Number(event.target.value || 32.5) * 100) })} className={inputClass("pr-8")} /><span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-[#536a80]">%</span></div></Field>
                <Field label="首月占总预算"><PercentInput value={input.firstMonthBudgetBps} disabled={input.customerStage === "maintenance"} onChange={value => onChange({ firstMonthBudgetBps: value })} /></Field>
                <Field label="前 7 天占首月预算"><PercentInput value={input.firstSevenDaysBudgetBps} disabled={input.customerStage === "maintenance"} onChange={value => onChange({ firstSevenDaysBudgetBps: value })} /></Field>
                <Field label="周期口径"><select value={input.periodMode} onChange={event => onChange({ periodMode: event.target.value === "calendar" ? "calendar" : "service" })} className={inputClass()}><option value="service">按服务周期</option><option value="calendar">按自然月</option></select></Field>
              </div>
          <div className="rounded-lg border border-[#C9E1F7] bg-[#F4FAFF] p-4">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <h4 className="text-sm font-bold text-[#102A43]">账号容量策略</h4>
                <p className="mt-1 text-xs leading-5 text-[#51677d]">系统会同时校验单账号日上限和安全利用率，任何账号都不会被安排超量任务。</p>
              </div>
              <div className="inline-flex w-full rounded-lg border border-[#B9DDFC] bg-white p-1 lg:w-auto" role="group" aria-label="账号容量策略">
                <button type="button" onClick={() => onChange({ capacityMode: "existing_accounts" })} className={`min-h-9 flex-1 rounded-md px-3 text-xs font-semibold transition lg:flex-none ${input.capacityMode === "existing_accounts" ? "bg-[#1677FF] text-white shadow-sm" : "text-[#526A83] hover:bg-[#EEF6FF]"}`}>按现有账号排期</button>
                <button type="button" onClick={() => onChange({ capacityMode: "planned_expansion" })} className={`min-h-9 flex-1 rounded-md px-3 text-xs font-semibold transition lg:flex-none ${input.capacityMode === "planned_expansion" ? "bg-[#1677FF] text-white shadow-sm" : "text-[#526A83] hover:bg-[#EEF6FF]"}`}>允许新增账号测算</button>
              </div>
            </div>
            <p className="mt-2 text-xs font-medium text-[#0958D9]">{input.capacityMode === "existing_accounts" ? "推荐：只生成当前账号能够真实执行的任务，超出容量的预算保留未分配。" : "用于扩容预演：系统会计算需新增的账号数，并按每个账号的日上限拆分任务。"}</p>
          </div>

              {input.platformConfigs.length > 0 ? <div className="overflow-x-auto">
                <table className="w-full min-w-[960px] text-left text-xs">
                  <caption className="mb-3 text-left font-semibold text-[#526A83]">平台执行参数</caption>
                  <thead><tr className="border-b border-[#DCE8F4] text-[#51677d]"><th className="pb-2 pr-2">平台</th><th className="pb-2 pr-2">权重</th><th className="pb-2 pr-2">单账号日上限</th><th className="pb-2 pr-2">安全利用率</th><th className="pb-2 pr-2">单次发布成本</th><th className="pb-2 pr-2">最多复用平台</th><th className="pb-2">推荐依据</th></tr></thead>
                  <tbody>{input.platformConfigs.map((platform, index) => <tr key={platform.id} className="border-b border-[#E7EFF6] align-top">
                    <th scope="row" className="py-2 pr-2 font-semibold text-[#526A83]"><PlatformIdentity platform={platform.platformKey} label={platform.platformName} size="xs" /></th>
                    <td className="py-2 pr-2"><PercentInput compact value={platform.weightBps} onChange={value => onPlatformChange(index, { weightBps: value })} /></td>
                    <td className="py-2 pr-2"><input type="number" min="1" value={platform.dailyLimitPerAccount} onChange={event => onPlatformChange(index, { dailyLimitPerAccount: Number(event.target.value || 1) })} aria-label={`${platform.platformName} 单账号日上限`} className={tableInputClass("w-20")} /></td>
                    <td className="py-2 pr-2"><PercentInput compact value={platform.safeUtilizationBps} onChange={value => onPlatformChange(index, { safeUtilizationBps: value })} /></td>
                    <td className="py-2 pr-2"><div className="relative w-24"><input type="number" min="0" step="0.01" value={platform.publishUnitCostCents / 100} onChange={event => onPlatformChange(index, { publishUnitCostCents: Math.round(Number(event.target.value || 0) * 100) })} aria-label={`${platform.platformName} 单次发布成本`} className={tableInputClass("w-24 pr-5")} /><span className="absolute right-2 top-1/2 -translate-y-1/2 text-[#536a80]">元</span></div></td>
                    <td className="py-2 pr-2"><input type="number" min="1" value={platform.maxReusePlatforms} onChange={event => onPlatformChange(index, { maxReusePlatforms: Number(event.target.value || 1) })} aria-label={`${platform.platformName} 最多复用平台`} className={tableInputClass("w-20")} /></td>
                    <td className="max-w-56 py-2 text-[#51677d]"><span className="line-clamp-3 leading-4">{platform.recommendationReason || "人工添加平台"}</span></td>
                  </tr>)}</tbody>
                </table>
              </div> : null}
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="每篇普通文章制作成本（元）"><MoneyInput value={input.contentCreationCostsCents.article} onChange={value => onChange({ contentCreationCostsCents: { ...input.contentCreationCostsCents, article: value } })} /></Field>
                <Field label="每篇权威稿件制作成本（元）"><MoneyInput value={input.contentCreationCostsCents.authority_article} onChange={value => onChange({ contentCreationCostsCents: { ...input.contentCreationCostsCents, authority_article: value } })} /></Field>
                <Field label="每条视频制作成本（元）"><MoneyInput value={input.contentCreationCostsCents.video} onChange={value => onChange({ contentCreationCostsCents: { ...input.contentCreationCostsCents, video: value } })} /></Field>
              </div>
            </div>
          </details>
        </div>
        <footer className="sticky bottom-0 flex flex-wrap items-center justify-end gap-2 border-t border-[#DCEAF6] bg-white px-4 py-3"><button type="button" onClick={onClose} className="h-9 rounded-lg border border-[#C8D9E8] px-4 text-xs font-semibold text-[#526A83]">取消</button><button type="button" onClick={onSave} disabled={pending === "save" || input.platformConfigs.length === 0} className="inline-flex h-9 items-center gap-2 rounded-lg bg-gradient-to-r from-[#1677FF] to-[#00AEEA] px-4 text-xs font-bold text-white disabled:opacity-50">{pending === "save" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}生成规划草案</button></footer>
      </div>
    </div>
  )
}

function PublicationProgressCompact({ progress }: { progress: ClientPublicationProgress }) {
  const metrics = [
    { label: "计划", value: progress.plannedCount, color: "text-[#0958D9]", surface: "bg-[#EAF4FF]" },
    { label: "已发布", value: progress.actualCount, color: "text-emerald-700", surface: "bg-emerald-50" },
    { label: "待完成", value: progress.remainingCount, color: "text-amber-700", surface: "bg-amber-50" },
    { label: "超额", value: progress.overageCount, color: "text-fuchsia-700", surface: "bg-fuchsia-50" },
  ]

  return (
    <div>
      <div className="grid grid-cols-2 gap-px bg-[#E3EDF6] sm:grid-cols-4">
        {metrics.map(metric => (
          <div key={metric.label} className="bg-white px-4 py-3">
            <div className={`inline-flex rounded-md px-2 py-1 text-xs font-semibold ${metric.surface} ${metric.color}`}>{metric.label}</div>
            <p className={`mt-2 font-mono text-lg font-bold ${metric.color}`}>{metric.value}</p>
          </div>
        ))}
      </div>

      {progress.platforms.length > 0 ? (
        <div className="divide-y divide-[#EDF2F7] px-4">
          {progress.platforms.map(platform => {
            const rate = platform.plannedCount > 0
              ? Math.min(100, Math.round((platform.matchedCount / platform.plannedCount) * 100))
              : platform.actualCount > 0 ? 100 : 0
            return (
              <div key={platform.platformKey} className="grid gap-2 py-3 sm:grid-cols-[minmax(88px,0.7fr)_minmax(120px,1.3fr)_auto] sm:items-center">
                <div className="min-w-0">
                  <PlatformIdentity platform={platform.platformKey} label={platform.platformName} className="font-semibold text-[#102A43]" />
                  <p className="mt-0.5 text-xs text-[#536a80]">已发布 {platform.actualCount} / 计划 {platform.plannedCount}</p>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-[#E7EFF7]" aria-label={`${platform.platformName} 完成度 ${rate}%`}>
                  <div className="h-full rounded-full bg-gradient-to-r from-[#1677FF] via-[#00AEEA] to-[#13C2C2] transition-[width]" style={{ width: `${rate}%` }} />
                </div>
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  {platform.remainingCount > 0 ? <span className="rounded bg-amber-50 px-1.5 py-1 text-amber-700">待 {platform.remainingCount}</span> : null}
                  {platform.overageCount > 0 ? <span className="rounded bg-fuchsia-50 px-1.5 py-1 text-fuchsia-700">超 {platform.overageCount}</span> : null}
                  {platform.remainingCount === 0 && platform.plannedCount > 0 ? <span className="rounded bg-emerald-50 px-1.5 py-1 text-emerald-700">达标</span> : null}
                  {platform.plannedCount === 0 ? <span className="rounded bg-slate-100 px-1.5 py-1 text-slate-600">计划外</span> : null}
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <p className="px-4 py-6 text-center text-xs text-[#536a80]">当天暂无发布计划或执行记录</p>
      )}

      {progress.needsReviewCount > 0 ? (
        <div className="flex items-center gap-2 border-t border-amber-100 bg-amber-50 px-4 py-2.5 text-xs text-amber-700">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          {progress.needsReviewCount} 条网址尚未识别平台，请删除后重新导入并手动选择平台。
        </div>
      ) : null}
    </div>
  )
}

function QuotaTable({ plan, costsVisible }: { plan: PublishingPlan; costsVisible: boolean }) {
  return <div className={sheet.quotaWrap}><table className={sheet.quotaTable} aria-label="各平台配额"><thead><tr className="border-b border-[#E7EFF6] bg-[#F8FBFF] text-xs text-[#51677d]"><th className="px-4 py-3">平台</th><th className="px-3 py-3">权重</th><th className="px-3 py-3">发布额度</th><th className="px-3 py-3">日发布能力</th><th className="px-3 py-3">账号规划</th>{costsVisible ? <th className="px-3 py-3">计划成本</th> : null}<th className="px-4 py-3">依据</th></tr></thead><tbody>{plan.calculation.platformQuotas.map(quota => {
    const config = plan.input.platformConfigs.find(item => item.platformKey === quota.platformKey)
    const configuredLimit = quota.dailyLimitPerAccount ?? config?.dailyLimitPerAccount ?? quota.effectiveDailyLimitPerAccount
    const utilization = quota.safeUtilizationBps ?? config?.safeUtilizationBps ?? 10_000
    const plannedAccounts = quota.plannedAccountCount ?? quota.requiredAccountCount
    const additionalAccounts = quota.additionalAccountCount ?? quota.accountGap
    const capacity = quota.dailyCapacity ?? quota.effectiveDailyLimitPerAccount * (plan.input.capacityMode === "existing_accounts" ? quota.existingAccountCount : plannedAccounts)
    return <tr key={quota.platformKey}>
      <th scope="row">
        <PlatformIdentity platform={quota.platformKey} label={quota.platformName} />
        <small>{CONTENT_LABELS[quota.contentType]}</small>
      </th>
      <td data-label="权重">{(quota.weightBps / 100).toFixed(1)}%</td>
      <td data-label="发布额度"><strong className="text-lg text-[#0958D9]">{quota.publicationCount}</strong> 次</td>
      <td data-label="日发布能力">
        <strong>计划 {quota.peakDailyCount} / 容量 {capacity}</strong>
        <small>单号 {quota.effectiveDailyLimitPerAccount} / {configuredLimit} 篇 · {(utilization / 100).toFixed(0)}%</small>
      </td>
      <td data-label="账号规划">
        <span>{plannedAccounts} 计划 / {quota.existingAccountCount} 已有</span>
        {additionalAccounts > 0 && <small className="font-semibold !text-amber-800">需新增 {additionalAccounts} 个</small>}
        {quota.capacityConstrained && <small>已按现有容量限制</small>}
      </td>
      {costsVisible && <td data-label="计划成本">{money(quota.plannedCostCents)}</td>}
      <td data-label="依据">{config?.recommendationReason || "人工配置"}</td>
    </tr>
  })}</tbody></table></div>
}

function plannedContentLabel(asset: PublishingContentAsset | undefined, number?: number) {
  if (!asset) return "计划内容"
  return asset.title || asset.question || `${CONTENT_LABELS[asset.contentType]} ${number}`
}

function DailyTasks({ dates, selectedDate, onDateChange, tasks, assets, canEdit, onComplete }: { dates: string[]; selectedDate: string; onDateChange: (value: string) => void; tasks: PublishingTask[]; assets: PublishingContentAsset[]; canEdit: boolean; onComplete: (task: PublishingTask) => void }) {
  const assetMap = new Map(assets.map((asset, index) => [asset.id, { asset, number: index + 1 }]))
  const groups = Array.from(tasks.reduce((map, task) => {
    const key = `${task.platformKey}\u0000${task.accountSlot}`
    const current = map.get(key) || { key, platformKey: task.platformKey, platformName: task.platformName, accountSlot: task.accountSlot, tasks: [] as PublishingTask[] }
    current.tasks.push(task)
    map.set(key, current)
    return map
  }, new Map<string, { key: string; platformKey: string; platformName: string; accountSlot: number; tasks: PublishingTask[] }>()).values())
  return <div><div className="flex flex-wrap items-center gap-2 border-b border-[#E7EFF6] bg-[#F8FBFF] px-4 py-3"><CalendarDays className="h-4 w-4 text-[#1677FF]" /><select aria-label="发布任务日期" value={selectedDate} onChange={event => onDateChange(event.target.value)} className="min-h-11 rounded-md border border-[#C8D9E8] bg-white px-2 text-sm outline-none focus:border-[#1677FF]">{dates.map(date => <option key={date} value={date}>{date}</option>)}</select><span className="text-xs text-[#51677d]">当日 {tasks.length} 项发布任务 · {groups.length} 个账号槽位</span></div><div className="divide-y divide-[#DCE8F4]">{tasks.length === 0 ? <div className="px-4 py-10 text-center text-xs text-[#536a80]">当天没有发布任务</div> : groups.map(group => <section key={group.key}><div className="flex items-center justify-between bg-[#F6FAFE] px-4 py-2"><div className="flex items-center gap-2"><span className="text-xs font-bold text-[#102A43]"><PlatformIdentity platform={group.platformKey} label={group.platformName} /></span><span className="rounded bg-[#E5F1FF] px-2 py-1 text-xs font-semibold text-[#0958D9]">账号槽位 {group.accountSlot}</span></div><span className="text-xs font-semibold text-[#526A83]">{group.tasks.length} 篇</span></div><div className="divide-y divide-[#EDF2F7]">{group.tasks.map(task => {
    const record = assetMap.get(task.assetId)
    const asset = record?.asset
    return <article key={task.id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center"><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><span className={`rounded px-1.5 py-0.5 text-xs font-semibold ${task.status === "completed" ? "bg-emerald-50 text-emerald-700" : task.status === "failed" ? "bg-rose-50 text-rose-700" : "bg-amber-50 text-amber-700"}`}>{STATUS_LABELS[task.status]}</span></div><p className="mt-1 break-words text-sm font-semibold text-[#243f59]">{plannedContentLabel(asset, record?.number)}</p>{asset?.matchedAdvantage ? <p className="mt-1 line-clamp-2 text-xs leading-4 text-emerald-700">匹配优势：{asset.matchedAdvantage}</p> : null}{task.publishedUrl ? <a href={task.publishedUrl} target="_blank" rel="noreferrer" className="mt-1 block truncate text-xs text-[#1677FF] underline">{task.publishedUrl}</a> : null}</div>{canEdit && task.status !== "completed" ? <button type="button" onClick={() => onComplete(task)} className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-md bg-[#0958D9] px-3 text-xs font-semibold text-white"><Check className="h-3 w-3" />登记完成</button> : null}</article>
  })}</div></section>)}</div></div>
}

function ReuseMatrix({ plan }: { plan: PublishingPlan }) {
  const platforms = plan.calculation.platformQuotas.slice(0, 8)
  const assets = plan.calculation.assets.slice(0, 30)
  const pairs = new Set(plan.calculation.tasks.map(task => `${task.assetId}\u0000${task.platformKey}`))
  return <>
    <div className="hidden overflow-x-auto md:block">
      <table className="w-full border-collapse text-center text-sm" aria-label="内容资产与平台复用矩阵">
        <thead className="border-b border-slate-200 bg-slate-50 text-slate-600"><tr>
          <th scope="col" className="min-w-40 px-4 py-3 text-left">内容资产</th>
          {platforms.map(platform => <th scope="col" key={platform.platformKey} className="px-3 py-3">
            <PlatformIdentity platform={platform.platformKey} label={platform.platformName} size="xs" />
          </th>)}
        </tr></thead>
        <tbody>{assets.map(asset => <tr key={asset.id} className="border-b border-slate-100">
          <th scope="row" className="px-4 py-3 text-left font-semibold text-slate-800">{plannedContentLabel(asset, assets.indexOf(asset) + 1)}<small className="block text-xs font-normal text-slate-600">{CONTENT_LABELS[asset.contentType]}</small></th>
          {platforms.map(platform => <td key={platform.platformKey} className="px-3 py-3">
            {pairs.has(`${asset.id}\u0000${platform.platformKey}`) ? <><Check className="mx-auto size-5 text-emerald-700" aria-hidden="true" /><span className="sr-only">已安排</span></> : <><span aria-hidden="true" className="text-slate-400">—</span><span className="sr-only">未安排</span></>}
          </td>)}
        </tr>)}</tbody>
      </table>
    </div>
    <div className="divide-y divide-slate-200 md:hidden">
      {platforms.map(platform => {
        const matched = assets.filter(asset => pairs.has(`${asset.id}\u0000${platform.platformKey}`))
        return <details key={platform.platformKey} className="group px-4">
          <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-2 py-2 [&::-webkit-details-marker]:hidden">
            <PlatformIdentity platform={platform.platformKey} label={platform.platformName} className="text-sm font-semibold" />
            <span className="flex items-center gap-2 text-sm text-slate-600">已安排 {matched.length} 项<ChevronDown className="size-4 group-open:rotate-180" aria-hidden="true" /></span>
          </summary>
          {matched.length ? <ul className="space-y-2 pb-4">{matched.map(asset => <li key={asset.id} className="flex items-start gap-2 text-sm">
            <Check className="mt-1 size-4 shrink-0 text-emerald-700" aria-hidden="true" /><span className="min-w-0 [overflow-wrap:anywhere]">{plannedContentLabel(asset, assets.indexOf(asset) + 1)}<small className="block text-xs text-slate-600">{CONTENT_LABELS[asset.contentType]}</small></span>
          </li>)}</ul> : <p className="pb-4 text-sm text-slate-600">当前展示范围内还没有安排内容。</p>}
        </details>
      })}
    </div>
    {(plan.calculation.assets.length > assets.length || plan.calculation.platformQuotas.length > platforms.length) && <p className="px-4 py-3 text-xs text-slate-600">当前展示 {assets.length} 项内容、{platforms.length} 个平台。完整安排可在每日任务中查看。</p>}
  </>
}

function Metric({ label, value, icon, alert = false }: { label: string; value: string; icon: React.ReactNode; alert?: boolean }) {
  return <div className="bg-white px-4 py-4"><div className={`flex h-7 w-7 items-center justify-center rounded-md ${alert ? "bg-amber-50 text-amber-600" : "bg-[#EAF4FF] text-[#1677FF]"}`}>{icon}</div><p className="mt-2 text-xs font-medium text-[#536a80]">{label}</p><p className={`mt-1 text-2xl font-bold tabular-nums ${alert ? "text-amber-700" : "text-[#102A43]"}`}>{value}</p></div>
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block text-xs font-semibold text-[#526A83]"><span className="mb-1.5 block">{label}</span>{children}</label>
}

function PercentInput({ value, onChange, disabled = false, compact = false }: { value: number; onChange: (value: number) => void; disabled?: boolean; compact?: boolean }) {
  return <div className={`relative ${compact ? "w-20" : ""}`}><input type="number" min="0" max="100" step="0.1" disabled={disabled} value={value / 100} onChange={event => onChange(Math.round(Number(event.target.value || 0) * 100))} className={compact ? tableInputClass("w-20 pr-5") : inputClass("pr-8")} /><span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-[#536a80]">%</span></div>
}

function MoneyInput({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  return <div className="relative"><input type="number" min="0" step="0.01" value={value / 100} onChange={event => onChange(Math.round(Number(event.target.value || 0) * 100))} className={inputClass("pr-8")} /><span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-[#536a80]">元</span></div>
}

function defaultInput(profile?: ClientExecutionProfile): PublishingPlanInput {
  const startDate = profile?.startDate || today()
  return {
    capacityMode: "existing_accounts",
    totalServiceFeeCents: 1_000_000,
    executionCostRateBps: 3_250,
    startDate,
    endDate: profile?.endDate || addMonthsMinusOne(startDate, 3),
    periodMode: profile?.periodMode || "service",
    customerStage: "new_launch",
    firstMonthBudgetBps: 5_000,
    firstSevenDaysBudgetBps: 5_000,
    contentCreationCostsCents: { article: 0, authority_article: 0, video: 0 },
    platformConfigs: [],
  }
}

function draftInputForEditor(input: PublishingPlanInput): PublishingPlanInput {
  return {
    ...input,
    capacityMode: input.capacityMode || "planned_expansion",
  }
}

function currentWorkspaceTeamId(): string {
  if (typeof window === "undefined") return ""
  return String(new URL(window.location.href).searchParams.get("teamId") || "").trim().slice(0, 200)
}

function addMonthsMinusOne(value: string, months: number): string {
  const [year, month, day] = value.split("-").map(Number)
  const target = new Date(Date.UTC(year, month - 1 + months, 1))
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
  const date = new Date(Date.UTC(
    target.getUTCFullYear(),
    target.getUTCMonth(),
    Math.min(day, lastDay),
  ))
  date.setUTCDate(date.getUTCDate() - 1)
  return date.toISOString().slice(0, 10)
}

function money(cents: number): string {
  return new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY", maximumFractionDigits: 2 }).format(cents / 100)
}

function inputClass(extra = ""): string {
  return `h-10 w-full rounded-lg border border-[#C8D9E8] bg-white px-3 text-xs font-normal text-[#102A43] outline-none transition focus:border-[#1677FF] focus:ring-2 focus:ring-[#1677FF]/10 disabled:bg-[#F1F5F9] ${extra}`
}

function tableInputClass(extra = ""): string {
  return `h-8 rounded-md border border-[#C8D9E8] bg-white px-2 text-xs font-normal text-[#102A43] outline-none focus:border-[#1677FF] ${extra}`
}
