import "server-only"
import { createHash } from "node:crypto"
import { getOwnedStoredArticleBatch } from "@/lib/article-batches/store"
import { extractMarkdownTitle } from "@/lib/article-publishing/content"
import { getSystemOutputRecord, systemOutputRecordId } from "@/lib/system-output/store"
import type { OperationAccessContext } from "@/lib/team-access"
import type { AssistantState } from "./store"
import type { AssistantOutput } from "./types"

export function batchArticleRef(batchId: string, itemId: string, markdown: string) {
  const version = createHash("sha256").update(markdown.trim()).digest("hex")
  return ["batch", batchId, itemId, version].join(":")
}

export async function readSource(access: OperationAccessContext, jobId: string) {
  if (jobId.startsWith("batch:")) {
    const [, batchId, itemId, version, extra] = jobId.split(":")
    if (!batchId || !itemId || !/^[a-f0-9]{64}$/u.test(version || "") || extra !== undefined) throw new Error("运营稿件编号无效，请重新查看原稿。")
    const batch = await getOwnedStoredArticleBatch(batchId, access.actorUserId)
    if (!batch || batch.clientId !== access.clientId || batch.teamId !== access.teamId || (batch.workspaceOwnerUserId || batch.ownerUserId) !== access.dataOwnerUserId)
      throw new Error("这篇运营稿不在当前账号可加工的批次中，请选择有权限的原稿。")
    const item = batch.items.find(candidate => candidate.id === itemId)
    const markdown = item?.status === "succeeded" && item.markdown?.trim()
    if (!markdown || batchArticleRef(batch.id, itemId, markdown) !== jobId) throw new Error("运营原稿已更新或尚未完成，请重新查看后再确认。")
    return { title: extractMarkdownTitle(markdown, item.topic), markdown }
  }
  const id = systemOutputRecordId(access.dataOwnerUserId, "article", jobId)
  const record = await getSystemOutputRecord(access.dataOwnerUserId, id)
  const request = record?.request as { teamId?: string } | undefined
  if (record?.kind !== "article_generation" || record.status !== "succeeded" || record.taskId !== jobId
    || record.clientId !== access.clientId || record.actorUserId !== access.actorUserId || request?.teamId !== access.teamId) {
    throw new Error("该成稿不在本次对话的企业和用户范围内，或已移除。")
  }
  const result = record.result as { article?: unknown } | null
  const markdown = typeof result?.article === "string" ? result.article : ""
  if (!markdown.trim()) throw new Error("原稿没有可用正文。")
  return { title: extractMarkdownTitle(markdown), markdown }
}

export async function loadConversationArticle(state: AssistantState, access: OperationAccessContext, id: string, ordinal?: number) {
  if (id.startsWith("unavailable:")) throw new Error("这篇运营稿还没有当前账号可加工的原稿。可以指定本轮另一篇已完成的稿件。")
  const existing = state.outputs.find(output => output.kind === "article" && output.id === id)
  if (!existing && !id.startsWith("batch:")) return
  const source = await readSource(access, existing?.jobId || id)
  if (existing) return existing
  const output: AssistantOutput = { id, kind: "article", ordinal, version: 1, ...source }
  state.outputs.push(output)
  return output
}
