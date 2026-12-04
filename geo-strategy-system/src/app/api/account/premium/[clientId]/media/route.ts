import { mediaFailure, mediaJson, mediaOwnerScope, mediaTeamScope } from "@/lib/premium-media/http"
import { getMediaOrder, listMediaChannels, listMediaOrders, placeMediaOrder, MediaError } from "@/lib/premium-media/store"
import { getPremiumSubscription } from "@/lib/premium/store"
import type { PremiumScope } from "@/lib/premium/store"
import { getSystemOutputRecord } from "@/lib/system-output/store"
export const runtime = "nodejs"
type Context = { params:Promise<{clientId:string}> }

async function mediaOutput(scope: PremiumScope, outputId: unknown) {
  if (typeof outputId !== "string" || outputId.length > 160) throw new MediaError("请选择本品牌的已保存稿件")
  const output = await getSystemOutputRecord(scope.ownerUserId, outputId)
  if (!output || output.clientId !== scope.clientId || output.kind !== "article_generation" || output.status !== "succeeded") {
    throw new MediaError("未找到本品牌的已保存稿件，请重新选择", 404)
  }
  const result = output.result as { title?: unknown; article?: unknown } | undefined
  if (typeof result?.article !== "string" || !result.article.trim()) throw new MediaError("这份记录尚无可用正文，请重新选择")
  return { id: output.id, title: typeof result.title === "string" ? result.title : output.summary.title,
    body: result.article, updatedAt: output.updatedAt }
}

export async function GET(request: Request, {params}: Context) {
  try {
    const query = new URL(request.url).searchParams
    const clientId = (await params).clientId
    const teamId = query.get("teamId")
    const scope = teamId ? (await mediaTeamScope(clientId, teamId, "view")).scope : await mediaOwnerScope(clientId)
    const id = query.get("order")
    if (id) return mediaJson({order:await getMediaOrder(scope,id)})
    const sub = await getPremiumSubscription(scope)
    if (!sub) throw new MediaError("尚未开通品牌高级版",403)
    if (query.has("output")) {
      if (sub.status !== "active") throw new MediaError("该品牌服务已到期",403)
      return mediaJson({ output: await mediaOutput(scope, query.get("output")) })
    }
    const [orders,channels] = await Promise.all([listMediaOrders(scope,query.get("before") ?? undefined), sub.status === "active" ? listMediaChannels() : []])
    return mediaJson({orders,channels})
  } catch (error) { return mediaFailure(error) }
}

export async function POST(request: Request, {params}: Context) {
  try {
    const clientId = (await params).clientId
    const teamId = new URL(request.url).searchParams.get("teamId")
    const scope = teamId ? (await mediaTeamScope(clientId, teamId, "execute")).scope : await mediaOwnerScope(clientId)
    if (!request.headers.get("content-type")?.startsWith("application/json")) throw new MediaError("需要 JSON 请求",415)
    const body = await request.json().catch(() => null)
    if (!body || body.confirmed !== true) throw new MediaError("请先确认定稿和目标栏目")
    return mediaJson(await placeMediaOrder(scope,body))
  } catch (error) { return mediaFailure(error) }
}
