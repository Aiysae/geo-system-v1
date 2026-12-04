import "server-only"
import { randomUUID } from "node:crypto"
import { runWithAgentActor } from "@/lib/agent/actor-context"
import { getCurrentUser } from "@/lib/auth"
import { membershipTierLabel } from "@/lib/membership-catalog"
import { buildPublishingWorkspaceUrl } from "@/lib/premium/workspace-navigation"
import type { MembershipSnapshot } from "@/types"
import type { UserNotificationSnapshot } from "@/lib/admin-payment-request-types"
import { filePurpose, portraitName } from "./file-purpose"
import { answer, replyingToQuote } from "./plans"
import type { AssistantState } from "./store"
import type { AssistantLink } from "./types"
import { checkedJson, executeTeamChange, teamUtility, utilityRequest, type UtilityChange } from "./workspace-utility-teams"

type Pending = { quote: string; change: UtilityChange } | { quote: string; initial: string; choices: { id: string; name: string }[] }
type UtilityState = AssistantState & { utility?: Pending }
const personal = "个人账户"
const teamSettings = "/account?tab=teams"
const accountSettings = "/account?tab=settings"
const commerce = "/account?tab=commerce"
const link = (label: string, href: string) => ({ label, href })
const date = (unix: number) => new Date(unix).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" })
const contentRequest = /(?:写|起草|生成|改写|撰写|制作).{0,18}(?:文章|图文|方案|文案|稿件|演讲稿|PPT|报告)/iu
const question = /怎么|怎样|如何|能否|可否|是否|如果|假如|可以.{0,20}吗|[吗么][？?。]?$/u
const noChange = /别|不要|不需要|先不|不用|暂不|取消操作/u
const confirm = /^确认(?:本次|这项)?(?:账户|团队|账号)操作[。！!]?$/u
type CreditView = { credits: number; permanentCredits: number; monthlyCredits: number; unlimited: boolean; membership: MembershipSnapshot }

function say(state: UtilityState, text: string, links?: AssistantLink[]) {
  answer(state, text, links?.length ? { links } : undefined)
  return true
}
function offer(state: UtilityState, change: UtilityChange) {
  const phrase = change.teamId || change.kind === "teamCreate" ? "确认团队操作" : "确认账户操作"
  say(state, "请核对后回复“" + phrase + "”以" + change.label + "。")
  state.utility = { quote: state.messages.at(-1)!.id, change }
  return true
}
async function execute(change: UtilityChange) {
  if (change.kind === "name") {
    const { PATCH } = await import("@/app/api/account/profile/route")
    await checkedJson(await PATCH(utilityRequest("PATCH", change.body)))
  } else if (change.kind === "reminder") {
    const { PATCH } = await import("@/app/api/account/notification-settings/route")
    await checkedJson(await PATCH(utilityRequest("PATCH", change.body)))
  } else if (change.kind === "read") {
    const { POST } = await import("@/app/api/notifications/route")
    await checkedJson(await POST(utilityRequest("POST", change.body)))
  } else if (change.kind === "revokeToken") {
    const { DELETE } = await import("@/app/api/account/agents/[tokenId]/route")
    await checkedJson(await DELETE(utilityRequest("DELETE"),{params:Promise.resolve({tokenId:String(change.body.tokenId)})}))
  } else if (change.kind === "branding" || change.kind === "intake" || change.kind === "clientStatus" || change.kind === "clientTransfer") {
    const { executeServiceChange } = await import("./workspace-utility-services")
    await executeServiceChange(change)
  } else {
    const result = await executeTeamChange(change)
    if (change.kind === "invite" && (result as { emailSent?: boolean })?.emailSent === false) return "邀请已创建，邀请邮件发送失败。请到团队管理核对待接受的邀请。"
  }
  return "已完成：" + change.label + "。"
}

async function respond(state: UtilityState, rawText: string, replyTo?: string) {
  let text = rawText.trim()
  const scope = state.scope
  const pending = state.utility
  const fresh = pending && replyingToQuote(state, pending.quote) && replyTo === pending.quote
  if (confirm.test(text)) {
    if (!pending || !("change" in pending) || !fresh) {
      delete state.utility
      return say(state, "这条确认已经失效。请再说一次要办理的事项，我会重新核对。")
    }
    if ((pending.change.teamId || pending.change.kind === "teamCreate" ? !text.includes("团队") : text.includes("团队"))) {
      return offer(state, pending.change)
    }
    delete state.utility
    return say(state, await execute(pending.change))
  }
  if (pending && fresh && /^(?:算了|取消|先不办|取消(?:账户|团队)操作)[。！!]?$/u.test(text)) {
    delete state.utility
    return say(state, "已取消刚才的操作。")
  }
  let selectedTeam: string | undefined
  if (pending && "choices" in pending && fresh) {
    const ordinal = /^(?:选|选择)?(?:第)?\s*(\d+)\s*(?:个|项)?[。]?$/u.exec(text)
    const matches = ordinal ? pending.choices.slice(+ordinal[1] - 1, +ordinal[1]) : pending.choices.filter(c => c.name === text)
    if (matches.length === 1) { selectedTeam = matches[0].id; text = pending.initial }
  }
  if (pending) delete state.utility
  const intent = text.replace(/[《“「][^》”」]+[》”」]/gu, "").trim()
  if (contentRequest.test(intent) || noChange.test(intent)) return false
  const how = question.test(intent)
  const help = (message: string, label: string, href: string) => say(state, message, [link(label, href)])
  if (/团队/.test(intent) && how && /归档|创建|新建|共享|邀请|移除|修改|重命名|授权/.test(intent)) {
    return help("你可以告诉我团队名称、要做的事，以及涉及成员的邮箱。我会列出具体变更供你确认。", "查看团队", teamSettings)
  }
  const teams = await teamUtility(scope, text, selectedTeam)
  if (teams) {
    if ("text" in teams) return say(state, teams.text)
    if ("change" in teams) return offer(state, teams.change)
    say(state, "请选择团队，回复编号或完整名称。\n" + teams.choose.map((c,i) => (i+1) + ". " + c.name).join("\n"))
    state.utility = { quote: state.messages.at(-1)!.id, initial: text, choices: teams.choose }
    return true
  }
  if (/提醒(?:设置|偏好)|(?:邮件|站内|站内信|行动)(?:通知|提醒)/u.test(intent)) {
    const toggle = /关闭|停用|禁用|开启|启用|打开|关掉|关了/u.test(intent)
    if (!how && toggle) {
      const on = !/关闭|停用|禁用|关掉|关了/u.test(intent)
      const channels = [(/邮件|全部|所有/.test(intent) ? "emailEnabled" : ""), (/站内|全部|所有/.test(intent) ? "inAppEnabled" : "")].filter(Boolean)
      if (!channels.length) return say(state, "请指定邮件提醒或站内提醒。")
      if (/关闭|停用|关掉/.test(intent) && /开启|启用|打开/.test(intent)) return say(state, "请分别告诉我要开启和关闭哪一种提醒。")
      return offer(state, { kind: "reminder", label: (on ? "开启" : "关闭") + channels.map(c => c === "emailEnabled" ? "邮件提醒" : "站内提醒").join("和"),
        body: Object.fromEntries(channels.map(c => [c,on])) })
    }
    const { GET } = await import("@/app/api/account/notification-settings/route")
    const { settings } = await checkedJson<{ settings: { emailEnabled: boolean; inAppEnabled: boolean } }>(await GET())
    return say(state, "你的邮件提醒已" + (settings.emailEnabled ? "开启" : "关闭") + "，站内提醒已" + (settings.inAppEnabled ? "开启" : "关闭") + "。")
  }
  if (/(?:未读(?:通知|消息)|站内消息|我的通知|通知中心|通知.{0,7}标(?:记)?(?:为)?已读|标(?:记)?(?:为)?已读.{0,7}通知)/u.test(intent)) {
    const { GET } = await import("@/app/api/notifications/route")
    const snapshot = await checkedJson<UserNotificationSnapshot>(await GET())
    const unread = snapshot.notifications.filter(n => !n.readAt)
    if (!how && /已读/.test(intent)) {
      if (!unread.length) return say(state, "目前没有未读通知。")
      if (!/全部|所有|全部标|都标/.test(intent)) return say(state, "如需将当前未读通知全部标为已读，请说“将所有通知标为已读”。")
      return offer(state, { kind: "read", label: "将当前列出的 " + unread.length + " 条通知标为已读", body: { ids: unread.map(n => n.id) } })
    }
    const notes = /未读/.test(intent) ? unread : snapshot.notifications
    return say(state, "你有 " + snapshot.unreadCount + " 条未读通知。" + (notes.length ? "\n" + notes.slice(0,10).map(n => date(n.createdAt) + " · " + n.title + "：" + n.body).join("\n") : ""))
  }
  if (/(?:个人|我的|账户|账号)(?:显示名称|昵称|姓名|名字|名称)|个人资料|我的账户信息|登录的是谁/u.test(intent)) {
    const name = /(?:昵称|姓名|名字|名称)(?:修改为|改成|改为|设为|设置为|叫)[：:\s《“「]*([^》”」。！!？?]{1,80})/u.exec(text)?.[1]?.trim()
    if (name && !how) return offer(state, { kind: "name", label: "将你的账户名称改为“" + name + "”", body: { name } })
    const user = await getCurrentUser()
    return say(state, user ? "当前登录账户为" + user.name + "，邮箱为 " + user.email + "。" : "当前登录已失效。")
  }
  if (/(?:积分|余额)(?:明细|流水|使用记录|收支|消费记录)|扣费明细/u.test(intent) && !/品牌|高级|客户账号/.test(intent)) {
    const { listCreditLedgerForUser } = await import("@/lib/credit-ledger")
    const rows = await listCreditLedgerForUser(scope.userId,10)
    return say(state, rows.length ? personal + "最近的积分记录：\n" + rows.map(v => date(v.createdAt) + " · " + (v.description || v.featureKey || v.type) + " " + (v.delta > 0 ? "+" : "") + v.delta).join("\n") : "你的个人账户暂时没有积分流水。")
  }
  if (/待付款|付款请求|收款通知|支付通知单/.test(intent)) {
    const {listAdminPaymentRequestsForUser} = await import("@/lib/admin-payment-requests")
    const items = (await listAdminPaymentRequestsForUser(scope.userId,80)).filter(r=>!/待付款/.test(intent) || r.status==="pending" && r.expiresAt>Date.now())
    const labels={pending:"待付款",paid:"已付款",credited:"已到账",canceled:"已取消",expired:"已过期"}
    return say(state,items.length ? items.slice(0,10).map(r=>r.title+" · ¥"+(r.priceCents/100).toFixed(2)+" · "+labels[r.status]).join("\n") : "当前没有匹配的付款请求。",
      items.slice(0,10).map(r=>link(r.title,"/account/payment-requests/"+encodeURIComponent(r.id))))
  }
  if (/(?:支付|充值|付款)(?:订单|明细|记录|状态)|我的账单/u.test(intent)) {
    const { listPaymentOrdersForUser } = await import("@/lib/payment-orders")
    const orders = await listPaymentOrdersForUser(scope.userId,10)
    const statuses = { credited:"已到账", paid:"已付款", failed:"失败", canceled:"已取消", pending:"待付款", refunded:"已退款", refunding:"退款中" }
    return say(state, orders.length ? orders.map(o => date(o.createdAt) + " · " + o.packageName + " ¥" + (o.priceCents / 100).toFixed(2) + " · " + statuses[o.status]).join("\n") : "你的账户暂无支付订单。", [link("查看账单", commerce)])
  }
  if (/我的会员|会员等级|会员权益|账户积分|个人积分|积分余额|我(?:还有|剩|有)(?:多少|几个)积分|我的积分/u.test(intent) && !/品牌|高级|客户账号|需要|预计|消耗|充值|转给|转入|分配/.test(intent)) {
    const { GET } = await import("@/app/api/credits/route")
    const v = await checkedJson<CreditView>(await GET())
    return say(state, "你的个人账户为" + membershipTierLabel(v.membership.tier) + "，" + (v.unlimited ? "可使用不限量积分。" : "可用 " + v.credits + " 积分，其中本月 " + v.monthlyCredits + "，永久 " + v.permanentCredits + "。") + "可配置 " + v.membership.clientAccountLimit + " 个客户专属账号。")
  }
  const { serviceUtility } = await import("./workspace-utility-services")
  const service = await serviceUtility(scope, text, how)
  if (service) return "change" in service ? offer(state, service.change) : say(state, service.text, service.links)
  if (/(?:充值|购买积分|付款|支付|开通会员|升级会员)/u.test(intent) && !/媒体|代运营|付费文章|批量|生成|制作/.test(intent))
    return help("请在账户账单中选择套餐和支付方式，由你本人完成付款。到账后可以问我“我的积分还剩多少”或“查看充值记录”。", "充值与账单", commerce)
  if (/密码|登录邮箱|绑定邮箱|更换邮箱|修改邮箱|邮箱验证码/u.test(intent))
    return help("请在账户设置中验证身份并完成修改。密码和验证码只填在验证页面。", "账户安全设置", accountSettings)
  if (/(?:接入密钥|API\s*(?:密钥|Key)|Agent\s*(?:密钥|接入|授权))/iu.test(intent)) {
    const revoke = /撤销|吊销|停用/u.test(intent) && !how
    if (revoke || /查看|列出|有哪些|我的|查询/u.test(intent) && !/创建|新建|撤销|吊销|复制|重置|轮换|明文/u.test(intent)) {
      const { GET } = await import("@/app/api/account/agents/route")
      const v = await checkedJson<{ tokens: { id:string; name: string; status: string }[]; eligibility: { eligible: boolean; reason?: string } }>(await GET())
      if (revoke) {
        const targets=v.tokens.filter(t=>t.status==="active" && (text.includes(t.id) || text.includes(t.name)))
        if (targets.length!==1) return say(state,"请写出要撤销的一把有效密钥的完整名称或编号。\n"+v.tokens.filter(t=>t.status==="active").map(t=>t.name+" · "+t.id).join("\n"))
        return offer(state,{kind:"revokeToken",label:"撤销密钥“"+targets[0].name+"”（"+targets[0].id+"），使用该密钥的程序将失去访问权限",body:{tokenId:targets[0].id}})
      }
      return say(state, v.tokens.length ? v.tokens.map(t => t.name + " · " + (t.status === "active" ? "有效" : "已撤销")).join("\n") : v.eligibility.reason || "当前账户暂无接入密钥。")
    }
    return help("请在 Agent 接入页选择授权范围，并在该页保存或管理密钥。", "Agent 接入", "/account/agents")
  }
  if (/(?:扫码|重新登录|验证码|绑定发布账号|授权登录)/u.test(intent) && /平台|发布|公众号|小红书|抖音/u.test(intent))
    return help("在发布账号列表中选择对应平台，按提示完成扫码或验证。完成后可以让我查看发布账号和回执。", "查看发布账号", buildPublishingWorkspaceUrl(scope.clientId,scope.teamId))
  if (/头像|形象图/u.test(intent) && /画像|客群/u.test(intent) && /换|上传|自定义|设置|修改/u.test(intent) && !/预设|恢复/u.test(intent)) {
    if (how) return say(state,"告诉我要更换哪份客群画像的头像，选一张图片后可在这里预览并确认保存。")
    if (!scope.clientId) return say(state,"请先选择要修改画像的企业。")
    const name = portraitName(text)
    say(state,"请点击“添加文件”，为画像《"+name+"》选一张 PNG、JPEG 或 WebP。发送后可以预览并确认保存。")
    state.messages.at(-1)!.fileInstruction = text
    return true
  }
  if (/(?:上传|附上|添加文件|选择文件|录制|开始录音|导入.*(?:CSV|词库文件))/iu.test(intent)
    && /会议|录音|音频|全景|名片|品牌词库|品牌词表|文章配图|文章批次|图文背景|发布素材/u.test(intent)) {
    if (!scope.clientId) return say(state,"请先选择接收文件的企业。")
    let purpose
    try { purpose = filePurpose(text,[]) } catch { return say(state,"请告诉我文件用于会议录音、名片附件、品牌词库、文章配图、图文背景还是发布素材。") }
    if (purpose === "knowledge") return false
    const isAudio=purpose === "recording"
    say(state,isAudio ? "可以在输入框下方录音，或点击“添加文件”选择已有录音。发送后我会存入当前品牌的私有录音库。" : "点击对话输入框下方的“添加文件”，选好后发送。我会按刚才指定的用途处理。")
    state.messages.at(-1)!.fileInstruction = text
    return true
  }
  if (/桌面(?:端|版|客户端)|下载客户端|安装客户端/u.test(intent) && /下载|安装|获取/.test(intent))
    return say(state, "下载后按系统提示完成安装。", [/Windows|win版/i.test(intent) || !/Mac|苹果/i.test(intent) ? link("下载 Windows 版", "/api/desktop/download/windows") : null,
      /Mac|苹果/i.test(intent) || !/Windows|win版/i.test(intent) ? link("下载 macOS 版", "/api/desktop/download/mac") : null].filter((v): v is AssistantLink => Boolean(v)))
  if (/^(?:查看|打开|看看)?(?:使用教程|帮助中心|操作手册|工作台帮助)[。？?]?$/u.test(intent)) return help("帮助中心按工作台模块提供操作说明。", "查看帮助中心", "/help")
  return false
}

export async function handleWorkspaceUtilities(state: UtilityState, text: string, replyTo?: string): Promise<boolean> {
  try {
    return await runWithAgentActor({ userId: state.scope.userId, tokenId: "workspace-assistant", traceId: randomUUID() }, () => respond(state,text,replyTo))
  } catch (error) {
    delete state.utility
    return say(state, error instanceof Error ? error.message : "本次操作未完成，请稍后再试。")
  }
}
