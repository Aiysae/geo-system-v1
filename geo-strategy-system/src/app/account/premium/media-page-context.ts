import "server-only"
import { notFound, redirect } from "next/navigation"
import { isAdminUser } from "@/lib/admin"
import { mediaTeamScope } from "@/lib/premium-media/http"
import { MediaError } from "@/lib/premium-media/store"
import { getPremiumSubscription } from "@/lib/premium/store"
import { getTeamEntitlement } from "@/lib/team-access"
import { hasTeamPermission } from "@/lib/team-permissions"
import { listWorkspaceClientSummaries, workspaceStoreBackend } from "@/lib/workspace-store"
import type { WorkspaceAccountAccess } from "@/types"
import { getPremiumPageContext } from "./page-context"

export async function getMediaPageContext(path: string, clientId: string, teamId?: string) {
  if (!teamId) return { ...await getPremiumPageContext(path, clientId), access: undefined, canOrder: true }
  let result: Awaited<ReturnType<typeof mediaTeamScope>>
  try {
    result = await mediaTeamScope(clientId, teamId, "view")
  } catch (error) {
    if (error instanceof MediaError && error.status === 401) redirect("/sign-in?redirect_url=" + encodeURIComponent(path))
    if (error instanceof MediaError && [403, 404].includes(error.status)) notFound()
    throw error
  }
  const { user, scope, access: team } = result
  if (user.mustChangePassword) redirect("/forgot-password?email=" + encodeURIComponent(user.email) + "&managed=1")
  const brand = (await listWorkspaceClientSummaries(scope.ownerUserId)).find(item => item.id === clientId)
  if (!brand) notFound()
  const [entitlement, subscription] = await Promise.all([
    getTeamEntitlement(team.billingUserId),
    workspaceStoreBackend() === "postgres" ? getPremiumSubscription(scope) : null,
  ])
  const canOrder = entitlement.eligible && hasTeamPermission(team.permissionKeys, "article", "execute")
  const access: WorkspaceAccountAccess = {
    mode: "team", status: "active", clientId, teamId, teamName: team.teamName,
    dataOwnerUserId: team.dataOwnerUserId, billingUserId: team.billingUserId,
    permissionKeys: team.permissionKeys, teamReadOnly: !entitlement.eligible,
    canCreateClients: false, canManageClientIdentity: false, canRunPenetration: false,
    canRunOtherModules: canOrder, canCreateReports: false,
    canViewFeedbackReports: hasTeamPermission(team.permissionKeys, "feedback", "view"),
    canManageFeedbackReports: false,
  }
  return { brands: [brand], brand, scope, subscription, userId: user.id, isAdmin: isAdminUser(user),
    brandQuota: subscription ? { available: subscription.balances.credits.available, status: subscription.status } : null,
    access, canOrder }
}
