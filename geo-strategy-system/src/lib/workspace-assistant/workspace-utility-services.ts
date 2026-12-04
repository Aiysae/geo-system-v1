import "server-only"
import { createHash, randomUUID } from "node:crypto"
import { NextRequest } from "next/server"
import { encodeClientAccessRef } from "@/lib/client-access-catalog"
import type { ManagedServiceIntake, ManagedServiceOrder } from "@/lib/managed-services"
import type { ReportBrandingSettings } from "@/types"
import type { AssistantScope } from "./store"
import type { AssistantLink } from "./types"
import { checkedJson, utilityRequest, type UtilityChange } from "./workspace-utility-teams"

type Result = { text: string; links?: AssistantLink[] } | { change: UtilityChange }
const clients = "/client-accounts"
const view = (text: string, label?: string, href?: string): Result => ({ text, links: label && href ? [{ label, href }] : undefined })
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex")
const clean = (text: string) => text.trim().replace(/^[“《「]|[”》」。]$/gu,"")
const statuses = { pending_payment:"待付款", paid:"已付款", provisioning:"正在创建项目", awaiting_intake:"待提交资料", intake_submitted:"资料已提交", active:"执行中", paused:"已暂停", completed:"已完成", canceled:"已取消", provisioning_failed:"待人工处理" }
const fields: Record<string,keyof ManagedServiceIntake> = { 品牌名称:"subjectName",公司名称:"subjectName",个人姓名:"subjectName",项目名称:"projectName",行业:"industry",地区:"region",官网:"website",品牌别名:"aliases",平台链接:"platformLinks",核心产品:"coreOffer",优势:"advantages",竞品:"competitors",目标:"goals",禁用表述:"prohibitedClaims",联系人:"contactName",电话:"contactPhone",微信:"contactWechat",开始日期:"preferredStartDate",备注:"notes" }

async function branding(clientId: string, teamId?: string) {
  const { GET } = await import("@/app/api/reports/branding/route")
  const q = new URLSearchParams({ clientId })
  if (teamId) q.set("teamId",teamId)
  return checkedJson<{ branding: ReportBrandingSettings; access: { canUseCustomBranding: boolean } }>(await GET(new NextRequest("http://localhost/api/reports/branding?" + q)))
}
async function accountList(ref?: string) {
  const { GET } = await import("@/app/api/client-accounts/route")
  type Account = {userId:string; name:string; email:string; clientName:string; status:string; creditBalance:number; penetrationResultDetail:string; permissionKeys:string[]; updatedAt:string}
  return checkedJson<{ accounts: Account[]; detachedAccounts: (Account & {canRestore:boolean})[]; used:number; limit:number; canTransferCredits:boolean }>(
    await GET(new NextRequest("http://localhost/api/client-accounts" + (ref ? "?" + new URLSearchParams({clientRef:ref}) : ""))))
}
export async function serviceUtility(scope: AssistantScope, text: string, how: boolean): Promise<Result | undefined> {
  if (/报告(?:的)?出品方|白标(?:报告)?(?:设置|公司|出品方)|报告白标/u.test(text)) {
    if (!scope.clientId) return view("请先选择要核对报告设置的企业。")
    const { branding: current, access } = await branding(scope.clientId,scope.teamId)
    const reset = /恢复默认|恢复.{0,8}势途|改回默认|使用默认/u.test(text)
    const company = /(?:出品方|白标公司)(?:名称)?(?:改成|设为|改为|设置为|换成)\s*[：:]?\s*([^，,；;\n。]{1,120})/u.exec(text)?.[1]
    if ((company || reset) && !how) {
      if (!reset && !access.canUseCustomBranding) return view("此账户尚未解锁白标报告。充值套餐到账后可以设置自定义出品方。","查看账户权益","/account?tab=commerce")
      const website = /官网[：:\s]+(https?:\/\/[^，；;\s]+)/iu.exec(text)?.[1]
      return {change:{kind:"branding",label:"将这个结算账户后续报告的出品方" + (reset ? "恢复为势途默认设置" : "改为“" + clean(company!) + "”" + (website ? "，官网为 " + website : "")),body:{
        clientId:scope.clientId,teamId:scope.teamId,original:sha(current),reset,company:company && clean(company),website
      }}}
    }
    return view("当前报告出品方为“" + current.companyName + "”" + (current.website ? "，官网 " + current.website : "") + "。可用“将报告出品方改为《公司名称》”修改本结算账户的出品方。")
  }
  if (/代运营/.test(text) && /套餐|进度|资料|订单|项目|购买|付款/u.test(text) && !/创建.*运营轮次/.test(text)) {
    if (/购买|付款|开通/.test(text)) return view("请在官方代运营页选定套餐并完成付款。到账后可在这里查看项目或提交资料。","选择代运营套餐","/account/services")
    const { listManagedServiceOrdersForUser } = await import("@/lib/managed-services")
    const orders = await listManagedServiceOrdersForUser(scope.userId)
    if (!orders.length) return view("你的账户还没有代运营订单。","查看代运营服务","/account/services")
    if (/提交|更新资料|修改资料/.test(text) && !how) {
      const named = orders.filter(o => text.includes(o.id) || (!!o.intake?.projectName && text.includes(o.intake.projectName)))
      const options = named.length ? named : orders
      if (options.length !== 1) return view("请在指令中写出要提交资料的订单号。\n" + options.map(o => o.id + " · " + o.planName + " · " + statuses[o.status]).join("\n"))
      const o = options[0]
      if (!o.paidAt || !o.workspaceClientId) return view("当前订单" + statuses[o.status] + "，付款到账且项目创建后可提交资料。","查看项目","/account/services/" + encodeURIComponent(o.id))
      const patch: Record<string,unknown> = {}
      const details: string[] = []
      const labels = new RegExp("(?:^|[\\s，,；;。])(" + Object.keys(fields).join("|") + ")[：:]\\s*([^，,；;。\\n]+)","gu")
      for (const m of text.matchAll(labels)) {
        const key = fields[m[1]]
        const value = clean(m[2])
        patch[key] = ["aliases","platformLinks"].includes(key) ? value.split("、").map(s=>s.trim()) : value
        if (m[1] === "个人姓名") patch.subjectType = "person"
        details.push(m[1] + "：" + value)
      }
      if (!details.length || !(patch.subjectName || o.intake?.subjectName)) return view("请在同一句中写出订单号和资料，如“提交代运营资料，品牌名称：某公司，核心产品：工业泵，目标：获取采购询盘”。")
      return {change:{kind:"intake",label:"为代运营订单 " + o.id + " 提交资料：" + details.join("，"),body:{orderId:o.id,original:sha(o.intake || null),patch}}}
    }
    return {text:orders.slice(0,12).map(o=>(o.intake?.projectName || o.planName) + " · " + statuses[o.status] + " · " + o.id).join("\n"),
      links:orders.slice(0,6).map(o=>({label:"查看" + (o.intake?.projectName || o.planName),href:"/account/services/" + encodeURIComponent(o.id)}))}
  }
  if (!/客户(?:专属|子)?账号|客户子账户|客户专属账户/u.test(text)) return
  if (/创建|新建|开通(?:客户(?:子|专属)?账号)|密码/.test(text)) return view("请在客户账号页选择企业和接收邮箱。创建或重置后的临时密码只在该页展示一次，交付给客户后由本人登录修改。","管理客户账号",clients)
  const ref = scope.clientId ? encodeClientAccessRef({sourceType:scope.teamId ? "team" : "personal",dataOwnerUserId:scope.ownerId,clientId:scope.clientId,teamId:scope.teamId}) : undefined
  const data = await accountList(ref)
  const mode = /撤销授权|解除(?:绑定|关联)|解绑/.test(text) ? "detach" : /恢复授权|恢复绑定/.test(text) ? "restore" : /暂停|停用|禁用|冻结/.test(text) ? "suspended" : /恢复|启用|解冻/.test(text) ? "active" : undefined
  const permissions = /权限|自主检测|完整报告|数据概览/u.test(text) && /启用|开启|关闭|允许|禁止|开通|设为|改为|改成|仅看|只看/u.test(text)
  const transfer = /分配|转入|划拨|转给|拨给/u.test(text) && /积分/u.test(text)
  if (!(mode || transfer || permissions) || how) return view("客户账号名额已用 " + data.used + "/" + data.limit + "。" + (data.accounts.length ? "\n" + data.accounts.map(a=>a.clientName + " · " + a.email + " · " + (a.status === "active" ? "有效" : "停用") + " · " + a.creditBalance + " 积分").join("\n") : "当前范围暂无客户账号。") +
    (data.detachedAccounts.length ? "\n可查看的已解绑账号：" + data.detachedAccounts.map(a=>a.email).join("、") : ""),"管理客户账号",clients)
  const accounts = mode === "restore" ? data.detachedAccounts : data.accounts
  const address = text.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/iu)?.[0].toLowerCase()
  const matches = address ? accounts.filter(a=>a.email.toLowerCase() === address) : accounts.filter(a=>text.includes(a.clientName) || a.name && text.includes(a.name))
  const selected = matches.length || address ? matches : /当前|这个|该客户/.test(text) && scope.clientId ? accounts : []
  if (selected.length !== 1) return view("请写出具体客户账号的邮箱以核对对象。" + (accounts.length ? "\n" + accounts.map(a=>a.email).join("、") : "当前范围没有可操作的账号。"))
  const target = selected[0]
  if (permissions) {
    const flags = new Set(target.permissionKeys)
    const enabled = !/关闭|禁止|收回|禁用/.test(text)
    const toggles: string[] = []
    const adjust = (key:string,on:boolean) => { if (on) flags.add(key); else flags.delete(key) }
    if (/自主检测/.test(text)) {
      adjust("penetration.execute",enabled); adjust("penetration.edit",enabled)
      if (enabled) adjust("penetration.view",true)
      toggles.push((enabled ? "允许" : "关闭")+"自主检测")
    }
    if (/反馈|交付结果/.test(text)) { adjust("feedback.view",enabled);toggles.push((enabled ? "允许" : "关闭")+"查看反馈") }
    if (/查看检测|检测查看/.test(text)) {
      adjust("penetration.view",enabled)
      if (!enabled) {adjust("penetration.execute",false);adjust("penetration.edit",false)}
      toggles.push((enabled ? "允许" : "关闭")+"查看检测结果")
    }
    const detail = /概览|摘要/u.test(text) ? "summary" : /完整报告/u.test(text) ? "full" : target.penetrationResultDetail
    if (detail !== target.penetrationResultDetail) toggles.push("报告范围改为"+(detail==="full"?"完整报告":"数据概览"))
    if (!toggles.length) return view("可分别设置自主检测、查看反馈、查看检测结果，或将检测报告改为数据概览或完整报告。")
    if (/关闭|禁止|禁用/.test(text) && /开启|允许|启用/.test(text)) return view("请分两条指令分别说明要关闭和开启的权限。")
    return {change:{kind:"clientStatus",label:"为 " + target.email + " " + toggles.join("，"),userId:target.userId,body:{
      action:"permissions",permissionKeys:[...flags],penetrationResultDetail:detail,ref:ref||"",original:sha([target.permissionKeys.slice().sort(),target.penetrationResultDetail])
    }}}
  }
  if (transfer) {
    if (!data.canTransferCredits) return view("只有该客户账号所属的主账号可以分配积分。")
    const amount = /(?:分配|划拨|转入|转给|拨给)?\s*([1-9]\d*)\s*(?:个)?积分/u.exec(text)?.[1]
    if (!amount || !Number.isSafeInteger(Number(amount))) return view("请给出要从主账号分配的正整数积分和客户账号邮箱。")
    return {change:{kind:"clientTransfer",label:"从你的主账号向 " + target.email + " 分配 " + amount + " 积分",userId:target.userId,body:{operationId:randomUUID(),amount:Number(amount)}}}
  }
  const action = mode === "detach" || mode === "restore" ? mode : "status"
  return {change:{kind:"clientStatus",label:({active:"启用",suspended:"停用",restore:"恢复授权给",detach:"解除授权给"} as const)[mode!] + "客户账号 " + target.email,userId:target.userId,body:{action,status:mode}}}
}
export async function executeServiceChange(change: UtilityChange) {
  const b = change.body
  if (change.kind === "branding") {
    const { PUT } = await import("@/app/api/reports/branding/route")
    const { branding: current } = await branding(String(b.clientId),b.teamId as string | undefined)
    if (sha(current) !== b.original) throw new Error("报告出品方设置已变化，请重新核对。")
    return checkedJson(await PUT(utilityRequest("PUT",{clientId:b.clientId,teamId:b.teamId,branding:b.reset ? {mode:"shitu"} : {
      ...current,mode:"custom",companyName:b.company,website:b.website ?? (current.mode === "custom" ? current.website : "")}})))
  }
  if (change.kind === "intake") {
    const orderId=String(b.orderId)
    const ctx = {params:Promise.resolve({orderId})}
    const { GET } = await import("@/app/api/managed-services/[orderId]/route")
    const { order } = await checkedJson<{order:ManagedServiceOrder}>(await GET(utilityRequest("GET"),ctx))
    if (sha(order.intake || null) !== b.original) throw new Error("订单资料已经变化，请重新核对后提交。")
    const { POST } = await import("@/app/api/managed-services/[orderId]/intake/route")
    return checkedJson(await POST(utilityRequest("POST",{...order.intake,...b.patch as Record<string,unknown>}),ctx))
  }
  const ctx = {params:Promise.resolve({userId:change.userId!})}
  if (change.kind === "clientTransfer") {
    const {POST} = await import("@/app/api/client-accounts/[userId]/credits/route")
    return checkedJson(await POST(utilityRequest("POST",b),ctx))
  }
  if (b.action === "permissions") {
    const current = (await accountList(String(b.ref))).accounts.find(a=>a.userId === change.userId)
    if (!current || sha([current.permissionKeys.slice().sort(),current.penetrationResultDetail]) !== b.original) throw new Error("该客户账号的授权已变化，请重新核对。")
  }
  const route = await import("@/app/api/client-accounts/[userId]/route")
  return checkedJson(b.action === "detach" ? await route.DELETE(utilityRequest("DELETE"),ctx) : await route.PATCH(utilityRequest("PATCH",b),ctx))
}
