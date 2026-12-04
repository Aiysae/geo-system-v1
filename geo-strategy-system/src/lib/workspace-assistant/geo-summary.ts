import "server-only"
import { getOwnedStoredArticleBatch } from "@/lib/article-batches/store"
import { getWorkflow, workflowResultUrl } from "@/lib/geo-workflow/service"
import type { GeoWorkflowRun } from "@/lib/geo-workflow/types"
import type { PenetrationResult } from "@/types"
import { batchArticleRef } from "./article-source"
import { extractMarkdownTitle } from "@/lib/article-publishing/content"
import type { AssistantScope, AssistantState } from "./store"
import type { AssistantGeoRun } from "./types"

export async function conversationWorkflow(scope: AssistantScope, id: string) {
  const run = await getWorkflow(scope.userId, id)
  if (!run || run.clientId !== scope.clientId || run.teamId !== scope.teamId || run.ownerUserId !== scope.ownerId || run.actorUserId !== scope.userId) {
    throw Object.assign(new Error("本次对话中找不到该企业的运营任务。"), { name: "CLIENT_ACCESS_DENIED" })
  }
  return run
}

export function summarizeWorkflow(run: GeoWorkflowRun): AssistantGeoRun {
  const { id, status, stage, progressPercent, completedScope, estimatedCredits, maxCredits, nextRunAt } = run
  const steps = run.steps.map(({ id, status, label, message }) => ({ id, status, label, message }))
  const detections = run.steps.flatMap(step => {
    if (step.status !== "succeeded" || (step.id !== "baseline" && step.id !== "retest")) return []
    const metrics = (step.data.result as PenetrationResult | undefined)?.aggregated
    return metrics ? [{ label: step.label, mentions: metrics.ourMentions, slots: metrics.totalSlots }] : []
  })
  const outputRefs = run.steps.flatMap(step => step.outputRefs.filter(ref =>
    (ref.kind !== "report" || step.status === "succeeded")
    && (/^\/(?!\/)/u.test(ref.url) || /^https?:\/\//iu.test(ref.url))))
  return { id, status, stage, steps, detections, outputRefs, progressPercent, completedScope, estimatedCredits, maxCredits, nextRunAt,
    ...(run.mandate ? {mandateUrl: workflowResultUrl(run)} : {}) }
}

export function workflowStatusText(run: GeoWorkflowRun) {
  const { detections } = summarizeWorkflow(run)
  const facts = detections.filter(item => item.slots > 0).map(item => {
    const rate = Math.round(1000 * item.mentions / item.slots) / 10
    return item.label + "的品牌提及率为 " + rate + "%（" + item.mentions + "/" + item.slots + "）"
  })
  const publication = run.steps.find(step => step.id === "publishing" && step.status === "succeeded")
  const title = run.mandate ? `托管第 ${run.mandate.round} 轮` : "本轮 GEO 运营"
  const lastDecision = run.mandate?.history.at(-1)
  return [title + "：" + run.stage + "，进度 " + run.progressPercent + "%。", facts.join("；"), publication?.message,
    lastDecision && lastDecision.reason !== run.stage ? lastDecision.reason : undefined].filter(Boolean).join("\n")
}

export async function selectWorkflowArticle(state: AssistantState, run: GeoWorkflowRun, ordinal: number) {
  const sources: string[] = []
  let body: string | undefined
  const step = run.steps.find(s => s.id === "content")
  for (const child of step?.children || []) {
    if (child.kind !== "articleBatch") continue
    const batch = await getOwnedStoredArticleBatch(child.id, run.actorUserId)
    if (!batch || batch.clientId !== state.scope.clientId || batch.teamId !== state.scope.teamId
      || (batch.workspaceOwnerUserId || batch.ownerUserId) !== state.scope.ownerId) continue
    for (const item of batch.items) {
      const markdown = item.markdown?.trim()
      const canReuse = !!markdown && item.status === "succeeded" && batch.ownerUserId === state.scope.userId
      const id = canReuse ? batchArticleRef(batch.id, item.id, markdown!) : "unavailable:" + batch.id + ":" + item.id
      sources.push(id)
      if (sources.length !== ordinal) continue
      body = markdown || "这篇运营稿件还没有可用的正文。"
      if (canReuse) {
        const existing = state.outputs.find(output => output.id === id)
        if (!existing) state.outputs.push({ id, kind: "article", ordinal, title: extractMarkdownTitle(markdown!, item.topic), markdown, version: 1 })
        else if (existing.markdown && (existing.version || 1) > 1) body = "这篇运营稿在本对话中的最新改稿如下。\n" + existing.markdown
      } else if (markdown) body += "\n这篇稿件可以查看。当前账号没有可直接用于改写或转图文的原稿。"
    }
  }
  // Keep the operational ordinals distinct from the previous ordinary writing batch, even when a requested item is unavailable.
  state.latestArticles = sources
  state.focusedWorkflowArticles = true
  state.selectedArticleId = sources[ordinal - 1]
  return body || (sources.length ? "本轮有 " + sources.length + " 篇稿件，请按实际篇数指定。" : "本轮还没有生成稿件。")
}
