import "server-only"

import { notFound, redirect } from "next/navigation"
import { isAdminUser } from "@/lib/admin"
import { PublicSiteError } from "@/lib/premium-public/sites"
import { getSiteAccess } from "@/lib/premium-site/access"
import { sitePermissions } from "@/lib/premium-site/permissions"
import { getPremiumSubscription } from "@/lib/premium/store"
import { listWorkspaceClientSummaries } from "@/lib/workspace-store"
import { getPremiumPageContext } from "./page-context"

export async function getSitePageContext(path: string, clientId: string, teamId?: string) {
  if (teamId === undefined) {
    return { ...await getPremiumPageContext(path, clientId), access: undefined, permissions: sitePermissions() }
  }
  let result: Awaited<ReturnType<typeof getSiteAccess>>
  try {
    result = await getSiteAccess(clientId, teamId)
  } catch (error) {
    if (error instanceof PublicSiteError && error.status === 401) redirect("/sign-in?redirect_url=" + encodeURIComponent(path))
    if (error instanceof PublicSiteError && [400, 403, 404].includes(error.status)) notFound()
    throw error
  }
  const { user, scope, access, permissions } = result
  if (user.mustChangePassword) redirect("/forgot-password?email=" + encodeURIComponent(user.email) + "&managed=1")
  const [brands, subscription] = await Promise.all([
    listWorkspaceClientSummaries(scope.ownerUserId),
    getPremiumSubscription(scope),
  ])
  const brand = brands.find(item => item.id === clientId)
  if (!brand) notFound()
  return {
    brands: [brand], brand, scope, subscription, userId: user.id, isAdmin: isAdminUser(user), access, permissions,
    brandQuota: subscription ? { available: subscription.balances.credits.available, status: subscription.status } : null,
  }
}
