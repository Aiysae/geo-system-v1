import "server-only"

import { createHash } from "node:crypto"
import { NextRequest } from "next/server"
import { runWithAgentActor } from "@/lib/agent/actor-context"
import { estimateFeatureCredits } from "@/lib/pricing"
import { PREMIUM_ACTION_CREDITS } from "@/lib/premium/pricing"
import { IMAGE_TEXT_DEFAULT_PAGE_COUNT } from "@/lib/image-text/document"
import { buildPremiumWorkspaceUrl } from "@/lib/premium/workspace-navigation"
import { buildWorkspaceResultUrl } from "@/lib/workspace-navigation"
import type { GeoWorkflowCheckpoint, GeoWorkflowChild, GeoWorkflowInput, GeoWorkflowRun, GeoWorkflowStep, GeoWorkflowStepResult } from "./types"

export function estimateWorkflowExtensions(input: GeoWorkflowInput): { imageText: number; site: number } {
  return {
    imageText: input.extensions?.imageText
      ? estimateFeatureCredits("imageTextGeneration") + estimateFeatureCredits("imageTextImage", IMAGE_TEXT_DEFAULT_PAGE_COUNT) : 0,
    site: input.extensions?.site?.enabled ? PREMIUM_ACTION_CREDITS.get("site_build") || 20 : 0,
  }
}

const key = (step: GeoWorkflowStep, part: string) => `gwext_${createHash("sha256").update(`${step.requestId}:${part}`).digest("hex").slice(0, 48)}`
const pending = (message: string): GeoWorkflowStepResult => ({ status: "running", message, delayMs: 2_000 })
const blocked = (message: string): GeoWorkflowStepResult => ({ status: "blocked", message })
const childrenWith = (step: GeoWorkflowStep, child: GeoWorkflowChild) => [...step.children.filter(existing => existing.id !== child.id), child]

async function post(path: string, body: Record<string, unknown>, handler: (request: NextRequest) => Promise<Response>) {
  const url = new URL(path, "http://127.0.0.1:3000")
  const response = await handler(new NextRequest(url, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: url.origin, Host: url.host }, body: JSON.stringify(body),
  }))
  const data = await response.json() as Record<string, unknown>
  if (!response.ok) throw new Error(String(data.error || data.message || `处理未完成（${response.status}）`))
  return data
}

async function imageText(run: GeoWorkflowRun, step: GeoWorkflowStep, checkpoint: GeoWorkflowCheckpoint): Promise<GeoWorkflowStepResult> {
  const { getOwnedStoredArticleBatch } = await import("@/lib/article-batches/store")
  const { getBackgroundJob, getBackgroundJobByRequest } = await import("@/lib/background-jobs")
  const { getImageTextItem, imageTextItemId } = await import("@/lib/image-text/store")
  const { reconcileImageTextItem, requireImageTextAccess } = await import("@/lib/image-text/access")
  const generationKey = key(step, "generation")
  const itemId = String(step.data.itemId || imageTextItemId(run.actorUserId, generationKey))
  const resultUrl = new URL(buildWorkspaceResultUrl({ clientId: run.clientId, teamId: run.teamId, module: "imageText" }), "https://workspace.local")
  resultUrl.searchParams.set("imageTextId", itemId)
  const outputRefs = [{ kind: "image_text", id: itemId, label: "查看图文", url: `${resultUrl.pathname}${resultUrl.search}` }]
  let item = await getImageTextItem(itemId)
  if (!item || !await getBackgroundJobByRequest(item.createdByUserId, "imageTextGeneration", item.requestId)) {
    const batchRef = run.steps.find(entry => entry.id === "content")?.children.find(child => child.kind === "articleBatch")
    const batch = batchRef && await getOwnedStoredArticleBatch(batchRef.id, run.actorUserId)
    if (!batch || batch.clientId !== run.clientId || (batch.teamId || undefined) !== run.teamId) return blocked("未找到本客户的成稿，请先完成文章生成。")
    const article = batch.items.find(entry => entry.status === "succeeded" && entry.markdown?.trim())
    if (!article?.markdown) return blocked("暂无可用于图文制作的成稿，请先处理文章任务。")
    await checkpoint({ data: { ...step.data, itemId }, outputRefs })
    const route = await import("@/app/api/image-text/route")
    const created = await post("/api/image-text", {
      clientId: run.clientId, teamId: run.teamId, requestId: generationKey,
      topic: (article.title || run.input.goal || run.clientName).slice(0, 300), generationMode: "whole-image", mode: "single",
      source: { title: article.title, markdown: article.markdown.slice(0, 60_000), articleId: article.id },
    }, route.POST)
    const job = created.job as { id: string; status: string }
    await checkpoint({ data: { ...step.data, itemId }, outputRefs,
      children: childrenWith(step, { kind: "background", id: job.id, requestId: generationKey, status: job.status }) })
    return pending("正在把成稿制作成图文")
  }
  await requireImageTextAccess(itemId, run.actorUserId, "execute")
  item = await reconcileImageTextItem(item)
  const generation = await getBackgroundJobByRequest(item.createdByUserId, "imageTextGeneration", item.requestId)
  if (!generation || ["queued", "running"].includes(generation.status)) return pending("正在整理图文内容")
  if (generation.status !== "succeeded" || !item.document) return { ...blocked(item.error || "图文内容尚未生成成功，请在图文中处理后继续。"), outputRefs }
  const { imageTextPageHash } = await import("@/lib/image-text/generate")
  for (const page of item.document.pages) {
    if (page.renderedAssetId && page.renderHash === imageTextPageHash(item.document, page.id)) continue
    const requestId = key(step, `page:${page.id}`)
    // An explicitly retried page retains its original item and generated pages.
    // Observe the item's latest page request instead of submitting another paid image.
    const task = [...item.imageTasks].reverse().find(entry => entry.pageId === page.id)
    const actor = task && item.imageActors[task.requestId]
    const current = task && actor && await getBackgroundJobByRequest(actor.userId, "imageTextImage", task.requestId)
    if (current) {
      await checkpoint({ children: childrenWith(step, { kind: "background", id: current.id, requestId: task!.requestId, status: current.status }), outputRefs })
      if (["queued", "running"].includes(current.status)) return pending(`正在制作第 ${item.document.pages.indexOf(page) + 1} 张图片`)
      if (current.status !== "succeeded") return { ...blocked("部分图片尚未完成，请在图文中重试失败页后继续。"), outputRefs }
      return { ...blocked("图片内容已有修改，请在图文中确认对应页面后继续。"), outputRefs }
    }
    const route = await import("@/app/api/image-text/[itemId]/images/route")
    const created = await post(`/api/image-text/${encodeURIComponent(itemId)}/images`, {
      requestId, pageId: page.id, version: item.version,
    }, request => route.POST(request, { params: Promise.resolve({ itemId }) }))
    const job = created.job as { id: string; status: string }
    await checkpoint({ children: childrenWith(step, { kind: "background", id: job.id, requestId, status: job.status }), outputRefs })
    return pending(`正在制作第 ${item.document.pages.indexOf(page) + 1} 张图片`)
  }
  // Reading the job completes any outstanding settlement through the existing ledger.
  for (const child of step.children.filter(entry => entry.kind === "background")) {
    const job = await getBackgroundJob(child.id, run.actorUserId)
    if (job && ["queued", "running"].includes(job.status)) return pending("正在完成图文任务结算")
  }
  return { status: "succeeded", message: `图文已完成，共 ${item.document.pages.length} 张图片`, outputRefs }
}

async function site(run: GeoWorkflowRun, step: GeoWorkflowStep, checkpoint: GeoWorkflowCheckpoint): Promise<GeoWorkflowStepResult> {
  const { requireSiteOwner } = await import("@/lib/premium-site/http")
  const { getBuilderView, prepareSiteBuilder, generateSiteDraft } = await import("@/lib/premium-site/builder")
  const scope = await requireSiteOwner(run.clientId, run.teamId, "generate", run.input.extensions?.site?.siteId)
  let view = await getBuilderView(scope)
  if (!view.config.siteId) view = await prepareSiteBuilder(scope)
  const requestId = key(step, "site")
  const previous = view.jobs.find(job => job.requestId === requestId)
  const url = buildPremiumWorkspaceUrl("site", run.clientId, run.teamId)
  const outputRefs = [{ kind: "site_draft", id: view.config.siteId || run.clientId, label: "查看官网预览", url }]
  if (previous?.status === "failed" && step.data.resumeRequested === true && view.draft
    && view.jobs.some(job => job.status === "succeeded" && job.draftVersion === view.draft!.version
      && Date.parse(job.createdAt) >= Date.parse(previous.createdAt))) {
    return { status: "succeeded", message: "已复用修复后生成的官网草稿，可预览修改", outputRefs,
      data: { ...step.data, resumeRequested: false, siteId: view.config.siteId, recoveredDraftVersion: view.draft.version } }
  }
  if (!previous && view.draft) {
    return { status: "succeeded", message: "已复用现有官网草稿，可预览修改", outputRefs }
  }
  if (!previous) {
    view = await prepareSiteBuilder(scope)
    const version = Number(step.data.siteVersion ?? view.draft?.version ?? 0)
    await checkpoint({ data: { ...step.data, siteId: view.config.siteId, siteVersion: version, requestId }, outputRefs })
    view = await generateSiteDraft(scope, { requestId, version, brief: (run.input.goal || "").slice(0, 600) })
  }
  const job = view.jobs.find(entry => entry.requestId === requestId)
  const refs = [{ ...outputRefs[0], id: view.config.siteId || run.clientId }]
  if (!job) return { ...blocked("官网建站任务尚未保存，请检查官网资料后继续。"), outputRefs: refs }
  await checkpoint({ children: childrenWith(step, { kind: "siteBuild", id: job.id, requestId, status: job.status }), outputRefs: refs,
    data: { ...step.data, siteId: view.config.siteId, siteVersion: step.data.siteVersion ?? 0, requestId } })
  if (job.status === "generating") return pending("正在生成官网预览")
  if (job.status !== "succeeded" || !view.draft) return { ...blocked(job.issue || "官网生成未完成，预占积分按原规则退回，请处理后继续。"), outputRefs: refs }
  return { status: "succeeded", message: "官网草稿已生成，可预览修改", outputRefs: refs }
}

export async function executeWorkflowExtension(run: GeoWorkflowRun, step: GeoWorkflowStep, checkpoint: GeoWorkflowCheckpoint): Promise<GeoWorkflowStepResult> {
  return runWithAgentActor({ userId: run.actorUserId, tokenId: `workflow:${run.id}`, traceId: step.requestId }, async () => {
    try {
      if (step.id === "imageText") return await imageText(run, step, checkpoint)
      if (step.id === "site") return await site(run, step, checkpoint)
      return blocked("该步骤不属于图文或官网制作")
    } catch (error) { return blocked(error instanceof Error ? error.message : "制作暂未完成，请检查后继续。") }
  })
}

export async function cancelWorkflowExtension(run: GeoWorkflowRun, step: GeoWorkflowStep): Promise<boolean> {
  return runWithAgentActor({ userId: run.actorUserId, tokenId: `workflow:${run.id}`, traceId: step.requestId }, async () => {
    if (step.id === "imageText") {
      const { cancelBackgroundJob, getBackgroundJobByRequest } = await import("@/lib/background-jobs")
      const { getImageTextItem, imageTextItemId } = await import("@/lib/image-text/store")
      const itemId = String(step.data.itemId || imageTextItemId(run.actorUserId, key(step, "generation")))
      const item = await getImageTextItem(itemId)
      const requests = [
        { kind: "imageTextGeneration" as const, requestId: item?.requestId || key(step, "generation"), actor: item?.createdByUserId || run.actorUserId },
        ...(item?.imageTasks || []).map(task => ({ kind: "imageTextImage" as const, requestId: task.requestId, actor: item!.imageActors[task.requestId]?.userId || run.actorUserId })),
      ]
      for (const request of requests) {
        const job = await getBackgroundJobByRequest(request.actor, request.kind, request.requestId)
        if (!job) continue
        const stopped = await cancelBackgroundJob(job.id, request.actor)
        if (!stopped || ["queued", "running"].includes(stopped.status)) return false
      }
      return true
    }
    if (step.id === "site") {
      // The builder already settles synchronously or releases stale jobs in the
      // existing worker. Do not claim a refund while its model call is in flight.
      const { requireSiteOwner } = await import("@/lib/premium-site/http")
      const { getBuilderView } = await import("@/lib/premium-site/builder")
      const scope = await requireSiteOwner(run.clientId, run.teamId, "view", run.input.extensions?.site?.siteId)
      const view = await getBuilderView(scope)
      const job = view.jobs.find(entry => entry.requestId === key(step, "site"))
      return !job || (job.status !== "generating" && job.receipt.status !== "reserved")
    }
    return true
  })
}
