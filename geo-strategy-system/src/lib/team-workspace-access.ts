import "server-only"
import {
  getTeamEntitlement,
  resolveOperationAccess,
} from "@/lib/team-access"
import { hasTeamPermission } from "@/lib/team-permissions"
import { getTeamMember } from "@/lib/team-store"
import type { WorkspaceAccountAccess } from "@/types"

export async function getTeamWorkspaceAccess(userId: string, teamId: string, clientId: string): Promise<WorkspaceAccountAccess> {
  const result = await resolveOperationAccess({
    userId,
    teamId,
    clientId,
    module: "client",
    action: "view",
  })
  if (!result.ok || result.access.mode !== "team" || !result.access.teamId) {
    throw new Error(result.ok ? "当前客户不属于团队空间" : result.message)
  }
  const [membership, entitlement] = await Promise.all([
    getTeamMember(result.access.teamId, userId),
    getTeamEntitlement(result.access.billingUserId),
  ])
  if (!membership || membership.status !== "active") {
    throw new Error("团队成员权限已失效")
  }
  const permissions = result.access.permissionKeys
  const canExecute = (module: "research" | "diagnosis" | "difficulty" | "keyword" | "article") => (
    hasTeamPermission(permissions, module, "execute")
  )
  const access: WorkspaceAccountAccess = {
    mode: "team",
    status: "active",
    clientId,
    teamId: result.access.teamId,
    teamName: result.access.teamName,
    teamRole: membership.role,
    teamReadOnly: !entitlement.eligible,
    dataOwnerUserId: result.access.dataOwnerUserId,
    billingUserId: result.access.billingUserId,
    permissionKeys: permissions,
    canCreateClients: false,
    canManageClientIdentity: entitlement.eligible && (
      hasTeamPermission(permissions, "client", "edit")
      || hasTeamPermission(permissions, "client", "manage")
    ),
    canRunPenetration: entitlement.eligible
      && hasTeamPermission(permissions, "penetration", "execute"),
    canRunOtherModules: entitlement.eligible && (
      canExecute("research")
      || canExecute("diagnosis")
      || canExecute("difficulty")
      || canExecute("keyword")
      || canExecute("article")
    ),
    canCreateReports: entitlement.eligible
      && hasTeamPermission(permissions, "report", "execute"),
    canViewFeedbackReports: hasTeamPermission(permissions, "feedback", "view"),
    canManageFeedbackReports: entitlement.eligible && (
      hasTeamPermission(permissions, "feedback", "edit")
      || hasTeamPermission(permissions, "feedback", "manage")
    ),
  }
  return access
}
