import "server-only"

import { notFound, redirect } from "next/navigation"
import { getCurrentUser } from "@/lib/auth"
import { isAdminUser } from "@/lib/admin"
import { getClientAccountLink } from "@/lib/client-accounts"
import { getPremiumSubscription } from "@/lib/premium/store"
import { listWorkspaceClientSummaries, workspaceStoreBackend } from "@/lib/workspace-store"

export async function getPremiumPageContext(path: string, clientId?: string) {
  const user = await getCurrentUser()
  if (!user) redirect("/sign-in?redirect_url=" + encodeURIComponent(path))
  if (user.mustChangePassword) redirect("/forgot-password?email=" + encodeURIComponent(user.email) + "&managed=1")
  if (user.managedByUserId || await getClientAccountLink(user.id)) notFound()
  const brands = await listWorkspaceClientSummaries(user.id)
  const brand = clientId ? brands.find(item => item.id === clientId) : brands[0]
  if (clientId && !brand) notFound()
  const scope = brand ? { ownerUserId: user.id, clientId: brand.id } : null
  const subscription = scope && workspaceStoreBackend() === "postgres"
    ? await getPremiumSubscription(scope) : null
  return {
    brands, brand, scope, subscription, userId: user.id, isAdmin: isAdminUser(user),
    brandQuota: subscription ? { available: subscription.balances.credits.available, status: subscription.status } : null,
  }
}
