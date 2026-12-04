import "server-only"

import type { NextRequest } from "next/server"
import type { AgentActionContext } from "@/types/agent"
import type { BusinessAgentAction } from "./business-actions"
import { hasAgentScope } from "./scopes"

export type BusinessAgentRoute = {
  path: string
  handler: (request: NextRequest) => Promise<Response>
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
  payload?: Record<string, unknown>
}

/** Explicit business adapters only: no caller-controlled route, HTTP method, or administrator operation. */
export async function businessAgentRoute(action: BusinessAgentAction, payload: Record<string, unknown>, auth: AgentActionContext): Promise<BusinessAgentRoute> {
  const clientId = String(payload.clientId), itemId = String(payload.itemId || "")
  const query = (...keys: string[]) => {
    const params = new URLSearchParams()
    for (const key of keys) if (payload[key] !== undefined) params.set(key, String(payload[key]))
    return params.size ? `?${params}` : ""
  }
  const clientParams = { params: Promise.resolve({ clientId }) }
  const itemParams = { params: Promise.resolve({ itemId }) }
  const premiumPath = `/api/account/premium/${encodeURIComponent(clientId)}`
  const cleanPayload = Object.fromEntries(Object.entries(payload).filter(([key]) => !key.startsWith("_") && key !== "dryRun"))

  const { workspaceSurfaceRoute } = await import("./workspace-surface-routes")
  const extra = await workspaceSurfaceRoute(action, payload, auth)
  if (extra) return extra

  if (action === "image-text.list" || action === "image-text.run") {
    const route = await import("@/app/api/image-text/route")
    return action === "image-text.list"
      ? { path: `/api/image-text${query("clientId", "teamId")}`, handler: async req => {
        const response = await route.GET(req)
        if (!response.ok) return response
        const data = await response.json()
        return Response.json({ ...data, items: data.items.filter((item: { teamId?: string }) => (item.teamId || undefined) === (payload.teamId || undefined)) },
          { headers: { "Cache-Control": "private, no-store" } })
      }, method: "GET" }
      : { path: "/api/image-text", handler: route.POST, payload: cleanPayload }
  }
  if (["image-text.get", "image-text.update", "image-text.cancel", "image-text.retry"].includes(action)) {
    const route = await import("@/app/api/image-text/[itemId]/route")
    return action === "image-text.get"
      ? { path: `/api/image-text/${encodeURIComponent(itemId)}`, handler: req => route.GET(req, itemParams), method: "GET" }
      : { path: `/api/image-text/${encodeURIComponent(itemId)}`, handler: req => route.PATCH(req, itemParams), method: "PATCH",
        payload: action === "image-text.update" ? { version: payload.version, document: payload.document }
          : { action: action === "image-text.cancel" ? "cancel" : "retry", requestId: payload.requestId } }
  }
  if (action === "image-text.image.run") {
    const route = await import("@/app/api/image-text/[itemId]/images/route")
    return { path: `/api/image-text/${encodeURIComponent(itemId)}/images`, handler: req => route.POST(req, itemParams), payload: cleanPayload }
  }
  if (action === "image-text.render") {
    const route = await import("@/app/api/image-text/[itemId]/render/route")
    return { path: `/api/image-text/${encodeURIComponent(itemId)}/render`, handler: req => route.POST(req, itemParams), payload: { version: payload.version } }
  }
  if (action === "image-text.publish") {
    const route = await import("@/app/api/image-text/[itemId]/publish/route")
    return { path: `/api/image-text/${encodeURIComponent(itemId)}/publish`, handler: req => route.POST(req, itemParams), payload: { version: payload.version } }
  }
  if (action === "premium.balance.get") {
    const route = await import("@/app/api/account/premium/[clientId]/route")
    return { path: `${premiumPath}${query("teamId")}`, handler: req => route.GET(req, clientParams), method: "GET" }
  }
  if (action === "site.get" || action.startsWith("site.article.")) {
    const route = await import("@/app/api/account/premium/[clientId]/site/route")
    return action === "site.get"
      ? { path: `${premiumPath}/site${query("teamId", "siteId", "articlePage", "leadPage")}`, handler: async req => {
        const response = await route.GET(req, clientParams)
        if (!response.ok) return response
        const data = await response.json()
        if (!hasAgentScope(auth.token.scopes, "article.view")) data.outputs = []
        if (!hasAgentScope(auth.token.scopes, "client.edit")) Object.assign(data, { leads: [], domain: null, domainDnsTarget: null })
        return Response.json(data, { headers: { "Cache-Control": "private, no-store" } })
      }, method: "GET" }
      : { path: `${premiumPath}/site${query("teamId", "siteId")}`, handler: req => route.POST(req, clientParams),
        payload: { requestId: payload.requestId,
          action: action === "site.article.create" ? payload.source : action === "site.article.generate" ? "generate" : payload.operation,
          outputId: payload.outputId, title: payload.title, body: payload.body, topic: payload.topic,
          articleId: payload.articleId, version: payload.version, date: payload.date } }
  }
  if (action.startsWith("site.builder.")) {
    const route = await import("@/app/api/account/premium/[clientId]/site/builder/route")
    return action === "site.builder.get"
      ? { path: `${premiumPath}/site/builder${query("teamId", "siteId")}`, handler: req => route.GET(req, clientParams), method: "GET" }
      : { path: `${premiumPath}/site/builder${query("teamId", "siteId")}`, handler: req => route.POST(req, clientParams), payload: {
        action: action === "site.builder.prepare" ? "builderPrepare" : action === "site.builder.generate" ? "builderGenerate"
          : action === "site.builder.edit" ? "builderEdit" : "builderPublish",
        requestId: payload.requestId, version: payload.version, brief: payload.brief, field: payload.field,
        features: payload.features, layout: payload.layout, liveRevision: payload.liveRevision,
      } }
  }
  if (action.startsWith("site.deployment.")) {
    const route = await import("@/app/api/account/premium/[clientId]/site/deployment/route")
    return action === "site.deployment.get"
      ? { path: `${premiumPath}/site/deployment${query("teamId", "siteId")}`, handler: req => route.GET(req, clientParams), method: "GET" }
      : { path: `${premiumPath}/site/deployment${query("teamId", "siteId")}`, handler: req => route.POST(req, clientParams), payload: { action: "deploy" } }
  }
  if (action === "media.order.accept" || action === "media.receipt.record") {
    const route = await import("@/app/api/admin/premium/media/route")
    return { path: "/api/admin/premium/media", handler: route.POST,
      payload: action === "media.order.accept" ? { action: "accept", orderId: payload.orderId } : { action: "receipts", rows: payload.rows } }
  }
  if (action.startsWith("media.")) {
    const route = await import("@/app/api/account/premium/[clientId]/media/route")
    if (action === "media.order.create") return { path: `${premiumPath}/media${query("teamId")}`, handler: req => route.POST(req, clientParams),
      payload: { requestKey: payload.requestId, subscriptionId: payload.subscriptionId, kind: payload.kind, title: payload.title,
        body: payload.body, channelIds: payload.channelIds, confirmed: payload.confirmed } }
    const params = new URLSearchParams(query("teamId", "before").slice(1))
    if (action === "media.order.get") params.set("order", String(payload.orderId))
    return { path: `${premiumPath}/media?${params}`, handler: async req => {
      const response = await route.GET(req, clientParams)
      if (!response.ok || action === "media.order.get") return response
      const data = await response.json()
      return Response.json(action === "media.catalog.list" ? { channels: data.channels } : { orders: data.orders }, { headers: { "Cache-Control": "private, no-store" } })
    }, method: "GET" }
  }
  const route = await import("@/app/api/local-publishing/import/route")
  return action === "publishing.production.list"
    ? { path: `/api/local-publishing/import${query("clientId", "teamId", "batchId", "runId", "itemId")}`, handler: async req => {
      const response = await route.GET(req)
      if (!response.ok || payload.batchId || payload.runId) return response
      const data = await response.json()
      const { requireOperationAccess } = await import("@/lib/team-access")
      const { getContentProductionRun } = await import("@/lib/content-production/store")
      const { getOwnedStoredArticleBatch } = await import("@/lib/article-batches/store")
      const teamId = payload.teamId ? String(payload.teamId) : undefined
      const access = await requireOperationAccess({ userId: auth.userId, clientId, teamId, module: "article", action: "view" })
      const sameContext = (value: { clientId: string; teamId?: string } | null) => value?.clientId === clientId && (value.teamId || undefined) === teamId
      const [runs, batches] = await Promise.all([
        Promise.all(data.runs.map(async (run: { id: string }) => sameContext(await getContentProductionRun(access.dataOwnerUserId, run.id)) ? run : null)),
        Promise.all(data.batches.map(async (batch: { id: string }) => sameContext(await getOwnedStoredArticleBatch(batch.id, auth.userId)) ? batch : null)),
      ])
      return Response.json({ ...data, runs: runs.filter(Boolean), batches: batches.filter(Boolean) }, { headers: { "Cache-Control": "private, no-store" } })
    }, method: "GET" }
    : { path: "/api/local-publishing/import", handler: route.POST, payload: cleanPayload }
}
