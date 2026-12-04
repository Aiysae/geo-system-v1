import { getCurrentUser, getUserById } from "@/lib/auth"
import { isAdminUser } from "@/lib/admin"
import { getClientAccountLink } from "@/lib/client-accounts"
import { listPremiumActivationBrands } from "@/lib/premium/activation-brands"
import { activatePremiumSubscription, PremiumStoreError } from "@/lib/premium/store"

export const runtime = "nodejs"

function fail(message: string, status: number) {
  return Response.json({ error: message }, { status })
}

// The date in the signed supplement includes that entire Shanghai business day.
function endExclusive(value: unknown): string | null {
  if (value == null || value === "") return null
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d$/.test(value)) throw new RangeError()
  const midnightUtc = new Date(value + "T00:00:00.000Z")
  if (!Number.isFinite(midnightUtc.getTime()) || midnightUtc.toISOString().slice(0, 10) !== value) {
    throw new RangeError()
  }
  return new Date(midnightUtc.getTime() + 16 * 60 * 60 * 1000).toISOString()
}

export async function POST(request: Request) {
  const admin = await getCurrentUser()
  if (!admin) return fail("请先登录", 401)
  if (!isAdminUser(admin)) return fail("需要管理员权限", 403)
  if (!request.headers.get("content-type")?.split(";")[0].trim().toLowerCase().match(/^application\/json$/)) {
    return fail("请使用 JSON 提交开通记录", 415)
  }
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== "object" || Array.isArray(body)) return fail("请求格式错误", 400)
  const { ownerUserId, clientId, contractRef, paymentReference, termsVersion, paidCents } = body
  const activationKind = body.activationKind ?? "paid-contract"
  const contextUserId = body.contextUserId ?? ownerUserId
  if ([ownerUserId, clientId, contextUserId].some(v => typeof v !== "string" || !v.trim() || v.length > 160)) {
    return fail("请选择有效的品牌所属账号与品牌", 400)
  }
  if (!["internal", "paid-contract"].includes(activationKind)) return fail("请选择开通方式", 400)
  const internal = activationKind === "internal"
  if (body.confirmed !== true) return fail("请确认开通信息", 400)
  if (internal) {
    if (paidCents !== 0 || contractRef != null || paymentReference != null
      || (termsVersion != null && termsVersion !== "internal")) return fail("内部开通金额应为0，且不登记合同或到账流水", 400)
    if (typeof body.activationNote !== "string" || !body.activationNote.trim() || body.activationNote.length > 500
      || typeof body.requestId !== "string" || !body.requestId.trim() || body.requestId.length > 160) return fail("请填写内部开通用途", 400)
  } else {
    if ([contractRef, paymentReference].some(v => typeof v !== "string" || !v.trim() || v.length > 160)) return fail("请填写合同编号与到账流水号", 400)
    if (paidCents !== 930000) return fail("需核实合同款 ¥9,300 已全额到账", 400)
    if (termsVersion !== "signed-9300" && termsVersion !== "signed-supplement") return fail("请选择签约版本", 400)
    if (body.activationNote != null || body.requestId != null) return fail("付费合同开通请使用合同与到账流水", 400)
  }
  let expiresAt: string | null
  try {
    expiresAt = endExclusive(body.expiresOn)
  } catch {
    return fail("服务截止日期无效", 400)
  }
  if (!internal && termsVersion === "signed-9300" && expiresAt !== null) return fail("原合同未约定服务截止日期", 400)
  try {
    const [account, owner] = await Promise.all([getUserById(contextUserId), getUserById(ownerUserId)])
    if (!account || account.status !== "active" || account.managedByUserId || await getClientAccountLink(account.id)) {
      return fail("请选择有效的主账号", 400)
    }
    if (!owner || owner.status !== "active") return fail("品牌所属账号无效", 400)
    const brands = await listPremiumActivationBrands(account)
    const brand = brands.find(item => item.ownerUserId === ownerUserId && item.id === clientId)
    if (!brand) return fail("该客户不属于当前账号可开通的自有或团队共享客户", 404)
    const common = { scope: { ownerUserId: brand.ownerUserId, clientId: brand.id }, verifiedByUserId: admin.id, expiresAt }
    const subscription = await activatePremiumSubscription(internal ? {
      ...common, activationKind: "internal", termsVersion: "internal", paidCents: 0,
      activationNote: body.activationNote.trim(), requestId: body.requestId.trim(),
    } : {
      ...common, activationKind: "paid-contract", contractRef: contractRef.trim(),
      paymentReference: paymentReference.trim(), termsVersion, paidCents,
    })
    return Response.json({ subscription }, { headers: { "Cache-Control": "private, no-store" } })
  } catch (error) {
    if (error instanceof PremiumStoreError) return Response.json({ code: error.code, error: error.message }, { status: error.status })
    console.error("[premium] activation failed", error instanceof Error ? error.name : "unknown")
    return fail("开通暂未确认，请保留原开通信息重试", 503)
  }
}
