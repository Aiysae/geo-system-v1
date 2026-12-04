import { hasTeamPermission } from "@/lib/team-permissions"
import type { WorkspaceAccountAccess } from "@/types"

type SiteWorkspaceAccess = Pick<WorkspaceAccountAccess, "mode" | "status" | "teamReadOnly" | "permissionKeys">
export type SitePermissionAction = "view" | "edit" | "generate"
export type SitePermissions = { canView: boolean; canEdit: boolean; canGenerate: boolean }
export type SiteWorkbenchOptions = { includeManagement?: boolean; includeOutputs?: boolean }

export function sitePermissions(access?: SiteWorkspaceAccess): SitePermissions {
  if (!access || (access.mode === "standard" && access.status === "active")) {
    return { canView: true, canEdit: true, canGenerate: true }
  }
  if (access.mode !== "team" || access.status !== "active") {
    return { canView: false, canEdit: false, canGenerate: false }
  }
  const keys = access.permissionKeys || []
  const canView = hasTeamPermission(keys, "client", "view")
  const canEdit = canView && !access.teamReadOnly && hasTeamPermission(keys, "client", "edit")
  return { canView, canEdit, canGenerate: canEdit && hasTeamPermission(keys, "article", "execute") }
}

export function siteWorkbenchOptions(access?: SiteWorkspaceAccess): SiteWorkbenchOptions {
  const permissions = sitePermissions(access)
  return {
    includeManagement: permissions.canEdit,
    includeOutputs: permissions.canView && (!access || access.mode === "standard"
      || hasTeamPermission(access.permissionKeys || [], "article", "view")),
  }
}
