import { hasTeamPermission } from "@/lib/team-permissions"
import type { WorkspaceAccountAccess } from "@/types"

export function canUseWorkspaceAssistant(access: WorkspaceAccountAccess): boolean {
  const permissions = access.permissionKeys || []
  if (access.mode === "client") return access.status === "active" && !!access.clientId && permissions.length > 0
  return access.mode === "standard" || (access.mode === "team"
    && hasTeamPermission(permissions, "client", "view"))
}
