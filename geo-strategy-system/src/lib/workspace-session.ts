import "server-only"

import { notFound, redirect } from "next/navigation"
import { getCurrentUser } from "@/lib/auth"
import { isAdminUser } from "@/lib/admin"
import { getWorkspaceAccountAccess } from "@/lib/client-accounts"
import { getTeamWorkspaceAccess } from "@/lib/team-workspace-access"
import type { WorkspaceNavigationTarget } from "@/lib/workspace-navigation"

// Resolve access before the route commits so navigation keeps the previous page
// visible instead of replacing the workspace with a client-side login check.
export async function getInitialWorkspaceSession(path: string, navigation?: WorkspaceNavigationTarget) {
  const user = await getCurrentUser()
  if (!user) redirect("/sign-in?redirect_url=" + encodeURIComponent(path))
  let access
  if (navigation?.teamId && navigation.clientId) {
    try { access = await getTeamWorkspaceAccess(user.id, navigation.teamId, navigation.clientId) }
    catch { notFound() }
  } else access = await getWorkspaceAccountAccess(user.id)
  return { user, access, isAdmin: isAdminUser(user) }
}
