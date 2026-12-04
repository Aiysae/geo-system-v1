import "server-only"
import { requireOperationAccess } from "@/lib/team-access"
import { localPublishingEnabled, publishingService } from "@/lib/local-publishing/service"
import type { PublishingSnapshot } from "@/lib/local-publishing/types"
import { listMediaOrders, getMediaOrder } from "@/lib/premium-media/store"
import { mediaOwnerScope, mediaTeamScope } from "@/lib/premium-media/http"
import type { AssistantScope } from "./store"

const status: Record<string, string> = { queued: "等待提交", pending: "等待提交", submitted: "已提交，待回执", published: "已发布",
  unknown: "结果待核实", rejected: "已退稿", failed: "执行失败", waiting_login: "等待发布账号登录", running: "正在提交", scheduled: "已排期" }
const link = (url?: string | null) => /^https?:\/\//iu.test(url || "") ? url : undefined

export async function nativeReceipts(scope: AssistantScope, channel: "all" | "owned" | "media") {
  const access = await requireOperationAccess({ ...scope, module: "article", action: "view" })
  if (access.dataOwnerUserId !== scope.ownerId || access.teamId !== scope.teamId) throw new Error("企业或团队权限已变化。")
  const rows: string[] = []
  if (channel !== "media") {
    if (!localPublishingEnabled()) rows.push("自有账号发布服务未启用。")
    else {
      try {
        const snapshot = await publishingService().request(scope.userId, "state") as PublishingSnapshot
        const tasks = snapshot.tasks.filter(t => t.client_id === scope.clientId && (t.team_id || undefined) === scope.teamId).sort((a,b) => b.updated_at - a.updated_at)
        rows.push(...(tasks.length ? tasks.slice(0, 10).map(t => {
          const url = t.state === "published" ? link(t.remote_url) : undefined
          return [t.title, t.account_name || t.platform, url ? "已取得回执" : status[t.state] === "已发布" || t.state === "succeeded" ? "平台任务已完成，发布链接待核实" : status[t.state] || t.message || t.state, url].filter(Boolean).join(" · ")
        }) : ["当前企业没有关联的自有账号发布任务。"]))
      } catch { rows.push("自有账号发布服务暂时未返回回执，请稍后查询。") }
    }
  }
  if (channel !== "owned") {
    try {
      // Use the same owner / team eligibility as the native media-order page.
      const media = scope.teamId ? (await mediaTeamScope(scope.clientId, scope.teamId, "view")).scope : await mediaOwnerScope(scope.clientId)
      const orders = await listMediaOrders(media)
      const details = await Promise.all(orders.slice(0, 5).map(o => getMediaOrder(media, o.id)))
      rows.push(...(details.length ? details.flatMap(order => order.items.map(i => {
        const url = i.state === "published" ? link(i.url) : undefined
        return [order.title, i.name, url ? "已取得回执" : i.state === "published" ? "发布链接待核实" : status[i.state] || i.state, url || i.note].filter(Boolean).join(" · ")
      })) : ["当前企业没有新闻或商业媒体发布订单。"]))
    } catch (err) { rows.push("媒体订单：" + (err instanceof Error && /权限|账号|登录|不存在/u.test(err.message) ? err.message : "暂时未取得订单回执，请稍后查询。")) }
  }
  return ["当前企业最近的发布记录", ...rows].join("\n")
}
