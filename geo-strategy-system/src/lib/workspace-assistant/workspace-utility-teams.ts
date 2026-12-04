import "server-only"
import { NextRequest } from "next/server"
import { listTeamsForUser } from "@/lib/team-store"
import { TEAM_PERMISSION_PRESETS, permissionsForPreset } from "@/lib/team-permissions"
import type { TeamPermissionPresetKey } from "@/lib/team-permissions"
import type { TeamMemberRecord, TeamRecord } from "@/types/team"
import type { AssistantScope } from "./store"

export type UtilityChange = {
  kind: "name" | "reminder" | "read" | "teamCreate" | "teamRename" | "teamArchive" | "invite" | "memberChange" | "memberRemove" | "share" | "unshare" | "branding" | "intake" | "clientStatus" | "clientTransfer" | "revokeToken"
  label: string
  teamId?: string
  userId?: string
  previousMember?: string
  body: Record<string, unknown>
}
type Member = TeamMemberRecord & { name: string; email: string }
type TeamDetail = { team: TeamRecord; members: Member[]; membership: TeamMemberRecord; canManageTeam: boolean; canArchiveTeam: boolean }
type Resolution = { text: string } | { change: UtilityChange } | { choose: { id: string; name: string }[] }

const roleLabel = { owner: "所有者", admin: "管理员", member: "成员" } as const
const teamEntry = /(?:团队|加入小组|成员权限|团队成员)/u
const teamCommand = /^(?:请|帮我|麻烦|我要|我想|把|将|给|在|从|新建|创建|查看|查询|列出|显示|看看|我的|我有|我加入|我管理|邀请|暂停|停用|恢复|移除|修改|重命名|归档|共享|开放|收回|取消共享|撤销共享|团队|这个团队|当前团队)/u
const email = /[\w.+-]+@[\w.-]+\.[a-z]{2,}/iu
const inputName = (s: string) => s.replace(/^[《“「\s]+|[》”」。！!\s]+$/gu, "").trim()
const memberStamp = (m: TeamMemberRecord) => JSON.stringify([m.role, m.status, [...m.permissionKeys].sort()])

export function utilityRequest(method: string, body?: Record<string, unknown>) {
  return new NextRequest("http://localhost/api/workspace-assistant", { method, headers: { "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}) })
}

export async function checkedJson<T>(response: Response): Promise<T> {
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || "这次操作未完成，请稍后重试。")
  return data as T
}

async function teamDetail(id: string) {
  const route = await import("@/app/api/teams/[teamId]/route")
  return checkedJson<TeamDetail>(await route.GET(utilityRequest("GET"), { params: Promise.resolve({ teamId: id }) }))
}

export async function teamUtility(scope: AssistantScope, text: string, chosenTeam?: string): Promise<Resolution | undefined> {
  if (!teamEntry.test(text) || !teamCommand.test(text)) return
  const rename = /(?:团队(?:名称|名字)?(?:修改|改成|改为)|(?:重命名|改名为|更名为)\s*)[：:\s]*([^。！？]{1,80})$/u.exec(text)
  const create = /(?:创建|新建)(?:一个|名为|叫做|叫)?(?:团队(?:叫做|名为|叫|名称为|名称是)?[，,:：\s]*(.+)|[《“「]([^》”」]+)[》”」]团队)[。！!]?$/u.exec(text)
  if (create) {
    const name = inputName(create[1] || create[2])
    return { change: { kind: "teamCreate", label: "创建名为“" + name + "”的团队", body: { name } } }
  }
  if (/^(?:请|帮我|我要)?(?:创建|新建)(?:一个)?团队[。！!]?$/u.test(text)) return { text: "请告诉我新团队的名称，例如“创建团队《华东运营》”。" }
  const list = /^(?:请|帮我)?(?:查看|查询|列出|看看)?(?:我的团队|我加入的团队|我管理的团队|团队列表|我有哪些团队)[？?。]?$/u.test(text)
  const people = /(?:查看|查询|列出|看看|显示|都有|有哪些|谁有|我的).{0,20}(?:成员|团队权限)|团队(?:有哪些人|都有谁|成员名单|权限是什么)/u.test(text)
  const invite = /邀请.{1,120}(?:@|加入团队)|(?:团队|成员).{0,10}邀请/u.test(text)
  const modify = /(?:移除|踢出|删除|暂停|停用|恢复|启用|调整权限|设为|改为|设置为|权限改成|权限改为|变更权限)/u.test(text)
  const share = /(?:共享|开放|撤销共享|取消共享|收回).{0,15}(?:客户|企业|品牌)|(?:当前客户|当前企业|此客户|这个品牌).{0,6}(?:共享|开放|收回)/u.test(text)
  const archive = /归档.{0,30}团队|团队.{0,20}归档/u.test(text)
  if (!list && !people && !invite && !rename && !archive && !share && !(modify && /成员|权限|管理员/.test(text))) return
  const teams = await listTeamsForUser(scope.userId)
  if (list) return { text: teams.length ? teams.map(({ team, membership, memberCount }) => `${team.name} · ${roleLabel[membership.role]} · ${memberCount} 位成员`).join("\n") : "目前没有加入团队。" }
  if (!teams.length) return { text: "当前账号还没有团队。可以先告诉我“创建团队《名称》”，或让团队管理员邀请你。" }
  const mentioned = teams.filter(s => text.includes(s.team.name))
  const statedTeam = /(?:团队[《“「]([^》”」]+)[》”」]|[《“「]([^》”」]+)[》”」]团队)/u.exec(text)
  if (statedTeam && !teams.some(s=>s.team.name === (statedTeam[1] || statedTeam[2]))) return { text: "当前账号没有这个团队。可以先说“查看我的团队”核对名称。" }
  const options = chosenTeam ? teams.filter(s => s.team.id === chosenTeam) : mentioned.length ? mentioned
    : scope.teamId ? teams.filter(s => s.team.id === scope.teamId) : teams
  if (options.length !== 1) return { choose: (options.length ? options : teams).map(s => ({ id: s.team.id, name: s.team.name })) }
  const { team, members, membership, canManageTeam, canArchiveTeam } = await teamDetail(options[0].team.id)
  const teamId = team.id
  if (people && !invite && !modify && !share && !rename && !archive) {
    const selfOnly = /我的(?:团队)?权限/u.test(text)
    return { text: (selfOnly ? members.filter(m => m.userId === scope.userId) : members).map(m =>
      `${m.name}（${m.email}） · ${roleLabel[m.role]} · ${m.status === "active" ? "有效" : "暂停"}` +
      (selfOnly ? "；" + (m.role === "owner" ? "团队所有者权限" : m.permissionKeys.join("、")) : "")).join("\n") || "没有可查看的团队成员。" }
  }
  if (share) {
    if (!scope.clientId) return { text: "请先在对话里选定要共享的企业。" }
    if (scope.userId !== scope.ownerId) return {text:"只能向团队共享你自己拥有的企业档案。"}
    if (membership.role !== "owner" && !membership.permissionKeys.includes("client.manage")) return { text: "共享客户需要该团队的客户管理权限。" }
    const undo = /收回|取消共享|撤销共享/.test(text)
    const emails = [...text.matchAll(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/giu)].map(m => m[0].toLowerCase())
    const selected = emails.map(e => members.find(m => m.email.toLowerCase() === e && m.status === "active"))
    if (selected.some(m => !m)) return { text: "指定的邮箱包含当前团队以外或已停用的成员，请核对邮箱。" }
    if (!undo && !emails.length && !/全部|全体|所有|全员/u.test(text)) return { text: "请指定共享给哪些成员，例如“将当前企业共享给团队全员”，或写出团队成员的邮箱。" }
    return { change: { kind: undo ? "unshare" : "share", label: (undo ? "收回" : "共享") + "当前企业在“" + team.name + "”的访问权限" + (undo ? "" : "，对象为" + (emails.join("、") || "全体成员")),
      teamId, body: { clientId: scope.clientId, scope: emails.length ? "selected" : "all", memberUserIds: selected.flatMap(m => m ? [m.userId] : []) } } }
  }
  if (!canManageTeam) return { text: "只有团队所有者或管理员可以管理这个团队。" }
  if (rename || archive) {
    if (!canArchiveTeam) return { text: "更名和归档需要团队所有者确认。" }
    const name = rename ? inputName(rename[1]) : ""
    return { change: { kind: archive ? "teamArchive" : "teamRename", teamId, label: archive ? "归档团队“" + team.name + "”" : "将“" + team.name + "”重命名为“" + name + "”",
      body: archive ? { status: "archived" } : { name } } }
  }
  const address = text.match(email)?.[0]?.toLowerCase()
  const preset = TEAM_PERMISSION_PRESETS.find(p => text.includes(p.label))?.key
  if (invite) {
    if (!address) return { text: "请在邀请指令中写明成员邮箱。" }
    const role = /管理员/.test(text) ? "admin" : "member"
    return { change: { kind: "invite", teamId, label: "向 " + address + " 发送“" + team.name + "”邀请，角色为" + roleLabel[role] + "，权限模板为" + (TEAM_PERMISSION_PRESETS.find(p => p.key === preset)?.label || "只读"),
      body: { email: address, role, preset: preset || "viewer" } } }
  }
  const target = address ? members.filter(m => m.email.toLowerCase() === address) : members.filter(m => m.name && text.includes(m.name))
  if (target.length !== 1) return { text: "请写出要操作的团队成员邮箱，以便核对具体成员。" }
  const member = target[0]
  const remove = /移除|踢出|删除/.test(text)
  const role = /管理员/.test(text) ? "admin" : /普通成员/.test(text) ? "member" : member.role
  const status = /暂停|停用/.test(text) ? "suspended" : /恢复|启用/.test(text) ? "active" : member.status
  if (member.role === "owner" || member.userId === scope.userId) return { text: "此操作不适用于团队所有者或你自己的成员记录。" }
  if (!remove && !preset && role === member.role && status === member.status) return { text: "请指定要更改的角色、停用状态或权限模板。可用模板为" + TEAM_PERMISSION_PRESETS.filter(p => p.key !== "custom").map(p => p.label).join("、") + "。" }
  const permissionKeys = preset && preset !== "custom" ? permissionsForPreset(preset as TeamPermissionPresetKey) : member.permissionKeys
  return { change: { kind: remove ? "memberRemove" : "memberChange", teamId, userId: member.userId, previousMember: memberStamp(member),
    label: (remove ? "移除" : "更新") + "“" + team.name + "”的 " + member.name + "（" + member.email + "）" +
      (remove ? "" : "，角色为" + roleLabel[role] + "，" + (status === "active" ? "有效" : "暂停") + (preset ? "，权限模板为" + TEAM_PERMISSION_PRESETS.find(p => p.key === preset)?.label : "")),
    body: { role, status, permissionKeys } } }
}

export async function executeTeamChange(change: UtilityChange) {
  const teamId = change.teamId || ""
  const context = { params: Promise.resolve({ teamId }) }
  if (change.kind === "teamCreate") {
    const route = await import("@/app/api/teams/route")
    return checkedJson(await route.POST(utilityRequest("POST", change.body)))
  }
  if (change.kind === "invite") {
    const route = await import("@/app/api/teams/[teamId]/invites/route")
    return checkedJson(await route.POST(utilityRequest("POST", change.body), context))
  }
  if (change.kind === "share" || change.kind === "unshare") {
    if (change.kind === "share") {
      const route = await import("@/app/api/teams/[teamId]/shares/route")
      return checkedJson(await route.POST(utilityRequest("POST", change.body), context))
    }
    const route = await import("@/app/api/teams/[teamId]/shares/[clientId]/route")
    return checkedJson(await route.DELETE(utilityRequest("DELETE"), { params: Promise.resolve({ teamId, clientId: String(change.body.clientId) }) }))
  }
  if (change.kind === "memberChange" || change.kind === "memberRemove") {
    const id = change.userId!
    const current = (await teamDetail(teamId)).members.find(m => m.userId === id)
    if (!current || memberStamp(current) !== change.previousMember) throw new Error("成员信息已变化，请重新核对后再提交。")
    const route = await import("@/app/api/teams/[teamId]/members/[userId]/route")
    const target = { params: Promise.resolve({ teamId, userId: id }) }
    return checkedJson(change.kind === "memberRemove" ? await route.DELETE(utilityRequest("DELETE"), target) : await route.PATCH(utilityRequest("PATCH", change.body), target))
  }
  const route = await import("@/app/api/teams/[teamId]/route")
  return checkedJson(await route.PATCH(utilityRequest("PATCH", change.body), context))
}
