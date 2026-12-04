"use client"

import { useState, type ReactNode } from "react"
import { useRouter } from "next/navigation"
import WorkspaceSidebar from "@/components/sidebar/workspace-sidebar"
import { WorkspaceFrame } from "@/components/workspace-frame"
import { WorkspaceHeader } from "@/components/workspace-header"
import { GlobalTaskCenter } from "@/components/tasks/global-task-center"
import { UserNotificationCenter } from "@/components/notifications/user-notification-center"
import { AdminRechargeNotifier } from "@/components/admin/admin-recharge-notifier"
import { buildWorkspaceResultUrl } from "@/lib/workspace-navigation"
import {
  buildPremiumWorkspaceUrl,
  type BrandQuota,
  type PremiumWorkspaceModule,
  type WorkspaceBrand,
} from "@/lib/premium/workspace-navigation"
import type { WorkspaceAccountAccess } from "@/types"

// These pages authorize the selected workspace on the server before passing brand data.
const ownerAccess: WorkspaceAccountAccess = {
  mode: "standard",
  status: "active",
  canCreateClients: true,
  canManageClientIdentity: true,
  canRunPenetration: true,
  canRunOtherModules: true,
  canCreateReports: true,
  canViewFeedbackReports: true,
  canManageFeedbackReports: true,
}

export function PremiumWorkspaceFrame({
  brands,
  userId,
  isAdmin = false,
  clientId,
  activeModule,
  title,
  subtitle,
  access = ownerAccess,
  brandQuota = null,
  children,
}: {
  brands: WorkspaceBrand[]
  userId: string
  isAdmin?: boolean
  clientId?: string
  activeModule: PremiumWorkspaceModule
  title: string
  subtitle: string
  access?: WorkspaceAccountAccess
  brandQuota?: BrandQuota | null
  children: ReactNode
}) {
  const router = useRouter()
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const brand = brands.find(item => item.id === clientId) || null

  return <WorkspaceFrame
    sidebarOpen={sidebarOpen}
    onCloseSidebar={() => setSidebarOpen(false)}
    sidebar={<WorkspaceSidebar
      active={null}
      premiumModule={activeModule}
      onChange={module => router.push(buildWorkspaceResultUrl({ clientId: brand?.id, teamId: access.teamId, module }))}
      client={brand}
      brands={brands}
      onBrandChange={id => {
        setSidebarOpen(false)
        router.push(buildPremiumWorkspaceUrl(activeModule, id, access.teamId))
      }}
      access={access}
      open={sidebarOpen}
      onClose={() => setSidebarOpen(false)}
    />}
    header={<WorkspaceHeader
      title={title}
      module={activeModule}
      subtitle={subtitle}
      helpHref="/help#premium-start"
      onOpenSidebar={() => setSidebarOpen(true)}
      access={access}
      brandClientId={brand?.id}
      brandQuota={brandQuota}
      taskNotifier={<GlobalTaskCenter userId={userId} />}
      userNotifier={<UserNotificationCenter variant="workspace" />}
      adminNotifier={isAdmin ? <AdminRechargeNotifier variant="workspace" /> : null}
    />}
  >
    <div className="geo-page-wrap space-y-5 py-5 md:py-6">
      <h1 className="sr-only">{title}</h1>
      {children}
    </div>
  </WorkspaceFrame>
}
