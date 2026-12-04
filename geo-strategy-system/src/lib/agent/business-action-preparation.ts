import "server-only"

import { AgentApiError } from "./api"
import { runWithAgentActor } from "./actor-context"
import { hasAgentScope } from "./scopes"
import { BUSINESS_AGENT_ACTIONS, type BusinessAgentAction } from "./business-actions"
import { requireOperationAccess } from "@/lib/team-access"
import type { TeamModuleKey, TeamPermissionAction } from "@/lib/team-permissions"
import type { AgentActionContext, AgentScope } from "@/types/agent"

function denied(message = "资源不属于指定客户或当前 Token 授权范围"): never {
  throw new AgentApiError({ code: "PERMISSION_DENIED", status: 403, message })
}
export function requireBusinessAgentScope(auth: AgentActionContext, scope: AgentScope) {
  if (!hasAgentScope(auth.token.scopes, scope)) throw new AgentApiError({ code: "AGENT_SCOPE_DENIED", status: 403,
    message: `Agent 密钥缺少 ${scope} 权限`, details: { requiredScope: scope } })
}

export async function prepareBusinessAgentAction(action: BusinessAgentAction, payload: Record<string, unknown>, auth: AgentActionContext) {
  delete payload._retryAlreadyComplete
  delete payload._cardProfile
  delete payload._billingSource
  const clientId = String(payload.clientId), teamId = payload.teamId ? String(payload.teamId) : undefined
  const definition = BUSINESS_AGENT_ACTIONS[action]
  requireBusinessAgentScope(auth, definition.requiredScope as AgentScope)
  const [module, operation] = (definition.operationScope || definition.requiredScope).split(".") as [TeamModuleKey, TeamPermissionAction]
  const access = await requireOperationAccess({ userId: auth.userId, clientId, teamId, module, action: operation })
  try {
    if (action.startsWith("image-text.") || (action === "publishing.production.import" && payload.kind === "imageText")) {
      if (payload.itemId) {
        const { requireImageTextAccess } = await import("@/lib/image-text/access")
        const { item } = await requireImageTextAccess(String(payload.itemId), auth.userId, "view")
        if (item.clientId !== clientId || (item.teamId || undefined) !== teamId) denied()
        if (action === "image-text.retry") {
          const { getBackgroundJobByRequest } = await import("@/lib/background-jobs")
          const job = await getBackgroundJobByRequest(item.createdByUserId, "imageTextGeneration", item.requestId)
          payload._retryAlreadyComplete = job?.status === "succeeded" || Boolean(job && item.requestId === payload.requestId)
        }
      }
      if (action === "image-text.publish" || payload.kind === "imageText") requireBusinessAgentScope(auth, "article.export")
      if (["image-text.run", "image-text.retry", "image-text.image.run"].includes(action)) {
        const { getContentPremiumSubscription } = await import("@/lib/premium/content-billing")
        const subscription = await getContentPremiumSubscription({ ownerUserId: auth.userId, clientId, teamId,
          workspaceOwnerUserId: access.dataOwnerUserId, billingUserId: access.billingUserId })
        if (subscription) payload._billingSource = "premium"
      }
    }
    if (action === "publishing.production.list" || action === "publishing.production.import") {
      if (payload.kind === "current" && auth.token.clientMode !== "all") {
        denied("自由正文导入可引用用户级发布素材，需要全客户授权 Token；指定生产作品可按客户导入")
      }
      if (payload.batchId) {
        const { requireArticleBatchAccess } = await import("@/lib/article-batches/access")
        const found = await requireArticleBatchAccess({ batchId: String(payload.batchId), userId: auth.userId,
          action: action === "publishing.production.list" ? "view" : "export" })
        if (!found || found.batch.clientId !== clientId || (found.batch.teamId || undefined) !== teamId) denied()
      }
      if (payload.runId) {
        const { getContentProductionRun } = await import("@/lib/content-production/store")
        const run = await getContentProductionRun(access.dataOwnerUserId, String(payload.runId))
        if (!run || run.clientId !== clientId || (run.teamId || undefined) !== teamId) denied()
      }
    }
    await runWithAgentActor({ userId: auth.userId, tokenId: auth.token.id, traceId: auth.traceId }, async () => {
      if (action.startsWith("brand.vocabulary.") || action.startsWith("office.")) {
        if (teamId || access.dataOwnerUserId !== auth.userId) denied("该品牌功能仅对当前企业的主账号开放。")
        const { mediaOwnerScope } = await import("@/lib/premium-media/http")
        const scope = await mediaOwnerScope(clientId)
        const { getPremiumSubscription } = await import("@/lib/premium/store")
        if ((await getPremiumSubscription(scope))?.status !== "active") denied("请先为当前品牌开通有效的高级版。")
        if (action.startsWith("office.")) {
          payload._billingSource = "premium"
          const { getFile, manageView } = await import("@/lib/premium-card/store")
          if ((payload.fileId && (action !== "office.file.delete" || payload.dryRun === true)) || payload.recordingId) {
            const file = await getFile(scope, String(payload.fileId || payload.recordingId))
            if (payload.recordingId && (file.kind !== "recording" || !file.seconds || file.seconds > 7200)) {
              throw new AgentApiError({ code: "INVALID_INPUT", status: 400, message: "请从当前品牌选择一份不超过 120 分钟的已上传录音。" })
            }
          }
          if (action === "office.card.save") {
            const current = payload.id ? (await manageView(scope)).cards.find(card => card.id === payload.id) : undefined
            if (payload.dryRun === true && ((payload.id && !current) || Number(payload.revision) !== (current?.revision || 0))) {
              throw new AgentApiError({ code: "CONFLICT", status: 409, message: "名片版本已变化，请重新查看该品牌的员工名片。" })
            }
            const profile = { ...current, id: payload.id, revision: payload.revision, enabled: payload.enabled ?? current?.enabled ?? false,
              name: payload.name ?? current?.name, role: payload.role ?? current?.role, contact: payload.contact ?? current?.contact ?? "",
              greeting: payload.greeting ?? current?.greeting ?? "", sources: payload.sources ?? current?.sources ?? [], files: payload.files ?? current?.files ?? [] }
            if (!profile.name || !profile.role || (profile.enabled && !profile.contact)) {
              throw new AgentApiError({ code: "INVALID_INPUT", status: 400, message: "请补充员工姓名、职务，公开名片时也要提供人工联系方式。" })
            }
            payload._cardProfile = profile
          }
        }
      }
      if (action === "premium.balance.get") {
        if (teamId) {
          const { getSiteAccess } = await import("@/lib/premium-site/access")
          await getSiteAccess(clientId, teamId)
        } else {
          const { mediaOwnerScope } = await import("@/lib/premium-media/http")
          await mediaOwnerScope(clientId)
        }
      }
      if (action.startsWith("site.")) {
        const { requireSiteOwner } = await import("@/lib/premium-site/http")
        const generate = action === "site.builder.generate" || action === "site.article.generate"
        if (generate) requireBusinessAgentScope(auth, "client.edit")
        if (action === "site.article.create" && payload.source === "import") requireBusinessAgentScope(auth, "article.view")
        await requireSiteOwner(clientId, teamId, generate ? "generate" : definition.readOnly ? "view" : "edit",
          payload.siteId ? String(payload.siteId) : undefined)
        payload._billingSource = "premium"
      }
      if (action.startsWith("media.")) {
        const { getPremiumSubscription } = await import("@/lib/premium/store")
        const { getMediaOrder, listMediaChannels } = await import("@/lib/premium-media/store")
        const operations = action === "media.order.accept" || action === "media.receipt.record"
        let scope = { ownerUserId: access.dataOwnerUserId, clientId }
        if (operations) {
          const { getCurrentUser } = await import("@/lib/auth")
          const { isAdminUser } = await import("@/lib/admin")
          if (!isAdminUser(await getCurrentUser())) denied("媒体受理与回执需要原运营管理员身份")
        } else {
          const { mediaOwnerScope, mediaTeamScope } = await import("@/lib/premium-media/http")
          scope = teamId ? (await mediaTeamScope(clientId, teamId, definition.readOnly ? "view" : "execute")).scope
            : await mediaOwnerScope(clientId)
        }
        if (payload.orderId) {
          // The admin business route is global; constrain this adapter to the explicitly granted client/order.
          const order = await getMediaOrder(scope, String(payload.orderId))
          if (action === "media.receipt.record") {
            const itemIds = new Set(order.items.map(item => item.id))
            if ((payload.rows as Array<{ itemId: string }>).some(row => !itemIds.has(row.itemId))) denied()
          }
        }
        if (action === "media.order.create" && payload.dryRun === true) {
          const subscription = await getPremiumSubscription(scope)
          if (!subscription || subscription.status !== "active") denied("高级版未开通或已到期")
          if (payload.subscriptionId && payload.subscriptionId !== subscription.id) throw new AgentApiError({
            code: "CONFLICT", status: 409, message: "套餐已换期，请刷新后使用当前额度" })
          const channels = await listMediaChannels()
          const ids = payload.channelIds as string[]
          if (ids.some(id => !channels.some(channel => channel.id === id && channel.kind === payload.kind))) {
            throw new AgentApiError({ code: "CONFLICT", status: 409, message: "选择的媒体栏目或媒体类型已变化，请重新选择" })
          }
          const resource = payload.kind as "news" | "commercial"
          if (subscription.balances[resource].available < ids.length) throw new AgentApiError({
            code: "INSUFFICIENT_QUOTA", status: 402, message: `当前${resource === "news" ? "新闻" : "商业媒体"}次数不足`,
            details: { resource, required: ids.length, available: subscription.balances[resource].available } })
        }
        payload._billingSource = "premium"
      }
    })
  } catch (error) {
    if (error instanceof AgentApiError) throw error
    const status = typeof (error as { status?: unknown })?.status === "number" ? (error as { status: number }).status : undefined
    if (status) throw new AgentApiError({ code: status === 403 ? "PERMISSION_DENIED" : status === 404 ? "NOT_FOUND" : "BUSINESS_PRECHECK_FAILED",
      status, message: error instanceof Error ? error.message : "业务预检失败", retryable: status >= 500 || status === 409 })
    throw error
  }
  return payload
}
