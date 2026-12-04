import "server-only"

import { AgentApiError, assertAgentClientGrant } from "@/lib/agent/api"
import { requireOperationAccess } from "@/lib/team-access"
import { getWorkspaceClientSections } from "@/lib/workspace-store"
import { normalizePenetrationSamplesPerQuestion } from "@/lib/penetration/user-location"
import { getOwnedStoredArticleBatch } from "@/lib/article-batches/store"
import { estimateBackgroundJob } from "@/lib/background-job-definitions"
import type { AgentActionName, AgentActionContext } from "@/types/agent"
import { isBusinessAgentAction } from "./business-actions"
import { prepareBusinessAgentAction } from "./business-action-preparation"
import { isWorkflowAgentAction, prepareWorkflowAgentAction } from "./workflow-actions"

function denied(): never {
  throw new AgentApiError({ code: "PERMISSION_DENIED", status: 403, message: "资源不属于指定客户或当前 Token 授权范围" })
}

/** Resolve stored inputs before estimating; never trust caller-supplied resource ownership or prices. */
export async function prepareAgentAction(action: AgentActionName, input: Record<string, unknown>, auth: AgentActionContext) {
  const payload = { ...input }
  delete payload._batchEstimate
  const clientId = String(payload.clientId)
  const teamId = payload.teamId ? String(payload.teamId) : undefined
  assertAgentClientGrant(auth, clientId, teamId)
  if (isBusinessAgentAction(action)) return prepareBusinessAgentAction(action, payload, auth)
  if (isWorkflowAgentAction(action)) return prepareWorkflowAgentAction(action, payload, auth)
  if (action.startsWith("publishing.local.")) {
    // Publisher accounts and queues are user-wide, with no reliable per-client isolation.
    if (auth.token.clientMode !== "all") denied()
    if (action === "publishing.local.run") {
      const nested = { ...(payload.input as Record<string, unknown> || {}) }
      if (nested.clientId && nested.clientId !== clientId) denied()
      if (nested.teamId && nested.teamId !== teamId) denied()
      if (["batch.create", "batch.draft.save"].includes(String(payload.operation))) {
        nested.clientId = clientId
        nested.teamId = teamId
      }
      payload.input = nested
    }
  }
  if (action === "penetration.run") {
    const access = await requireOperationAccess({ userId: auth.userId, clientId, teamId, module: "penetration", action: "execute" })
    const snapshot = await getWorkspaceClientSections(access.dataOwnerUserId, clientId, ["core"])
    payload.samplesPerQuestion = normalizePenetrationSamplesPerQuestion(payload.samplesPerQuestion ?? snapshot?.sections.core?.penetrationSamplesPerQuestion)
    if (payload.userLocation === undefined) payload.userLocation = snapshot?.sections.core?.penetrationUserLocation
  }
  if (action === "article.batch.retry" || action === "article.batch.restart") {
    const batch = await getOwnedStoredArticleBatch(String(payload.batchId), auth.userId)
    if (!batch || batch.clientId !== clientId || (batch.teamId || undefined) !== teamId) denied()
    const items = action === "article.batch.retry" ? batch.items.filter(item => item.status === "failed") : batch.items
    const prices = items.map(item => estimateBackgroundJob("articleGeneration", { ...batch.basePayload, promptKey: item.promptKey || batch.promptKey }).credits)
    const missing = action === "article.batch.restart" ? Math.max(0, batch.requestedCount - items.length) : 0
    payload._batchEstimate = {
      units: items.length + missing,
      credits: prices.reduce((sum, price) => sum + price, 0) + missing * estimateBackgroundJob("articleGeneration", batch.basePayload).credits,
    }
  }
  if (action.startsWith("video.") && payload.itemId) {
    const { requireVideoItemAccess } = await import("@/lib/video-production/access")
    const found = await requireVideoItemAccess({ itemId: String(payload.itemId), userId: auth.userId, action: "view" })
    if (!found && action === "video.delete" && !payload.dryRun) return payload // Let an already committed deletion replay.
    if (!found || found.item.clientId !== clientId || (found.item.teamId || undefined) !== teamId) denied()
  }
  if (action.startsWith("penetration.history.") && payload.historyId) {
    const { getPenetrationHistoryRecordScope } = await import("@/lib/penetration/history-store")
    const scope = await getPenetrationHistoryRecordScope(String(payload.historyId))
    const access = await requireOperationAccess({ userId: auth.userId, clientId, teamId, module: "penetration", action: "view" })
    if (!scope && action === "penetration.history.delete" && !payload.dryRun) return payload
    if (!scope || scope.clientId !== clientId || scope.ownerUserId !== access.dataOwnerUserId) denied()
  }
  if (action === "penetration.rerun.decide") {
    const { getPenetrationJob } = await import("@/lib/penetration/jobs")
    const job = await getPenetrationJob(String(payload.jobId), auth.userId)
    if (!job || job.clientId !== clientId) denied()
  }
  return payload
}
