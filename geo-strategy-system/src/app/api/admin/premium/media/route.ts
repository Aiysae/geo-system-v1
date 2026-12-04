import { getCurrentUser } from "@/lib/auth"
import { isAdminUser } from "@/lib/admin"
import { mediaFailure, mediaJson } from "@/lib/premium-media/http"
import { acceptMediaOrder, addMediaChannel, getMediaInbox, getMediaOrder, listMediaOrders, listMediaChannels, recordMediaReceipt, MediaError } from "@/lib/premium-media/store"
export const runtime = "nodejs"

export async function GET(request: Request) {
  if (!isAdminUser(await getCurrentUser())) return mediaJson({error:"需要管理员权限"},403)
  try {
    const query = new URL(request.url).searchParams
    if (query.get("inbox") === "1") return mediaJson(await getMediaInbox())
    const id = query.get("order")
    if (id) return mediaJson({order:await getMediaOrder({admin:true},id)})
    const [orders,channels] = await Promise.all([listMediaOrders({admin:true},query.get("before") ?? undefined,query.get("view") === "pending"),listMediaChannels()])
    return mediaJson({orders,channels})
  } catch (error) { return mediaFailure(error) }
}

export async function POST(request: Request) {
  const admin = await getCurrentUser()
  if (!admin || !isAdminUser(admin)) return mediaJson({error:"需要管理员权限"},403)
  try {
    if (!request.headers.get("content-type")?.startsWith("application/json")) throw new MediaError("需要 JSON 请求",415)
    const body = await request.json().catch(() => null)
    if (body?.action === "channel") return mediaJson({channel:await addMediaChannel(body,admin.id)})
    if (body?.action === "accept") return mediaJson(await acceptMediaOrder(body.orderId,admin.id))
    if (body?.action !== "receipts" || !Array.isArray(body.rows) || !body.rows.length || body.rows.length>100) {
      throw new MediaError("每批可登记 1–100 项回执")
    }
    const results = []
    for (const row of body.rows) {
      try {
        if (!row || typeof row !== "object") throw new MediaError("回执格式无效")
        results.push({ok:true,...await recordMediaReceipt(row,admin.id)})
      } catch (error) {
        if (!(error instanceof MediaError)) throw error
        results.push({ok:false,id:row?.itemId ?? null,error:error.message})
      }
    }
    return mediaJson({results})
  } catch (error) { return mediaFailure(error) }
}
