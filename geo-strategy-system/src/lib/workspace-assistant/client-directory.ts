import "server-only"
import { createHash } from "node:crypto"
import { resolveWorkspaceAccess } from "@/lib/client-accounts"
import { getTeamMember, listAccessibleTeamClientShares } from "@/lib/team-store"
import { hasTeamPermission } from "@/lib/team-permissions"
import { createWorkspaceClient, getWorkspaceClientSections, listWorkspaceClientSummaries } from "@/lib/workspace-store"
import { requireOperationAccess } from "@/lib/team-access"
import { handleClientProfileTurn, type ProfilePending } from "./client-profile"
import { answer, replyingToQuote } from "./plans"
import { geoNumberValue } from "./geo-language"
import type { AssistantScope, AssistantState } from "./store"

type Entry = { id: string; name: string }
export type DirectoryPending = ProfilePending | { kind: "create" | "name" | "choose"; name?: string; clientId?: string; choices?: Entry[]; replyId: string }

function denied() { return Object.assign(new Error("当前账号无权在这个空间操作企业目录。"), { name: "CLIENT_ACCESS_DENIED" }) }
export async function directoryScope(userId: string, teamId?: string): Promise<AssistantScope> {
  const access = await resolveWorkspaceAccess(userId)
  if (!access.ok || access.mode === "client") throw denied()
  let readScope: string | undefined
  if (teamId) {
    const membership = await getTeamMember(teamId, userId)
    if (membership?.status !== "active" || !(membership.role === "owner" || hasTeamPermission(membership.permissionKeys, "client", "view"))) throw denied()
    const entries = await directoryEntries({ userId, teamId })
    readScope = createHash("sha256").update(JSON.stringify(entries.map(c => c.id).sort())).digest("hex")
  }
  return { userId, ownerId: userId, billingUserId: userId, clientId: "", teamId, readScope }
}
async function directoryEntries(scope: Pick<AssistantScope,"userId"|"teamId">): Promise<Entry[]> {
  if (!scope.teamId) return (await listWorkspaceClientSummaries(scope.userId)).map(({ id, name }) => ({ id, name }))
  const shares = await listAccessibleTeamClientShares(scope.userId, scope.teamId)
  return shares.filter(s => hasTeamPermission(s.permissionKeys, "client", "view")).map(s => ({ id: s.share.clientId, name: s.share.clientName }))
}
function pickName(raw: string) {
  return raw.trim().replace(/^[，,：:\s]+/u, "").replace(/^(?:名(?:为|叫)|名字(?:是|叫)|叫做?|名称[为是]|是)\s*/u, "").replace(/^[“「《"]|[”」》"。！!]$/gu, "").trim()
}
async function select(state: AssistantState, entry: Entry) {
  const access = await requireOperationAccess({ ...state.scope, clientId: entry.id, module: "client", action: "view" })
  if (access.teamId !== state.scope.teamId) throw denied()
  const saved = await getWorkspaceClientSections(access.dataOwnerUserId, entry.id, ["core"])
  if (!saved) { answer(state, "这家企业已移除，请重新查看客户列表。"); return }
  delete state.directory
  answer(state, `已选中“${entry.name}”。接下来的操作都在这家企业的对话里处理。`)
  state.messages.at(-1)!.selectedClient = { id: entry.id, name: entry.name }
}
export async function handleDirectoryTurn(state: AssistantState, text: string, replyTo?: string) {
  if (await handleClientProfileTurn(state,text,replyTo)) return true
  const message = text.trim()
  const pending = state.directory
  const own = !!pending && replyingToQuote(state, pending.replyId) && (!replyTo || replyTo === pending.replyId)
  if (own && /^(?:取消|算了|不用了)[吧。！!]?$/u.test(message)) {
    delete state.directory
    answer(state, "已取消这项企业操作。")
    return true
  }
  if (own && pending.kind === "create" && /^(?:确认(?:新建|创建)|确认执行|创建吧)[。！!]?$/u.test(message)) {
    if (!replyTo) { answer(state, `请确认创建企业“${pending.name}”，回复“确认创建”。`); pending.replyId = state.messages.at(-1)!.id; return true }
    await directoryScope(state.scope.userId, state.scope.teamId)
    if (state.scope.teamId) throw denied()
    const client = (await createWorkspaceClient(state.scope.userId, { id: pending.clientId, name: pending.name, ourBrand: pending.name })).client
    await select(state, client)
    return true
  }
  const start = /^(?:请|帮我|麻烦|我想|给我|先)*(?:新建|建立|新增|添加|创建)(?:一个|一家|个)?(?:新的?)?(?:客户(?:档案)?|企业(?:档案)?|品牌档案)(?!画像|资料|线索|名片|账号|网站|官网|周报|月报|报告)(.*)$/u.exec(message)
  const choose = /^(?:请|帮我|麻烦|我想)*(?:切换(?:到|至)(?:客户|企业|品牌)?|(?:选中|选择|选用|进入|切换)(?:客户|企业|品牌)(?!画像|资料|线索|名片|账号))[：:\s]*(.*)$/u.exec(message)
  const list = /^(?:请|帮我|麻烦|列出|看看|显示|查看|查询|列一下|查一下|有哪些|所有|我的|当前|可以选择的|工作台)*(?:客户|企业|品牌)(?:目录|列表|清单|有哪些|有哪几家|都有哪些)[。？?]?$/u.test(message)
    || /^(?:我(?:有|能访问)|(?:列出|查看)(?:我的|全部|所有))哪些?(?:客户|企业|品牌)[？?]?$/u.test(message)
  if (/[？?]|^(?:如果|假如|别|不要|怎么|如何|能否)|(?:怎么|如何)创建/u.test(message) && !list) return false
  const nameReply = own && pending.kind === "name" && message.length <= 100 && !/[，。；?!？]|^(?:查看|确认|帮我|请|取消|写|生成|切换|创建|选择|新建|做)/u.test(message)
  if (start || nameReply) {
    if (state.scope.teamId) { answer(state, "企业档案从个人工作台创建，创建后可共享给团队。", { links: [{ label: "个人工作台", href: "/workspace?view=assistant" }] }); return true }
    const name = pickName(start ? start[1] : message)
    if (!name) { answer(state, "新企业叫什么名字？"); state.directory = { kind: "name", replyId: state.messages.at(-1)!.id }; return true }
    if (name.length > 100 || /[，,；;\n]|(?:然后|接着|并且|再帮我)/u.test(name)) { answer(state, "请单独告诉我要创建的企业名称。"); state.directory = { kind: "name", replyId: state.messages.at(-1)!.id }; return true }
    const match = (await directoryEntries(state.scope)).find(entry => entry.name === name)
    if (match) { await select(state, match); return true }
    const clientId = "client_" + createHash("sha256").update(state.scope.userId + ":" + state.messages.at(-1)!.id).digest("hex").slice(0,32)
    answer(state, `将在个人工作台创建企业档案“${name}”。回复“确认创建”后进入这家企业。`)
    state.directory = { kind: "create", name, clientId, replyId: state.messages.at(-1)!.id }
    return true
  }
  const index = /^(?:选|选择|切换到)?第?\s*([一二两三四五六七八九十\d]+)\s*(?:个|家)?[。！!]?$/u.exec(message)
  const selection = own && pending.kind === "choose" && pending.choices
  if (!choose && !list && !selection) return false
  const lookup = pickName(choose?.[1] || message)
  const prefixlessChoice = selection && (index || selection.some(entry => entry.name === lookup))
  if (!list && !choose && !prefixlessChoice) return false
  const entries = await directoryEntries(state.scope)
  const selected = selection && index ? selection[geoNumberValue(index[1]) - 1] : undefined
  const matches = list || !lookup || lookup === "客户" || lookup === "企业" ? entries
    : selected ? entries.filter(entry => entry.id === selected.id)
    : entries.filter(entry => entry.name === lookup || entry.id === lookup)
  const candidates = matches.length || selected || !!index ? matches : entries.filter(entry => entry.name.includes(lookup))
  if (!list && candidates.length === 1) { await select(state, candidates[0]); return true }
  if (!candidates.length) {
    delete state.directory
    answer(state, list ? "当前空间还没有可选的企业。可以说“创建客户”并告诉我名称。" : "没有找到可访问的匹配企业，请说“查看客户列表”核对名称。")
    return true
  }
  answer(state, "可选企业如下。请回复名称或序号。\n" + candidates.map((entry, i) => (i + 1) + ". " + entry.name).join("\n"))
  state.directory = { kind: "choose", choices: candidates, replyId: state.messages.at(-1)!.id }
  return true
}
