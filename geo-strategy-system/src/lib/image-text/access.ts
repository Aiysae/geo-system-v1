import "server-only"
import { requireOperationAccess } from "@/lib/team-access"
import type { TeamPermissionAction } from "@/lib/team-permissions"
import { getBackgroundJobByRequest } from "@/lib/background-jobs"
import { getImageTextItem, patchImageTextItem, type StoredImageTextItem } from "./store"
import { ImageTextValidationError } from "./document"

export class ImageTextError extends Error {
  constructor(message: string, readonly status = 400) { super(message); this.name = "ImageTextError" }
}
export const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" }
export function imageTextFailure(error: unknown) {
  const message = error instanceof Error ? error.message : "图文处理失败，请稍后重试"
  const status = error instanceof ImageTextError ? error.status : error instanceof ImageTextValidationError ? 400
    : error instanceof Error && (error.name.startsWith("TEAM_") || error.name.startsWith("CLIENT_") || /无权|权限|只读/.test(message)) ? 403 : 500
  return Response.json({ error: message }, { status, headers: NO_STORE_HEADERS })
}
export async function requireImageTextAccess(itemId: string, userId: string, action: TeamPermissionAction) {
  const item = await getImageTextItem(itemId)
  if (!item) throw new ImageTextError("图文不存在或无权访问", 404)
  const access = await requireOperationAccess({ userId, clientId: item.clientId, teamId: item.teamId, module: "article", action })
  if (access.dataOwnerUserId !== item.dataOwnerUserId) throw new ImageTextError("图文不存在或无权访问", 404)
  return { item, access }
}
export function validImageTextRequestId(raw: unknown): string {
  const value = String(raw || "").trim()
  if (!/^[A-Za-z0-9_-]{16,120}$/.test(value)) throw new ImageTextError("请求编号无效，请重新打开图文页面")
  return value
}
export async function reconcileImageTextItem(item: StoredImageTextItem) {
  if (item.status === "queued" || item.status === "running") {
    const job = await getBackgroundJobByRequest(item.createdByUserId, "imageTextGeneration", item.requestId)
    if (job && ["failed", "cancelled"].includes(job.status)) {
      item = await patchImageTextItem(item.id, current => ({
        status: job.status === "cancelled" ? "cancelled" : "failed", stage: undefined,
        error: job.error || "任务已停止，生成积分已退回", document: current.document,
      }))
    }
  }
  for (const task of item.imageTasks.filter(t => t.status === "queued" || t.status === "running")) {
    const actor = item.imageActors[task.requestId]
    if (!actor) continue
    const job = await getBackgroundJobByRequest(actor.userId, "imageTextImage", task.requestId)
    if (job && ["failed", "cancelled"].includes(job.status)) {
      item = await patchImageTextItem(item.id, current => ({ imageTasks: current.imageTasks.map(t => t.requestId === task.requestId
        ? { ...t, status: job.status === "cancelled" ? "cancelled" : "failed", error: job.error || "配图失败，积分已退回" } : t) }))
    }
  }
  return item
}
