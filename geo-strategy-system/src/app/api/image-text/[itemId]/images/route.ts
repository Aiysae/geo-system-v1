import { imageTextPageHash } from "@/lib/image-text/generate"
import { imageTextWholeImagePrompt } from "@/lib/image-text/whole-image"
import { createBackgroundJob, getBackgroundJobByRequest } from "@/lib/background-jobs"
import { requireUserId } from "@/lib/with-credits"
import { isVideoImageModel } from "@/lib/video-production/options"
import { ImageTextError, imageTextFailure, NO_STORE_HEADERS, reconcileImageTextItem, requireImageTextAccess, validImageTextRequestId } from "@/lib/image-text/access"
import { completedImageTextJob, imageTextVersion } from "@/lib/image-text/edit"
import { readImageTextBody } from "@/lib/image-text/http"
import { getImageTextItem, imageTextLock, patchImageTextItem, publicImageTextItem } from "@/lib/image-text/store"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function POST(req: Request, context: { params: Promise<{ itemId: string }> }) {
  const auth = await requireUserId(); if (!auth.ok) return auth.response
  try {
    const { itemId } = await context.params
    const { item: authorizedItem, access } = await requireImageTextAccess(itemId, auth.userId, "execute")
    const body = await readImageTextBody(req)
    const requestId = validImageTextRequestId(body.requestId)
    const version = imageTextVersion(body.version)
    const pageId = String(body.pageId || "")
    const release = await imageTextLock(itemId, "images", 120)
    try {
      const item = await reconcileImageTextItem((await getImageTextItem(itemId)) || authorizedItem)
      await completedImageTextJob(item)
      const previous = item.imageTasks.find(task => task.requestId === requestId)
      const page = item.document?.pages.find(p => p.id === pageId)
      if (!page && !previous) throw new ImageTextError("图文页面不存在", 404)
      if (body.imageModel !== undefined && !isVideoImageModel(body.imageModel)) throw new ImageTextError("配图模型无效")
      const imageModel = isVideoImageModel(body.imageModel) ? body.imageModel : previous?.imageModel || item.settings.imageModel
      const prompt = body.prompt === undefined ? previous?.prompt || page?.backgroundBrief || page?.summary || page?.title : String(body.prompt).trim()
      if (!prompt || prompt.length > 1200) throw new ImageTextError("请填写 1–1200 字的画面描述")
      if (previous && (previous.pageId !== pageId || previous.prompt !== prompt || previous.imageModel !== imageModel
        || item.imageActors[requestId]?.userId !== access.actorUserId || item.imageActors[requestId]?.billingUserId !== access.billingUserId)) {
        throw new ImageTextError("该配图请求编号已用于其他内容", 409)
      }
      if (!page) {
        // A paused browser may need to settle its original request after the page was deleted.
        // Reuse only the existing authorized job; never dispatch or reserve a new deleted-page task.
        const job = await getBackgroundJobByRequest(access.actorUserId, "imageTextImage", requestId)
        if (!job) throw new ImageTextError("页面已删除，原配图任务已不存在", 404)
        return Response.json({ item: publicImageTextItem(item), job }, { headers: NO_STORE_HEADERS })
      }
      if (!previous && (item.version !== version || ["queued", "running"].includes(item.status))) throw new ImageTextError("图文已有新修改，请刷新后再配图", 409)
      if (!previous) {
        for (const task of item.imageTasks.filter(task => task.pageId === pageId)) {
          const actor = item.imageActors[task.requestId]
          const job = actor && await getBackgroundJobByRequest(actor.userId, "imageTextImage", task.requestId)
          // An image attempt can fail or save its asset before its job finishes retrying/settling.
          // Keep the same-page guard under the shared lock, including requests from other actors.
          if (["queued", "running"].includes(task.status) || (job
            && (["queued", "running"].includes(job.status) || job.creditsRefunded === undefined))) {
            throw new ImageTextError("本页配图任务仍在处理或结算，请等待完成", 409)
          }
        }
      }
      const whole = item.document?.generationMode === "whole-image"
      const snapshot = whole && !previous ? {
        pageHash: imageTextPageHash(item.document!, pageId),
        imagePrompt: imageTextWholeImagePrompt(item.document!, page, prompt),
      } : {}
      if (!previous) await patchImageTextItem(itemId, current => {
        if (current.version !== version) throw new ImageTextError("图文已有新修改，请刷新后再配图", 409)
        return { imageTasks: [...current.imageTasks, { requestId, pageId, prompt, imageModel, ...snapshot, status: "queued", createdAt: new Date().toISOString() }],
          imageActors: { ...current.imageActors, [requestId]: { userId: access.actorUserId, billingUserId: access.billingUserId } } }
      })
      const removeUnqueued = async (notCreated = false) => {
        if (previous || (!notCreated && await getBackgroundJobByRequest(access.actorUserId, "imageTextImage", requestId))) return
        await patchImageTextItem(itemId, current => {
          const { [requestId]: actor, ...imageActors } = current.imageActors
          void actor
          return { imageTasks: current.imageTasks.filter(task => task.requestId !== requestId), imageActors }
        })
      }
      const created = await createBackgroundJob({ kind: "imageTextImage", clientId: item.clientId, requestId,
        ownerUserId: access.actorUserId, billingUserId: access.billingUserId, runtimeUserId: access.billingUserId,
        workspaceOwnerUserId: access.dataOwnerUserId, teamId: item.teamId, payload: { itemId, pageId, imageRequestId: requestId } })
        .catch(async error => { await removeUnqueued(); throw error })
      if (!created.ok) {
        await removeUnqueued(true)
        return created.response
      }
      return Response.json({ item: publicImageTextItem((await getImageTextItem(itemId)) || item), job: created.job }, {
        status: created.reused ? 200 : 202, headers: NO_STORE_HEADERS,
      })
    } finally { await release() }
  } catch (error) { return imageTextFailure(error) }
}
