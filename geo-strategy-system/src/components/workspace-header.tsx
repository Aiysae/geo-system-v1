"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import {
  CheckCircle2,
  Bell,
  X,
  Cloud,
  CloudOff,
  LoaderCircle,
  Menu,
  RefreshCw,
} from "lucide-react"
import { ModuleBadge, ModuleIcon, type ModuleKey } from "@/components/ui/module-icon"
import { useCredits } from "@/components/credits/credits-provider"
import { AccountMenu } from "@/components/auth/account-menu"
import type { WorkspaceSyncState } from "@/hooks/use-workspace-sync"
import type { WorkspaceAccountAccess } from "@/types"
import { buildPremiumWorkspaceUrl, type BrandQuota } from "@/lib/premium/workspace-navigation"

// The dark top bar shared by the GEO workspace and the publishing console.
// Report and sync controls appear only when their handlers are passed.
export function WorkspaceHeader({
  title,
  module,
  onOpenSidebar,
  syncState,
  onRetrySync,
  access,
  adminNotifier,
  taskNotifier,
  userNotifier,
  brandClientId,
  brandQuota,
  updatesOpen,
  onUpdatesOpenChange,
}: {
  title: string
  module?: ModuleKey
  subtitle: string
  helpHref: string
  onOpenSidebar: () => void
  onExportReport?: () => void
  onOpenReportHistory?: () => void
  syncState?: WorkspaceSyncState
  onRetrySync?: () => void
  access: WorkspaceAccountAccess
  adminNotifier?: React.ReactNode
  taskNotifier?: React.ReactNode
  userNotifier?: React.ReactNode
  brandClientId?: string
  /** Server-authorized quota, when the page has already loaded this brand. */
  brandQuota?: BrandQuota | null
  updatesOpen?: boolean
  onUpdatesOpenChange?: (open: boolean) => void
}) {
  const [localUpdatesOpen, setLocalUpdatesOpen] = useState(false)
  const notificationsOpen = updatesOpen ?? localUpdatesOpen
  const setNotificationsOpen = onUpdatesOpenChange ?? setLocalUpdatesOpen
  const [loadedBrandQuota, setLoadedBrandQuota] = useState<{ clientId: string; quota: BrandQuota | null; sourceQuota: BrandQuota | null | undefined } | null>(null)
  const brandContext = access.mode === "standard" ? brandClientId : undefined
  const currentQuota = loadedBrandQuota && loadedBrandQuota.clientId === brandContext && loadedBrandQuota.sourceQuota === brandQuota
    ? loadedBrandQuota.quota : brandQuota

  useEffect(() => {
    if (!brandContext) return
    const controller = new AbortController()
    const refresh = async () => {
      try {
        const response = await fetch(`/api/account/premium/${encodeURIComponent(brandContext)}`, {
          cache: "no-store", signal: controller.signal,
        })
        if (!response.ok) return
        const { subscription } = await response.json()
        if (!controller.signal.aborted) setLoadedBrandQuota({
          clientId: brandContext,
          sourceQuota: brandQuota,
          quota: subscription && (subscription.status === "active" || subscription.status === "expired")
            ? { available: subscription.balances.credits.available, status: subscription.status }
            : null,
        })
      } catch { /* Keep the last confirmed quota when its read fails. */ }
    }
    if (brandQuota === undefined) void refresh()
    const onRefresh = () => void refresh()
    const timer = window.setInterval(onRefresh, 30_000)
    window.addEventListener("focus", onRefresh)
    window.addEventListener("credits:refresh", onRefresh)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      window.removeEventListener("focus", onRefresh)
      window.removeEventListener("credits:refresh", onRefresh)
    }
  }, [brandContext, brandQuota])

  useEffect(() => {
    if (!notificationsOpen) return
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setNotificationsOpen(false)
    }
    window.addEventListener("keydown", onEscape)
    return () => window.removeEventListener("keydown", onEscape)
  }, [notificationsOpen, setNotificationsOpen])

  return <header className="geo-diamond-topbar sticky-header sticky top-0 z-30 border-b border-white/10 text-white">
    <div className="mx-auto flex h-14 max-w-[1500px] items-center gap-2 px-3 md:px-6">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <button type="button" onClick={onOpenSidebar} className="no-print -ml-1 shrink-0 rounded-lg p-2 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 md:hidden" aria-label="打开功能导航"><Menu className="h-5 w-5" /></button>
        {module ? <span className="hidden sm:inline-flex"><ModuleBadge module={module} size="sm" tone="dark" /></span> : null}
        <span className="geo-brand-title truncate text-sm font-semibold">{title}</span>
      </div>
      <div className="no-print flex shrink-0 items-center gap-2">
        {syncState && onRetrySync && syncState.phase === "saving" ? <WorkspaceSyncIndicator state={syncState} onRetry={onRetrySync} /> : null}
        {brandContext && (currentQuota !== null || brandQuota !== undefined) ? <Link
          href={buildPremiumWorkspaceUrl("quota", brandContext)}
          title={currentQuota?.status === "active" ? "当前品牌可用积分，点击查看额度与使用记录" : currentQuota?.status === "expired" ? "品牌服务已到期，点击查看权益" : currentQuota === null ? "当前品牌尚未开通签约额度" : "查看当前品牌额度"}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-white/10 px-2.5 text-xs font-medium text-white transition hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
        ><ModuleIcon module="quota" className="hidden h-4 w-4 shrink-0 text-cyan-200 sm:block" /><span className="whitespace-nowrap"><span className="hidden sm:inline">品牌</span>{currentQuota?.status === "expired" ? "服务到期" : currentQuota ? "积分" : currentQuota === null ? "未开通" : "额度"}</span>{currentQuota?.status === "active" ? <span className="font-semibold tabular-nums">{currentQuota.available.toLocaleString("zh-CN")}</span> : null}</Link> : <Link href="/billing" aria-label="查看积分与账单" className="rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"><CreditsPill /></Link>}
        {taskNotifier || userNotifier || adminNotifier ? <div className="relative">
          <button type="button" onClick={() => setNotificationsOpen(!notificationsOpen)} aria-label="消息与任务" aria-expanded={notificationsOpen} aria-controls="workspace-updates-panel" className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/10 hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"><Bell className="h-4 w-4" /></button>
          {notificationsOpen ? <button type="button" className="fixed inset-0 z-40 cursor-default" aria-label="关闭消息与任务" onClick={() => setNotificationsOpen(false)} /> : null}
          <div id="workspace-updates-panel" hidden={!notificationsOpen} className="geo-diamond-topbar absolute right-0 top-11 z-50 w-64 rounded-xl p-4 shadow-[0_16px_40px_-16px_rgba(0,20,60,.5)]">
            <div className="mb-3 flex items-center justify-between"><h2 className="text-sm font-semibold">消息与任务</h2><button type="button" onClick={() => setNotificationsOpen(false)} aria-label="关闭消息与任务" className="rounded p-1 text-blue-100 hover:bg-white/10"><X className="h-4 w-4" /></button></div>
            {taskNotifier ? <div className="flex min-h-12 items-center justify-between gap-3 border-t border-white/15 py-2"><span className="text-sm text-blue-100">任务进度与成果</span>{taskNotifier}</div> : null}
            {userNotifier ? <div className="flex min-h-12 items-center justify-between gap-3 border-t border-white/15 py-2"><span className="text-sm text-blue-100">账户与服务消息</span>{userNotifier}</div> : null}
            {adminNotifier ? <div className="flex min-h-12 items-center justify-between gap-3 border-t border-white/15 py-2"><span className="text-sm text-blue-100">运营待处理</span>{adminNotifier}</div> : null}
          </div>
        </div> : null}
        <AccountMenu showHelp={false} />
      </div>
    </div>
    {syncState?.phase === "error" && onRetrySync ? <div role="status" className="flex flex-wrap items-center justify-between gap-2 border-t border-amber-200 bg-amber-50 px-4 py-2 text-xs leading-5 text-amber-950 md:px-6">
      <span>云端同步未完成：{syncState.message}</span>
      <button type="button" onClick={onRetrySync} className="inline-flex min-h-9 items-center gap-1.5 rounded-md px-2 font-semibold hover:bg-amber-100"><RefreshCw className="h-3.5 w-3.5" />重试同步</button>
    </div> : null}
  </header>
}

function WorkspaceSyncIndicator({
  state,
  onRetry,
}: {
  state: WorkspaceSyncState
  onRetry: () => void
}) {
  const isBusy = state.phase === "loading" || state.phase === "saving"
  const isError = state.phase === "error" || state.phase === "conflict"
  const Icon = isBusy
    ? LoaderCircle
    : isError
      ? CloudOff
      : state.phase === "saved"
        ? CheckCircle2
        : Cloud
  const label = state.phase === "loading"
    ? "云端读取中"
    : state.phase === "saving"
      ? "云端保存中"
      : state.phase === "error"
        ? "同步失败"
        : state.phase === "conflict"
          ? "需要处理冲突"
          : "云端已同步"

  if (state.phase === "error") {
    return (
      <button
        type="button"
        onClick={onRetry}
        title={`${state.message}，点击重试`}
        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-rose-400/15 px-2 text-[11px] font-medium text-rose-100 ring-1 ring-rose-300/30 transition-colors hover:bg-rose-400/25"
      >
        <RefreshCw className="h-3.5 w-3.5" />
        <span className="hidden lg:inline">{label}</span>
      </button>
    )
  }

  return (
    <div
      title={state.message}
      className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[11px] font-medium ring-1 ${
        isError
          ? "bg-amber-300/15 text-amber-100 ring-amber-200/30"
          : "bg-cyan-300/12 text-cyan-50 ring-cyan-200/25"
      }`}
    >
      <Icon className={`h-3.5 w-3.5 ${isBusy ? "animate-spin" : ""}`} />
      <span className="hidden lg:inline">{label}</span>
    </div>
  )
}

export function CreditsPill() {
  const {
    balance,
    unlimited,
    monthlyBalance,
    monthlyAllowance,
    permanentBalance,
  } = useCredits()
  return (
    <div
      className="inline-flex items-center gap-1.5 rounded-lg bg-[#FFB020]/16 px-2.5 py-1.5 text-[11px] font-medium text-white ring-1 ring-[#FFB020]/35"
      title={monthlyAllowance > 0
        ? `本月专属额度 ${monthlyBalance}/${monthlyAllowance}，充值积分 ${permanentBalance ?? 0}`
        : "体验算力积分余额"}
    >
      <ModuleIcon module="quota" className="h-3.5 w-3.5 text-amber-300" />
      <span className="hidden text-blue-100 sm:inline">{monthlyAllowance > 0 ? "专属积分" : "个人积分"}</span>
      <span className="font-mono font-bold text-white tabular-nums">
        {unlimited ? "无限" : monthlyAllowance > 0 ? monthlyBalance : permanentBalance ?? balance ?? "…"}
      </span>
    </div>
  )
}
