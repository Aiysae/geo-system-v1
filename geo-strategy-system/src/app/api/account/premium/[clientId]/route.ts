import { getCurrentUser } from "@/lib/auth"
import { getClientAccountLink } from "@/lib/client-accounts"
import { getPremiumSubscription } from "@/lib/premium/store"
import { listWorkspaceClientSummaries, workspaceStoreBackend } from "@/lib/workspace-store"
import { getSiteAccess } from "@/lib/premium-site/access"
import { parseSiteTeamId } from "@/lib/premium-site/http"
import { siteWorkbenchOptions } from "@/lib/premium-site/permissions"
import { publicFailure } from "@/lib/premium-public/http"

export const runtime = "nodejs"

export async function GET(request: Request, context: { params: Promise<{ clientId: string }> }) {
  const user = await getCurrentUser()
  if (!user) return Response.json({ error: "请先登录" }, { status: 401 })
  const { clientId } = await context.params
  if (user.managedByUserId || await getClientAccountLink(user.id)) {
    return Response.json({ error: "仅限品牌主账号查看" }, { status: 403 })
  }
  let ownerUserId = user.id
  let canHandoffToSite = true
  if (new URL(request.url).searchParams.has("teamId")) {
    try {
      const { scope, access, permissions } = await getSiteAccess(clientId, parseSiteTeamId(request))
      ownerUserId = scope.ownerUserId
      canHandoffToSite = permissions.canEdit && Boolean(siteWorkbenchOptions(access).includeOutputs)
    } catch (error) { return publicFailure(error) }
  } else {
    const brands = await listWorkspaceClientSummaries(user.id)
    if (!brands.some(brand => brand.id === clientId)) return Response.json({ error: "品牌不存在" }, { status: 404 })
  }
  const sub = workspaceStoreBackend() === "postgres" ? await getPremiumSubscription({ ownerUserId, clientId }) : null
  return Response.json({ canHandoffToSite, subscription: sub && {
    id: sub.id, status: sub.status, termsVersion: sub.termsVersion, expiresAt: sub.expiresAt, balances: sub.balances,
  } }, { headers: { "Cache-Control": "private, no-store" } })
}
