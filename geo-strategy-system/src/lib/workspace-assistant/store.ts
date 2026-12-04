import "server-only"
import { createHash } from "node:crypto"
import { kv } from "@/lib/kv"
import { acquireDistributedConcurrency } from "@/lib/distributed-concurrency"
import type { MaterialFlow } from "./material-flow"
import type { GeoAssistantState } from "./geo-flow"
import type { AssistantPlan } from "./language"
import type { AssistantConversation } from "./types"
import type { NativeAssistantState } from "./native-actions"
import type { AssistantCatalogState } from "./catalog-flow"
import type { DirectoryPending } from "./client-directory"
import type { AssistantTaskSelection } from "./task-center"

export type AssistantScope = { userId: string; clientId: string; teamId?: string; ownerId: string; billingUserId: string; threadId?: string; readScope?: string; legacyKey?: boolean; permissionStamp?: string; partitionByPermissions?: boolean }
export type AssistantStep = { kind: "article" | "imageText" | "shorten"; ordinal: number; maxCredits: number; requestId: string; jobId?: string; part?: "opening" | "ending" | "title" }
export type AssistantWork = {
  plan: AssistantPlan
  steps: AssistantStep[]
  cursor: number
  articleIds: string[]
  sourceImportId?: string
  personaId?: string
  estimate: number
  options?: { id: string; name: string }[]
  missingPersona?: boolean
  retryWithNewRequest?: boolean
  confirmationMessageId?: string
  activeRequestId?: string
  pauseRequested?: boolean
}
export type AssistantState = AssistantConversation & {
  scope: AssistantScope
  savedAt?: number
  clarifyArticle?: "shorten" | "imageText"
  articleChoices?: string[]
  appendClarifiedArticle?: boolean
  selectedArticleId?: string
  focusedWorkflowArticles?: boolean
  latestArticles: string[]
  lastImport?: { id: string; personaIds: string[] }
  material?: MaterialFlow
  native?: NativeAssistantState
  catalog?: AssistantCatalogState
  directory?: DirectoryPending
  taskSelection?: AssistantTaskSelection
  lastHistoryTopic?: string
  geo?: GeoAssistantState
  attachmentReceipts?: Record<string, string>
  work?: AssistantWork
}

const prefix = "geo:workspace-assistant:v1:"
const active = prefix + "running"
export function conversationId(scope: AssistantScope) {
  const key = [scope.userId, scope.ownerId, scope.teamId || "", scope.clientId]
  if (scope.threadId) {
    // An explicit chat must not reuse legacy or broader-permission history.
    key.push("thread", scope.threadId, scope.readScope || "", scope.permissionStamp || "")
  } else {
    if (scope.readScope && scope.readScope !== "all" && !scope.legacyKey) key.push(scope.readScope)
    if (scope.partitionByPermissions && scope.permissionStamp) key.push(scope.permissionStamp)
  }
  return createHash("sha256").update(JSON.stringify(key)).digest("hex")
}
export function emptyConversation(scope: AssistantScope): AssistantState {
  return { scope, latestArticles: [], status: "idle", messages: [], outputs: [] }
}
export async function loadConversation(id: string) {
  // Local KV returns a shared object; a rejected turn must not change the saved chat.
  return structuredClone(await kv.get<AssistantState>(prefix + id))
}
export function runningConversations() { return kv.smembers<string[]>(active) }
export async function withConversation<T>(id: string, action: () => Promise<T>) {
  const release = await acquireDistributedConcurrency({ scope: "assistant:" + id, limit: 1, leaseSeconds: 180, waitTimeoutMs: 12000, label: "对话保存" })
  try { return await action() } finally { await release() }
}
export async function saveConversation(id: string, state: AssistantState) {
  // Register first so a worker restart can recover a committed run even if enqueue was interrupted.
  if (state.status === "running") await kv.sadd(active, id)
  state.savedAt = Date.now()
  await kv.set(prefix + id, state)
  if (state.status !== "running") await kv.srem(active, id)
}
