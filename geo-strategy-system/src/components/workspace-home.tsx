"use client"

import { useEffect, useState, type ReactNode } from "react"
import Link from "next/link"
import { ArrowRight, Check, Clock3, LoaderCircle } from "lucide-react"
import { ModuleBadge, type ModuleKey } from "@/components/ui/module-icon"
import { WorkspaceWaterBackdrop } from "@/components/workspace-water"
import { GeoWorkflowEntry } from "@/components/geo-workflow/workflow-entry"
import { hasDashboardModulePermission, type DashboardModuleKey } from "@/components/sidebar/workspace-sidebar"
import { hasTeamPermission } from "@/lib/team-permissions"
import { buildPremiumWorkspaceUrl, buildPublishingWorkspaceUrl } from "@/lib/premium/workspace-navigation"
import { sitePermissions } from "@/lib/premium-site/permissions"
import type { Client, WorkspaceAccountAccess } from "@/types"
import type { TaskCenterListResponse, TaskCenterTask } from "@/types/task-center"
import styles from "./workspace-water.module.css"

const TASK_STATUS: Record<TaskCenterTask["status"], string> = {
  queued: "排队中", running: "处理中", retrying: "重试中", succeeded: "已完成",
  partial: "部分完成", failed: "待处理", cancelled: "已取消", blocked: "待处理",
}

export function WorkspaceHome({ client, access, onModuleChange, onOpenKnowledge, onOpenUpdates, assistantLink }: {
  client: Client
  access: WorkspaceAccountAccess
  onModuleChange: (module: DashboardModuleKey) => void
  onOpenKnowledge: () => void
  onOpenUpdates: () => void
  assistantLink?: ReactNode
}) {
  const [tasks, setTasks] = useState<TaskCenterTask[] | null>(null)
  const [taskError, setTaskError] = useState(false)
  const permissions = access.permissionKeys || []
  const canView = (module: DashboardModuleKey) => access.mode === "standard"
    || hasDashboardModulePermission(permissions, module, "view")
  const canUse = (module: DashboardModuleKey) => access.mode === "standard"
    || (access.mode === "team" && !access.teamReadOnly
      && ["execute", "edit", "manage"].some(action => hasDashboardModulePermission(permissions, module, action as "execute" | "edit" | "manage")))
  const canEditKnowledge = access.mode === "standard" || (access.mode === "team" && !access.teamReadOnly && hasTeamPermission(permissions, "client", "edit"))
  const canViewKnowledge = access.mode === "standard" || (access.mode === "team" && hasTeamPermission(permissions, "client", "view"))
  const materialCount = client.knowledgeBase?.assets?.filter(item => item.status !== "archived").length || 0
  const hasKnowledge = Boolean(client.knowledgeBase?.summary?.trim() || materialCount)
  const hasArticle = canView("article") && Boolean(client.articleGeneration?.output?.trim())
  const hasDetection = canView("penetration") && Boolean(client.penetration)
  const teamId = access.mode === "team" ? access.teamId : undefined

  useEffect(() => {
    const controller = new AbortController()
    const refresh = async () => {
      try {
        const response = await fetch("/api/task-center?limit=60", { cache: "no-store", signal: controller.signal })
        if (!response.ok) throw new Error("任务读取失败")
        const result = await response.json() as TaskCenterListResponse
        if (!controller.signal.aborted) {
          setTasks(result.tasks.filter(task => task.clientId === client.id && (task.teamId || undefined) === teamId))
          setTaskError(false)
        }
      } catch {
        if (!controller.signal.aborted) setTaskError(true)
      }
    }
    void refresh()
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh() }, 30_000)
    return () => { controller.abort(); window.clearInterval(timer) }
  }, [client.id, teamId])

  const visibleTasks = (tasks || []).filter(task => access.mode === "standard"
    || hasTeamPermission(permissions, task.module, "view"))
  const attentionTasks = visibleTasks.filter(task => ["queued", "running", "retrying", "failed", "blocked", "partial"].includes(task.status)).slice(0, 5)
  const recentTasks = visibleTasks.filter(task => task.status === "succeeded").slice(0, 4)
  const primary: { module: ModuleKey; title: string; description: string; label: string; action: () => void } = !hasKnowledge && canEditKnowledge
    ? { module: "knowledge", title: "先把企业资料准备好", description: "导入企业介绍、产品或案例，后续创作可直接复用。", label: "导入企业资料", action: onOpenKnowledge }
    : hasArticle && canUse("article")
      ? { module: "article", title: "继续处理已有文章", description: "审阅、编辑当前稿件，确认后选择发布渠道。", label: "审阅文章", action: () => onModuleChange("article") }
      : canUse("article")
        ? { module: "article", title: "开始创作一篇文章", description: hasKnowledge ? "企业资料已就绪，输入主题即可开始。" : "输入主题并补充本篇资料，即可开始创作。", label: "写文章", action: () => onModuleChange("article") }
        : canUse("penetration")
          ? { module: "penetration", title: "查看品牌在 AI 搜索中的表现", description: "设置本次检测范围，确认费用后开始检测。", label: "前往检测", action: () => onModuleChange("penetration") }
          : { module: "tasks", title: "查看已获授权的工作成果", description: "可用功能按团队分配的权限显示。", label: "查看任务与成果", action: onOpenUpdates }

  return <div className={styles.home} data-water-surface="ambient">
    <WorkspaceWaterBackdrop />
    <div className={`geo-page-wrap ${styles.content}`}>
    <section className={styles.hero}>
      <div className="flex items-center gap-3"><ModuleBadge module={primary.module} size="lg" /><h1 className={`geo-display-title ${styles.heroTitle}`}>{primary.title}</h1></div>
      <p className={`mt-3 max-w-2xl text-sm leading-6 ${styles.heroDescription}`}>{primary.description}</p>
      <div className="flex flex-wrap items-center gap-x-3">
        <button type="button" onClick={primary.action} className={styles.primaryAction}>{primary.label}<ArrowRight className="h-4 w-4" /></button>
        {assistantLink}
      </div>
      {!hasKnowledge && canViewKnowledge ? <div className={`mt-5 flex flex-wrap gap-x-6 gap-y-2 text-xs ${styles.heroProgress}`} aria-label="资料准备进度">
        <span className="inline-flex items-center gap-1.5"><Check className="h-4 w-4" />企业已创建</span>
        <span className="inline-flex items-center gap-1.5"><Clock3 className="h-4 w-4" />企业介绍、产品与案例待补充</span>
      </div> : null}
    </section>

    {attentionTasks.length > 0 || taskError ? <section className={styles.panel} data-water-surface="quiet" aria-labelledby="home-tasks-title">
      <div className="flex items-center justify-between gap-4"><h2 id="home-tasks-title" className="geo-display-title text-base font-semibold text-slate-900">需要关注</h2><button type="button" onClick={onOpenUpdates} className="min-h-10 text-sm font-medium text-[#0958D9] hover:underline">查看全部任务</button></div>
      {taskError ? <p className="mt-2 text-sm text-slate-600">任务列表暂未更新，可打开消息与任务查看。</p> : <ul className="mt-2 divide-y divide-slate-200">
        {attentionTasks.map(task => <li key={task.id} className="flex items-start justify-between gap-4 py-4">
          <div className="min-w-0"><p className="break-words text-sm font-medium text-slate-900">{task.title}</p><p className="mt-1 text-xs leading-5 text-slate-600">{task.stage || TASK_STATUS[task.status]}</p></div>
          <button type="button" onClick={onOpenUpdates} className="flex min-h-9 shrink-0 items-center gap-1.5 text-xs font-medium text-[#0958D9]">{["queued", "running", "retrying"].includes(task.status) ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : null}{TASK_STATUS[task.status]}<ArrowRight className="h-3.5 w-3.5" /></button>
        </li>)}
      </ul>}
    </section> : null}

    {hasArticle || hasDetection || recentTasks.length > 0 ? <section className={styles.panel} data-water-surface="quiet" aria-labelledby="home-results-title">
      <h2 id="home-results-title" className="geo-display-title text-base font-semibold text-slate-900">最近成果</h2>
      <div className="mt-3 divide-y divide-slate-200 border-y border-slate-200">
        {hasArticle ? <button type="button" onClick={() => onModuleChange("article")} className="flex min-h-16 w-full items-center gap-3 py-3 text-left hover:bg-slate-50"><ModuleBadge module="article" size="md" /><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-slate-900">{client.articleGeneration?.publishing?.title || client.articleGeneration?.coreQuestion || "最近文章"}</span><span className="mt-1 block text-xs text-slate-600">打开最近稿件</span></span><ArrowRight className="h-4 w-4 text-slate-500" /></button> : null}
        {hasDetection ? <button type="button" onClick={() => onModuleChange("penetration")} className="flex min-h-16 w-full items-center gap-3 py-3 text-left hover:bg-slate-50"><ModuleBadge module="penetration" size="md" /><span className="min-w-0 flex-1"><span className="block text-sm font-medium text-slate-900">最近 AI 搜索检测</span><span className="mt-1 block text-xs text-slate-600">{new Date(client.penetration!.generatedAt).toLocaleDateString("zh-CN")} · 查看检测结论与范围</span></span><ArrowRight className="h-4 w-4 text-slate-500" /></button> : null}
        {recentTasks.map(task => <button key={task.id} type="button" onClick={onOpenUpdates} className="flex min-h-14 w-full items-center gap-3 py-3 text-left hover:bg-slate-50"><Check className="h-5 w-5 shrink-0 text-[#0958D9]" /><span className="min-w-0 flex-1 truncate text-sm text-slate-700">{task.title}</span><span className="text-xs text-slate-600">已完成</span></button>)}
      </div>
    </section> : null}

    <section aria-label="常用操作" className={styles.actions} data-water-surface="quiet">
      {canUse("article") && canUse("penetration") && canUse("keyword") && access.canCreateReports ? <GeoWorkflowEntry client={client} teamId={teamId} compact /> : null}
      {canUse("article") && !["写文章", "审阅文章"].includes(primary.label) ? <button type="button" onClick={() => onModuleChange("article")} className="inline-flex min-h-10 items-center gap-2 font-medium text-[#0958D9] hover:underline"><ModuleBadge module="article" size="sm" />写文章</button> : null}
      {canView("article") && access.mode !== "client" ? <Link href={buildPublishingWorkspaceUrl(client.id, teamId)} className="inline-flex min-h-10 items-center gap-2 font-medium text-[#0958D9] hover:underline"><ModuleBadge module="publishing" size="sm" />发布内容</Link> : null}
      {canView("penetration") ? <button type="button" onClick={() => onModuleChange("penetration")} className="inline-flex min-h-10 items-center gap-2 font-medium text-[#0958D9] hover:underline"><ModuleBadge module="reports" size="sm" />查看效果</button> : null}
      {sitePermissions(access).canView ? <Link href={buildPremiumWorkspaceUrl("site", client.id, teamId)} className="inline-flex min-h-10 items-center gap-2 font-medium text-[#0958D9] hover:underline"><ModuleBadge module="site" size="sm" />我的官网</Link> : null}
      {canViewKnowledge ? <button type="button" onClick={onOpenKnowledge} className="inline-flex min-h-10 items-center gap-2 font-medium text-[#0958D9] hover:underline"><ModuleBadge module="knowledge" size="sm" />企业资料{hasKnowledge && materialCount > 0 ? ` · ${materialCount} 条` : ""}</button> : null}
    </section>
    </div>
  </div>
}
