import "server-only"
import { createHash } from "node:crypto"
import { z } from "zod/v4"
import { listAccessibleTeamClientShares } from "@/lib/team-store"
import { resolveWorkspaceAccess } from "@/lib/client-accounts"
import { isOperationAccessError, requireOperationAccess } from "@/lib/team-access"
import { hasTeamPermission, TEAM_MODULES } from "@/lib/team-permissions"
import { conversationId, loadConversation, type AssistantScope } from "./store"
import { conversationWorkflow } from "./geo-summary"

export const assistantThreadId = z.uuidv4().optional()

export async function assistantScope(userId: string, clientId: string, teamId?: string, execute = false, threadId?: string): Promise<AssistantScope> {
  const workspace = await resolveWorkspaceAccess(userId, clientId)
  if (!workspace.ok) throw Object.assign(new Error(workspace.message), { name: workspace.code })
  if (workspace.mode === "client") {
    const link = workspace.link
    if (execute || teamId || !clientId || !link.permissionKeys.length) {
      throw Object.assign(new Error("请在已授权客户的交付面板使用途途。"), { name: "CLIENT_ACCESS_DENIED" })
    }
    return { userId, clientId, ownerId: workspace.ownerUserId, billingUserId: userId, threadId,
      readScope: "client-portal:" + [link.penetrationResultDetail, ...[...link.permissionKeys].sort()].join(",") }
  }
  const input = { userId, teamId, clientId }
  const client = await requireOperationAccess({ ...input, module: "client", action: "view" })
  if (client.mode === "client") throw Object.assign(new Error("客户专属账号请在获授权的客户面板查看报告。"), { name: "CLIENT_ACCESS_DENIED" })
  if (execute) {
    await requireOperationAccess({ ...input, teamId: client.teamId, module: "article", action: "execute" })
  }
  const readable = TEAM_MODULES.filter(module => hasTeamPermission(client.permissionKeys, module.key, "view"))
  // A member whose report access has changed must not receive cached answers from a broader scope.
  const readScope = client.mode === "team" && readable.length < TEAM_MODULES.length ? readable.map(module => module.key).join(",") : undefined
  const scope: AssistantScope = { userId, clientId, ownerId: client.dataOwnerUserId, billingUserId: client.billingUserId, teamId: client.teamId, threadId }
  if (client.mode !== "team") return scope
  scope.readScope = readScope || "all"
  if (!threadId && readScope && hasTeamPermission(client.permissionKeys, "article", "view")) {
    const original = await loadConversation(conversationId({ ...scope, readScope: undefined }))
    if (original?.scope.readScope === readScope) scope.legacyKey = true
    if (original && !original.scope.readScope) {
      // Preserve pre-upgrade drafts and in-flight jobs under their original ID when the same user can still read them.
      const runs = new Set(original.messages.flatMap(m => m.geoRunId ? [m.geoRunId] : []))
      if (original.geo?.runId) runs.add(original.geo.runId)
      try {
        for (const id of runs) await conversationWorkflow(scope, id)
        if (!original.geo?.draft) scope.legacyKey = true
      } catch (error) { if (!isOperationAccessError(error)) throw error }
    }
  }
  // Some catalog reads (e.g. site settings) require edit rights. Preserve older
  // writing chats, but don't replay a catalog reply after those rights change.
  const visibleClients = await listAccessibleTeamClientShares(userId, client.teamId!)
  const directoryIds = visibleClients.filter(entry => hasTeamPermission(entry.permissionKeys, "client", "view")).map(entry => entry.share.clientId).sort()
  scope.permissionStamp = createHash("sha256").update(JSON.stringify([[...client.permissionKeys].sort(), directoryIds])).digest("hex")
  if (threadId) return scope
  const previous = await loadConversation(conversationId(scope))
  if (previous?.scope.permissionStamp && previous.scope.permissionStamp !== scope.permissionStamp) scope.partitionByPermissions = true
  return scope
}
