import "server-only"
import { requireOperationAccess } from "@/lib/team-access"
import { deleteWorkspaceClient, getWorkspaceClientSections, patchWorkspaceClient, WorkspaceConflictError } from "@/lib/workspace-store"
import type { WorkspaceVersions } from "@/lib/workspace-sync"
import type { Client } from "@/types"
import { answer, replyingToQuote } from "./plans"
import type { AssistantState } from "./store"

const fields = {
  name:"企业名称", industry:"行业", website:"官网", ourBrand:"品牌名称", brandAliases:"品牌别名", competitors:"竞品",
} as const
type Field = keyof typeof fields
type Patch = Partial<Pick<Client,Field>>
export type ProfilePending = {kind:"profile.edit"|"profile.delete"|"profile.value";replyId:string;clientId:string;name:string;versions:WorkspaceVersions;patch?:Patch;field?:Field}
const genericSubject = /^(?:(?:当前|这家|本家|该|这|此|本)(?:的)?(?:企业|公司|客户|品牌)?|(?:企业|公司|客户)(?:档案|资料)?)(?:的)?/u
const fieldNames: [Field,RegExp][] = [
  ["brandAliases",/^(?:品牌别名|品牌简称|别名)/u], ["ourBrand",/^(?:品牌名称|品牌名|主营品牌|主品牌|品牌)/u],
  ["name",/^(?:企业名称|公司名称|客户名称|客户名|企业名|公司名|名称|名字)/u],
  ["industry",/^(?:所属行业|所在行业|行业)/u],["website",/^(?:官方网站|官网地址|官网网址|官网|网站地址|网址|网站)/u],
  ["competitors",/^(?:竞品品牌|竞品名单|竞争对手|竞品)/u],
]
const noAction = /^(?:请问|如果|假如|别|不要|先别|怎么|如何|能不能|可不可以)|[？?]$/u
const leading = /^(?:(?:途途[，, ]*|请|帮我|麻烦|先|我想|我需要|把|将|给我)\s*)+/u
const editing = /^(?:更新|修改|更正|改正|调整|设置|填写|补充|保存|编辑)/u
const separator = /^(?:[：:=]|(?:修改|更新|更正|设置|改|换|填|设|替换|调整)(?:成|为|到|是)|改叫|改名为|是|为)/u
function clean(raw:string) { return raw.trim().replace(/^[“「《"]|[”」》"。！!]$/gu,"").trim() }
function readFields(message:string, currentName:string, force = false): {patch:Patch;missing?:Field}|undefined {
  let raw = message.replace(leading,"")
  const imperative = editing.test(raw)
  raw = raw.replace(editing,"")
  if (raw.startsWith(currentName) && currentName) raw = raw.slice(currentName.length).replace(/^的/u,"")
  raw = raw.replace(/^(?:当前|这家|本|该)?(?:企业|公司|客户)(?:基本资料|基础资料|基本信息|档案资料|资料|档案)[：:\s]*/u,"")
  if (/^(?:当前|这家|本|该)?(?:企业|公司|客户)(?:改名|更名|重命名)(?:为|成|叫)/u.test(raw))
    raw = raw.replace(/^(?:当前|这家|本|该)?(?:企业|公司|客户)(?:改名|更名|重命名)(?:为|成|叫)/u,"名称改为")
  if (!fieldNames.some(([,pattern]) => pattern.test(raw))) raw = raw.replace(genericSubject,"").replace(/^的/u,"")
  const patch:Patch = {}
  for (const clause of raw.split(/[，,；;\n]\s*(?=(?:把|将)?(?:企业名|公司名|客户名|所属行业|行业|官网|网站|网址|品牌|主品牌|别名|竞品|竞争对手|名称|名字))/u)) {
    const part = clause.trim().replace(/^(?:把|将)/u,"")
    const found = fieldNames.find(([,pattern]) => pattern.test(part))
    if (!found) return
    const [field,pattern] = found
    const tail = part.replace(pattern,"").trim()
    if (!separator.test(tail) && !(imperative && (!tail || /^\s/u.test(part.replace(pattern,"")))) && !force) return
    if (!tail || /^(?:改|修改|更新|更正|填写|设置)(?:为|成)?$/u.test(tail)) return {patch,missing:field}
    const value = clean(tail.replace(separator,""))
    if (!value) return {patch,missing:field}
    if (/[。！!？?]\s*[^/]|(?:然后|接着|再帮我)|\n/u.test(value)) return
    if (field === "website") {
      let url: URL
      try { url = new URL(/^[a-z][a-z\d+.-]*:/iu.test(value) ? value : "https://"+value) }
      catch { throw new Error("请给我完整的企业官网地址。") }
      if (!["http:","https:"].includes(url.protocol) || !url.hostname.includes(".") || url.username || url.password) throw new Error("请给我完整的企业官网地址。")
      patch.website = url.href
    } else if (field === "competitors" || field === "brandAliases") {
      const list = [...new Set(value.split(/[、,，]/u).map(clean).filter(Boolean))]
      if (!list.length || list.length > 100 || list.some(i => i.length > 300)) throw new Error("请提供不超过 100 个名称，每个名称在 300 字内。")
      patch[field] = list
    } else {
      if (value.length > (field === "name" ? 160 : 300)) throw new Error("字段内容过长，请缩短后重试。")
      patch[field] = value
    }
  }
  return Object.keys(patch).length ? {patch} : undefined
}
const display = (value:unknown) => Array.isArray(value) ? value.join("、") || "未填写" : String(value || "未填写")

export async function handleClientProfileTurn(state:AssistantState, text:string, replyTo?:string) {
  if (!state.scope.clientId) return false
  const message = text.trim()
  const pending = state.directory && "versions" in state.directory ? state.directory : undefined
  const own = pending?.clientId === state.scope.clientId && replyingToQuote(state,pending.replyId)
  const confirmation = /^(?:确认(?:执行|删除|修改|保存)|删除吧|保存吧)[。！!]?$/u.test(message)
  const wantsDelete = /^(?:请|帮我|请帮我|我想|我要|麻烦|把|将)*(?:删除|移除)(?:(?:当前|这家|本|该|这)(?:选中的?)?)?(?:客户|企业|公司)(?:档案)?(?:[“「《"][^”」》"]+[”」》"]|[：:].+)?[。！!]?$/u.test(message)
    || /^(?:请|帮我|把|将)*(?:当前|这家|该)(?:企业|客户|公司)(?:档案)?(?:彻底)?删除[。！!]?$/u.test(message)
  const wantsView = /^(?:请|帮我|查一下|查看|看看|显示|列出)*(?:当前|这家|本|该)(?:企业|公司|客户)的?(?:基本资料|基础资料|基本信息|档案资料|资料)(?:是什么|有哪些)?[？?。]?$/u.test(message)
  const candidate = /(?:企业名称|公司名称|客户名称|名称|行业|官网|网站|网址|品牌|别名|竞品|竞争对手|改名|更名)/u.test(message)
  if (!(wantsDelete || wantsView || own && (confirmation || pending.kind === "profile.value") || candidate && !noAction.test(message) && /改|换|填|更正|更新|调整|设为|设置|保存|补充|编辑/u.test(message))) return false
  if (!wantsDelete && !wantsView && !own && !readFields(message,"") &&
      !/^(?:请|帮我|把|将)*.{1,100}的(?:名称|行业|官网|品牌|竞争对手|别名)(?:改|换|更正|设置|更新)/u.test(message)) return false
  const scope = state.scope
  if (wantsDelete && (scope.teamId || scope.userId !== scope.ownerId)) { answer(state,"仅档案所属账号可在个人工作台删除企业。团队空间中可以由所属账号取消共享。"); return true }
  const access = await requireOperationAccess({...scope,module:"client",action:"view"})
  if (access.mode === "client" || access.dataOwnerUserId !== scope.ownerId || access.teamId !== scope.teamId) throw new Error("当前企业或账号权限已变化。")
  const snapshot = await getWorkspaceClientSections(scope.ownerId,scope.clientId,["core"])
  if (!snapshot?.sections.core) throw new Error("当前企业档案已移除。")
  const core = snapshot.sections.core
  const name = String(core.name || scope.clientId)
  function remember(kind:ProfilePending["kind"], patch?:Patch, field?:Field) {
    state.directory = {kind,clientId:scope.clientId,name,versions:snapshot!.versions,patch,field,replyId:state.messages.at(-1)!.id}
  }
  function preview(patch:Patch) {
    const changes = (Object.keys(patch) as Field[]).map(k => fields[k]+"："+display(core[k])+" → "+display(patch[k]))
    answer(state, ["将更新「"+name+"」的企业档案。",...changes,"回复“确认修改”保存。"].join("\n"))
    remember("profile.edit",patch)
  }
  const deletion = () => { answer(state,"将删除个人工作台中的企业档案「"+name+"」（"+scope.clientId+"）。回复“确认删除”后该档案将从工作台移除。"); remember("profile.delete") }
  if (wantsView) {
    answer(state, (Object.keys(fields) as Field[]).map(key => fields[key]+"："+display(core[key])).join("\n"))
    return true
  }
  if (wantsDelete) {
    const named = message.match(/[“「《":：](.+?)[”」》"。！!]?$/u)?.[1]
    if (named && named !== name && named !== scope.clientId) { answer(state,"当前选中的是「"+name+"」。请先切换到要删除的企业。"); return true }
    deletion()
    return true
  }
  if (own && confirmation && pending.kind !== "profile.value") {
    if (pending.kind === "profile.delete") {
      if (scope.teamId || scope.userId !== scope.ownerId || access.mode !== "personal") throw new Error("仅档案所属账号可在个人工作台删除企业。")
      if (replyTo !== pending.replyId || !/^确认删除[。！!]?$/u.test(message)) { deletion(); return true }
      try {
        const deleted = await deleteWorkspaceClient(scope.ownerId,scope.clientId,pending.versions)
        if (!deleted) throw new Error("该企业已移除。")
      } catch (error) {
        if (!(error instanceof WorkspaceConflictError)) throw error
        answer(state,"档案已被更新，请重新说“删除当前企业”核对最新档案。")
        delete state.directory
        return true
      }
      delete state.directory
      answer(state,"已删除企业档案「"+name+"」。")
      state.messages.at(-1)!.deletedClientId = scope.clientId
      return true
    }
    if (!pending.patch) return false
    await requireOperationAccess({...scope,module:"client",action:"edit"})
    if (replyTo !== pending.replyId || !/^(?:确认(?:执行|修改|保存)|保存吧)[。！!]?$/u.test(message) || pending.versions.core !== snapshot.versions.core) { preview(pending.patch); return true }
    try {
      if (!(await patchWorkspaceClient({userId:scope.ownerId,clientId:scope.clientId,patch:pending.patch,expectedVersions:pending.versions,unsetFields:[]}))) throw new Error("该企业已移除。")
    } catch (error) {
      if (!(error instanceof WorkspaceConflictError)) throw error
      answer(state,"档案已被更新，请重新告诉我要修改的字段。")
      delete state.directory
      return true
    }
    delete state.directory
    answer(state,"已保存「"+String(pending.patch.name || name)+"」的企业档案。")
    return true
  }
  if (noAction.test(message)) return false
  const valueOnly = own && pending.kind === "profile.value" && pending.field && message.length <= 2000 && !/^(?:请|帮我|取消|查看|生成|执行)|[！？]/u.test(message)
  const result = readFields(valueOnly ? fields[pending.field!]+"改为"+message : message,name,Boolean(valueOnly))
  if (!result) return false
  await requireOperationAccess({...scope,module:"client",action:"edit"})
  const patch = {...(valueOnly ? pending.patch : undefined), ...result.patch}
  if (result.missing) {
    answer(state,"「"+name+"」的"+fields[result.missing]+"要改成什么？")
    remember("profile.value",patch,result.missing)
  } else preview(patch)
  return true
}
