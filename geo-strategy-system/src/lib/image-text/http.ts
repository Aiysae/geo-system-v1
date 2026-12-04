import "server-only"
import { getInternalApiUserId } from "@/lib/internal-api"
import { ImageTextError } from "./access"
import { getImageTextItem } from "./store"

export async function readImageTextBody(request: Request): Promise<Record<string, unknown>> {
  if (Number(request.headers.get("content-length") || 0) > 250_000) throw new ImageTextError("提交内容过大", 413)
  const text = await request.text()
  if (Buffer.byteLength(text) > 250_000) throw new ImageTextError("提交内容过大", 413)
  try {
    const body = JSON.parse(text)
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error()
    return body
  } catch { throw new ImageTextError("请求格式有误") }
}
export async function requireImageTextJob(request: Request, body: Record<string, unknown>, image = false) {
  const userId = getInternalApiUserId(request, "background-job")
  const item = await getImageTextItem(String(body.itemId || ""))
  const context = body.imageTextJob as Record<string, unknown> | undefined
  const requestId = String(image ? body.imageRequestId || "" : body.requestId || "")
  const actor = image ? item?.imageActors[requestId] : item ? { userId: item.createdByUserId, billingUserId: item.billingUserId } : undefined
  if (!userId || !item || !context || !actor || userId !== actor.billingUserId
    || context.ownerUserId !== actor.userId || context.clientId !== item.clientId
    || context.workspaceOwnerUserId !== item.dataOwnerUserId || context.teamId !== item.teamId
    || context.requestId !== requestId || (!image && item.requestId !== requestId)
    || (image && !item.imageTasks.some(task => task.requestId === requestId))) {
    throw new ImageTextError("图文任务身份不匹配", 403)
  }
  return { item, requestId }
}
