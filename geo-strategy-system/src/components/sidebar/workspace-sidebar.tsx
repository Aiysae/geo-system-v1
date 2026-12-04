"use client"

import { useEffect, useState } from "react"
import Image from "next/image"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { ChevronDown, ChevronRight, Ellipsis, LockKeyhole, X } from "lucide-react"
import { MODULE_ICONS, ModuleBadge, ModuleIcon, type ModuleIconComponent, type ModuleKey } from "@/components/ui/module-icon"
import { PUBLISHING_TABS, type PublishingTabKey } from "@/components/publishing/publishing-tabs"
import { ClientSwitcher } from "@/components/sidebar/client-switcher"
import { getClientSubjectType } from "@/lib/analysis-subject"
import { hasTeamPermission, type TeamPermissionAction, type TeamPermissionKey } from "@/lib/team-permissions"
import { sitePermissions } from "@/lib/premium-site/permissions"
import { cn } from "@/lib/utils"
import { buildPremiumWorkspaceUrl, buildPublishingWorkspaceUrl, type PremiumWorkspaceModule, type WorkspaceBrand } from "@/lib/premium/workspace-navigation"
import type { WorkspaceAccountAccess } from "@/types"
import { buildWorkspaceResultUrl, parseWorkspaceNavigation, WORKSPACE_NAVIGATION_EVENT } from "@/lib/workspace-navigation"

export type DashboardModuleKey =
  | "penetration"
  | "research"
  | "diagnosis"
  | "difficulty"
  | "keyword"
  | "plan"
  | "article"
  | "imageText"
  | "video"
  | "feedback"

export const DASHBOARD_MODULES: ReadonlyArray<{
  key: DashboardModuleKey
  label: string
  desc: string
  icon: ModuleIconComponent
  accent: string
}> = [
  { key: "penetration", label: "AI 搜索检测", desc: "多模型联网检测", icon: MODULE_ICONS.penetration, accent: "from-[#1677FF] to-[#00AEEA]" },
  { key: "research", label: "行业与竞品调研", desc: "品牌与竞品调研", icon: MODULE_ICONS.research, accent: "from-[#13C2C2] to-[#1677FF]" },
  { key: "diagnosis", label: "网站诊断", desc: "网站 GEO 诊断", icon: MODULE_ICONS.diagnosis, accent: "from-[#2F54EB] to-[#597EF7]" },
  { key: "difficulty", label: "疑问句报价", desc: "逐题价格与评分依据", icon: MODULE_ICONS.difficulty, accent: "from-[#0958D9] to-[#1677FF]" },
  { key: "keyword", label: "选题与策略", desc: "问题与发文策略", icon: MODULE_ICONS.keyword, accent: "from-[#4096FF] to-[#00C8FF]" },
  { key: "plan", label: "发布计划", desc: "发布数量与执行任务", icon: MODULE_ICONS.plan, accent: "from-[#1677FF] to-[#13C2C2]" },
  { key: "article", label: "文章创作", desc: "多模板内容创作", icon: MODULE_ICONS.article, accent: "from-[#6C5CE7] to-[#2F54EB]" },
  { key: "imageText", label: "图文创作", desc: "分页图片与发布文案", icon: MODULE_ICONS.imageText, accent: "from-[#1677FF] to-[#13C2C2]" },
  { key: "video", label: "视频创作", desc: "数字人口播与图文视频", icon: MODULE_ICONS.video, accent: "from-[#6C5CE7] to-[#2F54EB]" },
  { key: "feedback", label: "执行记录与报告", desc: "日历、周报与月报", icon: MODULE_ICONS.feedback, accent: "from-[#00AEEA] to-[#13C2C2]" },
] as const

/**
 * The publishing plan has no permission of its own: like its API, it opens to
 * anyone who may use keyword strategy or execution feedback. Video production
 * shares the article (content production) permission.
 */
export function hasDashboardModulePermission(
  permissions: readonly TeamPermissionKey[],
  module: DashboardModuleKey,
  action: TeamPermissionAction,
): boolean {
  if (module === "plan") {
    return hasTeamPermission(permissions, "keyword", action)
      || hasTeamPermission(permissions, "feedback", action)
  }
  if (module === "video" || module === "imageText") return hasTeamPermission(permissions, "article", action)
  return hasTeamPermission(permissions, module, action)
}

export function isDashboardModuleKey(value: string | null): value is DashboardModuleKey {
  return DASHBOARD_MODULES.some(module => module.key === value)
}

type NavItem = { label: string; href: string; icon: ModuleKey; selected?: boolean; readOnly?: boolean; publishingParent?: boolean }
type NavGroup = { label: string; icon: ModuleKey; items: NavItem[]; selected: boolean }

export default function WorkspaceSidebar({
  active, onChange, client, access, open = false, onClose,
  publishing, premiumModule, brands, onBrandChange, homeActive = false,
}: {
  active: DashboardModuleKey | null
  onChange: (module: DashboardModuleKey) => void | boolean
  client: WorkspaceBrand | null
  access: WorkspaceAccountAccess
  open?: boolean
  onClose?: () => void
  monthlyCredits?: number
  monthlyAllowance?: number
  publishing?: { tab: PublishingTabKey; onTabChange: (tab: PublishingTabKey) => void }
  premiumModule?: PremiumWorkspaceModule
  brands?: readonly WorkspaceBrand[]
  onBrandChange?: (clientId: string) => void
  homeActive?: boolean
}) {
  const currentQuery = useSearchParams().toString()
  const [location, setLocation] = useState({ hash: "", view: "", tab: "", tool: "" })
  const [expanded, setExpanded] = useState<string | null>(null)
  const [publishingExpanded, setPublishingExpanded] = useState<boolean | null>(null)
  useEffect(() => {
    const syncLocation = (event?: Event) => {
      const destination = (event as CustomEvent<{ url?: string }> | undefined)?.detail?.url
      const url = new URL(destination || window.location.href, window.location.origin)
      setLocation({ hash: url.hash, view: url.searchParams.get("view") || "", tab: url.searchParams.get("tab") || "", tool: url.searchParams.get("tool") || "" })
    }
    syncLocation()
    window.addEventListener("hashchange", syncLocation)
    window.addEventListener("popstate", syncLocation)
    window.addEventListener(WORKSPACE_NAVIGATION_EVENT, syncLocation)
    return () => {
      window.removeEventListener("hashchange", syncLocation)
      window.removeEventListener("popstate", syncLocation)
      window.removeEventListener(WORKSPACE_NAVIGATION_EVENT, syncLocation)
    }
  }, [active, premiumModule, homeActive, currentQuery])
  useEffect(() => {
    if (!open || !onClose) return
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose() }
    window.addEventListener("keydown", closeOnEscape)
    return () => window.removeEventListener("keydown", closeOnEscape)
  }, [open, onClose])
  useEffect(() => {
    if (homeActive || active !== "feedback" || !["#client-overview", "#client-reports"].includes(location.hash)) return
    const scroll = () => {
      const target = document.getElementById(location.hash.slice(1))
      if (!target) return false
      target.scrollIntoView({ block: "start" })
      return true
    }
    if (scroll()) return
    const observer = new MutationObserver(() => { if (scroll()) observer.disconnect() })
    const main = document.querySelector("main")
    if (main) observer.observe(main, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [active, client?.id, homeActive, location.hash])

  const teamId = access.mode === "team" ? access.teamId : undefined
  const owner = access.mode === "standard"
  const canView = (module: DashboardModuleKey) => access.mode === "client" && module === "difficulty" ? hasTeamPermission(access.permissionKeys || [], "client", "view") : owner || (
    access.mode === "team" || ["penetration", "feedback", "plan"].includes(module)
      ? hasDashboardModulePermission(access.permissionKeys || [], module, "view")
      : true
  )
  const canOperate = (module: DashboardModuleKey) => access.mode === "client"
    ? module === "penetration" && access.canRunPenetration
    : owner || (!access.teamReadOnly && ["execute", "edit", "manage"].some(action =>
      hasDashboardModulePermission(access.permissionKeys || [], module, action as TeamPermissionAction)))
  const workspaceUrl = (module?: DashboardModuleKey, view?: string) => buildWorkspaceResultUrl({ clientId: client?.id, teamId, module, view })
  const premiumUrl = (module: PremiumWorkspaceModule) => buildPremiumWorkspaceUrl(module, client?.id, teamId)
  const siteAccess = sitePermissions(access)
  const siteUrl = (tab?: string) => {
    const href = premiumUrl("site")
    return tab ? `${href}${href.includes("?") ? "&" : "?"}${new URLSearchParams({ tab })}` : href
  }
  const dashboardItem = (module: DashboardModuleKey, label: string, hash = ""): NavItem[] => canView(module) ? [{
    label, icon: module, href: workspaceUrl(module) + hash, readOnly: !canOperate(module),
    selected: !homeActive && !publishing && !premiumModule && active === module
      && (module !== "feedback" || (hash ? location.hash === hash : location.hash !== "#client-reports")),
  }] : []
  const contentItems: NavItem[] = [
    ...dashboardItem("article", "文章"), ...dashboardItem("imageText", "图文"), ...dashboardItem("video", "视频"),
    ...dashboardItem("keyword", "选题与策略"),
    ...(owner ? [{ label: "词库", icon: "keyword" as const, href: premiumUrl("insights") + "?view=topics", selected: premiumModule === "insights" && location.view === "topics" }] : []),
    ...dashboardItem("research", "行业与竞品调研"),
  ]
  const publishingItems: NavItem[] = [
    ...(owner || (access.mode === "team" && canView("article")) ? [{ label: "自有账号发布", icon: "publishing" as const, href: buildPublishingWorkspaceUrl(client?.id, teamId), selected: Boolean(publishing), publishingParent: true }] : []),
    ...(owner || (access.mode === "team" && canView("article")) ? [{ label: "新闻与商业媒体", icon: "media" as const, href: premiumUrl("media"), selected: premiumModule === "media" }] : []),
    ...dashboardItem("plan", "发布计划"),
  ]
  const reportItems: NavItem[] = [
    ...dashboardItem("penetration", "AI 搜索检测"),
    ...dashboardItem("difficulty", "疑问句报价"),
    ...dashboardItem("feedback", "执行记录"),
    ...dashboardItem("feedback", "周报与月报", "#client-reports"),
    ...(owner ? [{ label: "数据总览", icon: "insights" as const, href: premiumUrl("insights"), selected: premiumModule === "insights" && location.view !== "topics" }] : []),
    ...(owner || hasTeamPermission(access.permissionKeys || [], "report", "view") || canView("penetration") ? [{ label: "历史成果", icon: "reports" as const, href: workspaceUrl(undefined, "report-history"), selected: location.view === "report-history" }] : []),
  ]
  const siteItems: NavItem[] = [
    ...(siteAccess.canView ? [
      { label: "生成与编辑", icon: "site" as const, href: siteUrl(), selected: premiumModule === "site" && (!location.tab || location.tab === "editor"), readOnly: !siteAccess.canEdit },
      { label: "网站内容", icon: "article" as const, href: siteUrl("articles"), selected: premiumModule === "site" && location.tab === "articles", readOnly: !siteAccess.canEdit },
    ] : []),
    ...(siteAccess.canEdit ? [{ label: "客户线索", icon: "insights" as const, href: siteUrl("leads"), selected: premiumModule === "site" && location.tab === "leads" }] : []),
    ...dashboardItem("diagnosis", "网站诊断"),
    ...(siteAccess.canEdit ? [{ label: "域名与客服设置", icon: "settings" as const, href: siteUrl("settings"), selected: premiumModule === "site" && location.tab === "settings" }] : []),
  ]
  const groups = ([
    { label: access.mode === "client" ? "内容成果" : "内容创作", icon: "article", items: contentItems, selected: contentItems.some(item => item.selected) },
    { label: access.mode === "client" ? "发布计划" : "发布投放", icon: "publishing", items: publishingItems, selected: publishingItems.some(item => item.selected) },
    { label: "效果报告", icon: "reports", items: reportItems, selected: reportItems.some(item => item.selected) },
    { label: access.mode === "client" ? "网站诊断" : "我的官网", icon: "site", items: siteItems, selected: siteItems.some(item => item.selected) },
  ] satisfies NavGroup[]).filter(group => group.items.length > 0)
  const canViewKnowledge = owner || (access.mode === "team" && hasTeamPermission(access.permissionKeys || [], "client", "view"))
  const knowledgeHref = owner ? premiumUrl("brand") : workspaceUrl(undefined, "knowledge-base")
  const SubjectIcon = client && getClientSubjectType(client) === "person" ? MODULE_ICONS.accounts : MODULE_ICONS.brand
  const linkClass = (selected?: boolean) => cn("flex min-h-11 min-w-0 items-center gap-3 rounded-lg px-3 text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300", selected ? "bg-[#1677FF] text-white" : "text-blue-100 hover:bg-white/10 hover:text-white")
  const followWorkspace = (href: string, event: { preventDefault: () => void }) => {
    onClose?.()
    if (!href.startsWith("/workspace?") || (active === null && !homeActive)) {
      const url = new URL(href, window.location.origin)
      setLocation({ hash: url.hash, view: url.searchParams.get("view") || "", tab: url.searchParams.get("tab") || "", tool: url.searchParams.get("tool") || "" })
      return
    }
    event.preventDefault()
    const target = parseWorkspaceNavigation(href)
    if (target.module && onChange(target.module) === false) return
    window.dispatchEvent(new CustomEvent(WORKSPACE_NAVIGATION_EVENT, { detail: { url: href } }))
    const url = new URL(window.location.href)
    setLocation({ hash: url.hash, view: url.searchParams.get("view") || "", tab: url.searchParams.get("tab") || "", tool: url.searchParams.get("tool") || "" })
    if (!href.includes("#")) document.querySelector("main")?.scrollTo({ top: 0 })
  }
  const renderItem = (item: NavItem) => {
    const showPublishing = publishingExpanded ?? Boolean(publishing)
    return <div key={item.label}>
      <div className="flex items-center">
        <Link href={item.href} onNavigate={event => followWorkspace(item.href, event)} aria-current={item.selected && (!item.publishingParent || publishing?.tab === "tasks") ? "page" : undefined}
          className={cn("flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-md px-3 py-2 text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300", item.publishingParent && "rounded-r-none", item.selected ? "bg-white/15 text-white" : "text-blue-100 hover:bg-white/10")}>
          <ModuleIcon module={item.icon} className="h-5 w-5 shrink-0" /><span className="min-w-0 flex-1">{item.label}</span>{item.readOnly ? <LockKeyhole className="h-3 w-3 shrink-0 text-blue-200" aria-label="只读" /> : null}
        </Link>
        {item.publishingParent ? <button type="button" aria-label={`${showPublishing ? "收起" : "展开"}自有账号发布`} aria-expanded={showPublishing}
          onClick={() => setPublishingExpanded(!showPublishing)}
          className={cn("flex min-h-10 w-8 shrink-0 items-center justify-center rounded-r-md text-blue-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300", item.selected ? "bg-white/15" : "hover:bg-white/10")}>
          <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", showPublishing && "rotate-180")} />
        </button> : null}
      </div>
      {item.publishingParent && showPublishing ? <div role="group" aria-label="自有账号发布功能" className="my-1 ml-5 space-y-0.5 border-l border-white/15 pl-2">
        {PUBLISHING_TABS.filter(tab => tab.key !== "tasks").map(tab => {
          const className = cn("flex min-h-10 w-full items-center gap-2 rounded-md px-2 py-2 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300", publishing?.tab === tab.key ? "bg-white/15 text-white" : "text-blue-100 hover:bg-white/10")
          const content = <><ModuleIcon module={tab.module} className="h-4 w-4 shrink-0" /><span>{tab.label}</span></>
          return publishing ? <button key={tab.key} type="button" onClick={() => { publishing.onTabChange(tab.key); onClose?.() }} className={className} aria-current={publishing.tab === tab.key ? "page" : undefined}>{content}</button>
            : <Link key={tab.key} href={`${item.href}${item.href.includes("?") ? "&" : "?"}tab=${tab.key}`} onClick={onClose} className={className}>{content}</Link>
        })}
      </div> : null}
    </div>
  }

  return <aside className={cn("geo-diamond-sidebar no-print fixed inset-y-0 left-0 z-50 flex h-dvh w-[248px] shrink-0 transform flex-col overflow-hidden text-white transition-transform duration-200 ease-out md:static md:translate-x-0", open ? "translate-x-0" : "-translate-x-full")}>
    <div className="flex h-14 shrink-0 items-center justify-between border-b border-white/10 px-4">
      <Link href="/" className="flex items-center gap-3 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300" title="返回势途 GEO 主页">
        <Image src="/brand/shitu-lockup.jpg" alt="势途" width={840} height={960} sizes="32px" priority unoptimized className="h-8 w-auto rounded bg-white" />
        <span className="text-sm font-semibold">势途 GEO</span>
      </Link>
      {onClose ? <button type="button" onClick={onClose} className="rounded-md p-2 text-blue-100 hover:bg-white/10 md:hidden" aria-label="关闭功能导航"><X className="h-5 w-5" /></button> : null}
    </div>
    <div className="shrink-0 px-3 py-4">
      {access.mode !== "client" ? <ClientSwitcher client={client} access={access} brands={brands} onBrandChange={onBrandChange} onCloseSidebar={onClose} /> : <Link href="/account?tab=clients" onClick={onClose} className="flex min-h-12 items-center gap-2 rounded-lg border border-white/20 px-3 text-sm font-medium hover:bg-white/10">
        <SubjectIcon className="h-4 w-4 shrink-0 text-blue-200" /><span className="min-w-0 flex-1 truncate">{client?.name || access.clientName || "创建或选择企业"}</span><ChevronRight className="h-4 w-4 shrink-0" />
      </Link>}
      {access.mode === "team" ? <p className="mt-2 px-1 text-xs text-blue-200">{access.teamName || "团队空间"}{access.teamReadOnly ? " · 只读" : ""}</p> : null}
    </div>
    <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto px-3 pb-4" aria-label="工作台主导航">
      <Link href={workspaceUrl(undefined, "overview")} onNavigate={event => followWorkspace(workspaceUrl(undefined, "overview"), event)} aria-current={homeActive ? "page" : undefined} className={linkClass(homeActive)}><ModuleBadge module="overview" size="sm" tone="dark" />工作台</Link>
      {groups.map(group => {
        const isExpanded = expanded === group.label || (expanded === null && group.selected)
        return <div key={group.label}>
          <div className="flex items-center">
            <Link href={group.items[0].href} onNavigate={event => { setExpanded(group.label); followWorkspace(group.items[0].href, event) }} aria-current={group.selected ? "page" : undefined} className={cn(linkClass(group.selected), "flex-1 rounded-r-none")}><ModuleBadge module={group.icon} size="sm" tone="dark" /><span className="flex-1">{group.label}</span></Link>
            <button type="button" aria-label={`${isExpanded ? "收起" : "展开"}${group.label}`} aria-expanded={isExpanded} onClick={() => setExpanded(isExpanded ? "" : group.label)} className={cn("flex min-h-11 w-9 shrink-0 items-center justify-center rounded-r-lg transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300", group.selected ? "bg-[#1677FF]" : "text-blue-100 hover:bg-white/10")}><ChevronDown className={cn("h-4 w-4 transition-transform", isExpanded && "rotate-180")} /></button>
          </div>
          {isExpanded ? <div className="my-1 ml-5 space-y-0.5 border-l border-white/20 pl-2">
            {group.items.map(renderItem)}
          </div> : null}
        </div>
      })}
      {canViewKnowledge ? <Link href={knowledgeHref} onNavigate={event => followWorkspace(knowledgeHref, event)} aria-current={premiumModule === "brand" || location.view === "knowledge-base" ? "page" : undefined} className={linkClass(premiumModule === "brand" || location.view === "knowledge-base")}><ModuleBadge module="knowledge" size="sm" tone="dark" />企业资料</Link> : null}
    </nav>
    <nav aria-label="辅助工具" className="max-h-[42vh] shrink-0 space-y-1 overflow-y-auto border-t border-white/15 px-3 py-3">
      {owner ? <details className="group" open={premiumModule === "cards" || undefined}>
        <summary className="flex min-h-10 cursor-pointer list-none items-center gap-3 rounded-lg px-3 text-sm text-blue-100 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 [&::-webkit-details-marker]:hidden"><Ellipsis className="h-5 w-5" />更多工具<ChevronDown className="ml-auto h-4 w-4 group-open:rotate-180" /></summary>
        <div className="ml-5 space-y-0.5 pl-2">{([
          { label: "员工名片", icon: "cards", tool: "cards" }, { label: "会议纪要", icon: "meeting", tool: "meeting" }, { label: "PPT", icon: "ppt", tool: "ppt" },
        ] as const).map(item => renderItem({ ...item, href: premiumUrl("cards") + `?tool=${item.tool}`, selected: premiumModule === "cards" && (location.tool || "cards") === item.tool }))}</div>
      </details> : null}
      <details className="group" open={premiumModule === "quota" || undefined}>
        <summary className="flex min-h-10 cursor-pointer list-none items-center gap-3 rounded-lg px-3 text-sm text-blue-100 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 [&::-webkit-details-marker]:hidden"><ModuleBadge module="settings" size="sm" tone="dark" />设置<ChevronDown className="ml-auto h-4 w-4 group-open:rotate-180" /></summary>
        <div className="ml-5 space-y-0.5 pl-2">{[
          ...(owner ? [{ label: "品牌套餐与额度", icon: "quota" as const, href: premiumUrl("quota"), selected: premiumModule === "quota" }] : []),
          { label: "个人积分与账单", icon: "quota" as const, href: "/account?tab=commerce" },
          { label: "账号设置", icon: "settings" as const, href: "/account?tab=settings" },
          ...(access.mode !== "client" ? [{ label: "团队权限", icon: "team" as const, href: "/account?tab=teams" }, { label: "Agent 接入", icon: "agent" as const, href: "/agent" }] : []),
        ].map(renderItem)}</div>
      </details>
      <Link href={active ? `/help#module-${active}` : "/help"} onClick={onClose} className="flex min-h-10 items-center gap-3 rounded-lg px-3 text-sm text-blue-100 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"><ModuleBadge module="help" size="sm" tone="dark" />帮助</Link>
    </nav>
  </aside>
}
