import "server-only"
import { getCurrentUser } from "@/lib/auth"
import { getClientAccountLink } from "@/lib/client-accounts"
import { listWorkspaceClientSummaries } from "@/lib/workspace-store"
import { PremiumStoreError } from "@/lib/premium/store"
import { MediaError } from "./store"
import { resolveOperationAccess } from "@/lib/team-access"

export async function mediaOwnerScope(clientId: string) {
  const owner = await getCurrentUser()
  if (!owner) throw new MediaError("请先登录",401)
  if (owner.managedByUserId || await getClientAccountLink(owner.id)) throw new MediaError("需要品牌主账号",403)
  const brands = await listWorkspaceClientSummaries(owner.id)
  if (!brands.some(brand => brand.id === clientId)) throw new MediaError("品牌不存在",404)
  return {ownerUserId:owner.id,clientId}
}

// Team scopes must be checked on every read and every order submission. The
// subscription and order belong to the client owner, never to a URL-supplied user.
export async function mediaTeamScope(clientId: string, teamId: string, action: "view" | "execute") {
  const user = await getCurrentUser()
  if (!user) throw new MediaError("请先登录", 401)
  const result = await resolveOperationAccess({ userId: user.id, clientId, teamId, module: "article", action })
  if (!result.ok) throw new MediaError(result.message, 403)
  if (result.access.mode !== "team" || result.access.teamId !== teamId) throw new MediaError("当前客户不属于该团队", 403)
  return { scope: { ownerUserId: result.access.dataOwnerUserId, clientId }, access: result.access, user }
}
export function mediaJson(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } })
}
export function mediaFailure(error: unknown) {
  if (error instanceof MediaError || error instanceof PremiumStoreError) {
    return mediaJson({error:error.message},error.status)
  }
  console.error("[premium-media] request failed", error instanceof Error ? error.name : "unknown")
  return mediaJson({error:"暂未确认订单状态，请刷新查看后用原提交内容重试"},503)
}
