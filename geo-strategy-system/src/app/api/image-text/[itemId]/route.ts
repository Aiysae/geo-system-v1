import { cancelBackgroundJob, createBackgroundJob, getBackgroundJobByRequest } from "@/lib/background-jobs"
import { requireUserId } from "@/lib/with-credits"
import { ImageTextError, imageTextFailure, NO_STORE_HEADERS, reconcileImageTextItem, requireImageTextAccess, validImageTextRequestId } from "@/lib/image-text/access"
import { imageTextVersion, renderEditedImageText, saveEditedImageText } from "@/lib/image-text/edit"
import { readImageTextBody } from "@/lib/image-text/http"
import { getImageTextItem, imageTextLock, patchImageTextItem, publicImageTextItem } from "@/lib/image-text/store"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 300
type Context = { params: Promise<{ itemId: string }> }

export async function GET(_req: Request, context: Context) {
  const auth = await requireUserId(); if (!auth.ok) return auth.response
  try {
    const { itemId } = await context.params
    const authorized = await requireImageTextAccess(itemId, auth.userId, "view")
    const item = await reconcileImageTextItem(authorized.item)
    const job = await getBackgroundJobByRequest(item.createdByUserId, "imageTextGeneration", item.requestId)
    return Response.json({ item: publicImageTextItem(item), job }, { headers: NO_STORE_HEADERS })
  } catch (error) { return imageTextFailure(error) }
}

export async function PATCH(req: Request, context: Context) {
  const auth = await requireUserId(); if (!auth.ok) return auth.response
  try {
    const { itemId } = await context.params
    const body = await readImageTextBody(req)
    const { item: authorizedItem, access } = await requireImageTextAccess(itemId, auth.userId, body.action === "retry" ? "execute" : "edit")
    const item = await reconcileImageTextItem(authorizedItem)
    if (body.action === undefined) {
      const saved = await saveEditedImageText(item, imageTextVersion(body.version), body.document)
      return Response.json({ item: publicImageTextItem(saved) }, { headers: NO_STORE_HEADERS })
    }
    if (body.action !== "cancel" && body.action !== "retry") throw new ImageTextError("图文操作无效")
    const release = await imageTextLock(itemId, "request", 120)
    try {
      const current = await getImageTextItem(itemId)
      if (!current) throw new ImageTextError("图文不存在", 404)
      const job = await getBackgroundJobByRequest(current.createdByUserId, "imageTextGeneration", current.requestId)
      if (body.action === "cancel") {
        const stopped = job && ["queued", "running"].includes(job.status)
          ? await cancelBackgroundJob(job.id, current.createdByUserId) : job
        for (const task of current.imageTasks.filter(t => t.status === "queued" || t.status === "running")) {
          const actor = current.imageActors[task.requestId]
          if (!actor) continue
          const imageJob = await getBackgroundJobByRequest(actor.userId, "imageTextImage", task.requestId)
          if (imageJob) await cancelBackgroundJob(imageJob.id, actor.userId)
        }
        let saved = await reconcileImageTextItem((await getImageTextItem(itemId)) || current)
        if (!stopped && ["queued", "running"].includes(saved.status)) {
          saved = await patchImageTextItem(itemId, () => ({ status: "cancelled", stage: undefined, error: "任务已停止" }))
        }
        return Response.json({ item: publicImageTextItem(saved), job: stopped }, { headers: NO_STORE_HEADERS })
      }
      if (job?.status === "succeeded") {
        if (!current.document) throw new ImageTextError("图文内容缺失，请重新创建", 409)
        const saved = await renderEditedImageText(current, current.version, req.signal)
        return Response.json({ item: publicImageTextItem(saved), job }, { headers: NO_STORE_HEADERS })
      }
      const requestId = validImageTextRequestId(body.requestId)
      if (job && ["queued", "running"].includes(job.status)) {
        if (current.requestId !== requestId) throw new ImageTextError("当前图文任务仍在进行，请稍后重试", 409)
        return Response.json({ item: publicImageTextItem(current), job }, { status: 202, headers: NO_STORE_HEADERS })
      }
      if (current.requestId === requestId && job) {
        return Response.json({ item: publicImageTextItem(current), job }, { headers: NO_STORE_HEADERS })
      }
      const saved = await patchImageTextItem(itemId, () => ({ requestId, createdByUserId: access.actorUserId,
        billingUserId: access.billingUserId, status: "queued", stage: current.document ? "等待继续制作图片" : "等待重新生成", error: undefined }))
      const restore = () => patchImageTextItem(itemId, latest => latest.requestId !== requestId ? {} : {
        requestId: current.requestId, createdByUserId: current.createdByUserId, billingUserId: current.billingUserId,
        status: current.status, stage: current.stage, error: current.error,
      })
      try {
        const created = await createBackgroundJob({ kind: "imageTextGeneration", clientId: current.clientId, requestId,
          ownerUserId: access.actorUserId, billingUserId: access.billingUserId, runtimeUserId: access.billingUserId,
          workspaceOwnerUserId: access.dataOwnerUserId, teamId: current.teamId, payload: { itemId, requestId } })
        if (!created.ok) { await restore(); return created.response }
        return Response.json({ item: publicImageTextItem((await getImageTextItem(itemId)) || saved), job: created.job }, {
          status: created.reused ? 200 : 202, headers: NO_STORE_HEADERS,
        })
      } catch (error) { await restore(); throw error }
    } finally { await release() }
  } catch (error) { return imageTextFailure(error) }
}
