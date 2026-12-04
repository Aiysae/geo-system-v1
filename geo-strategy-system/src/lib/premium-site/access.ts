import "server-only"
import { getCurrentUser } from "@/lib/auth"
import { getClientAccountLink } from "@/lib/client-accounts"
import { PublicSiteError } from "@/lib/premium-public/sites"
import { getTeamWorkspaceAccess } from "@/lib/team-workspace-access"
import { getWorkspaceClientSections, workspaceStoreBackend } from "@/lib/workspace-store"
import type { WorkspaceAccountAccess } from "@/types"
import { sitePermissions, type SitePermissionAction } from "./permissions"

export function validateSiteTeamId(teamId?: string): string | undefined {
  if (teamId !== undefined && (typeof teamId !== "string" || !teamId || teamId !== teamId.trim()
    || teamId.length > 160 || /[\u0000-\u001f\u007f]/.test(teamId))) {
    throw new PublicSiteError(400, "团队标识无效，请重新进入客户官网。")
  }
  return teamId
}

export async function getSiteAccess(clientId: string, teamId?: string, action: SitePermissionAction = "view") {
  validateSiteTeamId(teamId)
  const user = await getCurrentUser()
  if (!user) throw new PublicSiteError(401, "请先登录品牌主账号。")
  if (user.managedByUserId || await getClientAccountLink(user.id) || workspaceStoreBackend() !== "postgres") {
    throw new PublicSiteError(403, "请使用已开通的品牌主账号。")
  }
  let access: WorkspaceAccountAccess | undefined
  if (teamId !== undefined) {
    try {
      access = await getTeamWorkspaceAccess(user.id, teamId, clientId)
    } catch (error) {
      throw new PublicSiteError(403, error instanceof Error ? error.message : "当前账号没有该团队客户的官网权限。")
    }
    if (access.mode !== "team" || access.teamId !== teamId || !access.dataOwnerUserId) {
      throw new PublicSiteError(403, "当前客户不属于该团队。")
    }
  }
  // No teamId means exact personal ownership. Explicit team scopes never fall back.
  const scope = { ownerUserId: access ? access.dataOwnerUserId! : user.id, clientId }
  if (!await getWorkspaceClientSections(scope.ownerUserId, clientId, [])) {
    throw new PublicSiteError(403, "当前账号没有该品牌的官网管理权限。")
  }
  const permissions = sitePermissions(access)
  const allowed = action === "view" ? permissions.canView : action === "edit" ? permissions.canEdit : permissions.canGenerate
  if (!allowed) {
    throw new PublicSiteError(403, access?.teamReadOnly
      ? "团队所有者当前未达到 VIP4，团队暂时只能查看历史数据。"
      : action === "generate" ? "生成官网内容需要客户资料编辑和文章执行权限。" : "当前成员没有客户官网编辑权限。")
  }
  return { user, scope, access, permissions }
}
