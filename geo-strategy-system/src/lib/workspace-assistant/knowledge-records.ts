import "server-only"
import { randomUUID } from "node:crypto"
import { KIND_OPTIONS, EVIDENCE_OPTIONS, STATUS_OPTIONS } from "@/components/knowledge/knowledge-options"
import { MAX_AUDIENCE_PERSONAS, PERSONA_AVATARS, suggestPersonaAvatar, validPersonaPortrait, type AudiencePersona } from "@/lib/audience-personas"
import { normalizeClientKnowledgeBase } from "@/lib/client-knowledge-base"
import { requireKnowledgeImportAccess } from "@/lib/knowledge-import/access"
import { getWorkspaceClientSections, patchWorkspaceClient, WorkspaceConflictError } from "@/lib/workspace-store"
import type { Client } from "@/types"
import type { ClientKnowledgeBase, GeoKnowledgeAsset } from "@/types/geo-methodology"
import { geoNumberValue } from "./geo-language"
import { answer, replyingToQuote } from "./plans"
import type { AssistantState } from "./store"

const basics = { 主体名称:"subjectName", 主体概述:"summary", 别名:"aliases", 产品:"products", 服务:"services", 目标受众:"audiences", 服务地域:"regions", 适用边界:"boundaries" } as const
const assetFields = { 标题:"title", 内容:"content", 正文:"content", 资料类型:"kind", 证据等级:"evidenceLevel", 审核状态:"status", 标签:"tags", 来源网址:"sourceUrls" } as const
const personaFields = { 名称:"name", 使用场景:"context", 场景:"context", 核心需求:"needs", 需求:"needs", 决策标准:"criteria", 画像依据:"source", 形象:"avatar", 头像:"avatar", 状态:"status" } as const
type Basics = Pick<ClientKnowledgeBase, typeof basics[keyof typeof basics]>
type Change = { kind:"base"; patch: Partial<Basics> } | {kind:"asset"; id:string; record?:GeoKnowledgeAsset} | {kind:"persona"; id:string; record?:AudiencePersona}
type Kind = "asset" | "persona"
export type KnowledgeSelection = {replyId:string; list?:{kind:Kind;ids:string[];resume?:string}; collect?:{command:string;field:string;targetId?:string}; change?:{data:Change;version:number;description:string}}
type State = AssistantState & { knowledgeSelection?: KnowledgeSelection }
const quoted = /[《「“]([^》」”]+)[》」”]/u
const listValues = (s:string) => [...new Set(s.split(/[、，,；;\n]/u).map(x=>x.trim()).filter(Boolean))]
const clean = (s:string) => {
  const value=s.trim()
  return /^(?:《[\s\S]*》|“[\s\S]*”|「[\s\S]*」)$/u.test(value) ? value.slice(1,-1).trim() : value
}
const confirm = /^确认(?:保存|修改|删除)(?:画像|资料)?[。！!]?$/u
const ordinal = /第\s*([一二两三四五六七八九十百\d]+)\s*(?:个|项|张|条|份)/u
const namedKind = /(?:(?:已保存的?|已确认的?|客户|用户|客群|受众)画像|画像|知识库|事实资料|资料条目|资料库)/u
const nondirect = /^(?:先别|别|不要|先不|如果|假如|怎么|如何|能否|能不能|请问)/u
const edits = /^(?:把|将|新增|新建|添加|编辑|修改|删除|移除|归档|更新|更换|恢复|设置)/u
const reads = /^(?:查看|列出|查询|打开|看看|显示|读一下)/u
const label = (kind:Kind) => kind === "persona" ? "画像" : "资料"

async function snapshot(state:State, action:"view"|"edit") {
  const scope = state.scope
  const access = await requireKnowledgeImportAccess({...scope,action})
  if (access.mode === "client" || access.teamId !== scope.teamId || access.dataOwnerUserId !== scope.ownerId) throw Object.assign(new Error("当前企业资料权限已变化。"),{name:"CLIENT_ACCESS_DENIED"})
  const stored = await getWorkspaceClientSections(scope.ownerId,scope.clientId,["core","knowledgeBase"])
  if (!stored) throw new Error("当前企业资料已移除。")
  const core = stored.sections.core as Partial<Client>
  const kb = normalizeClientKnowledgeBase(stored.sections.knowledgeBase?.knowledgeBase,{subjectType:core.subjectType || "brand",subjectName:core.ourBrand || core.name,aliases:core.brandAliases})
  return { kb, versions:stored.versions }
}
function fields(text:string, labels:Record<string,string>) {
  const pattern = Object.keys(labels).sort((a,b)=>b.length-a.length).join("|")
  const unquoted = text.replace(/[《「“][^》」”]+[》」”]/gu, value=>"_".repeat(value.length))
  const matches = [...unquoted.matchAll(new RegExp("("+pattern+")\\s*(?:修改为|改成|改为|换成|设为|设置为|为|是|[：:])\\s*", "gu"))].filter((m,i)=>!i || /[，,；;\n]\s*$/u.test(text.slice(0,m.index)))
  return Object.fromEntries(matches.map((m,i) => [labels[m[1]], clean(text.slice(m.index!+m[0].length,matches[i+1]?.index).replace(/[，,；;、\s]+$/u,""))]))
}
function prompt(state:State,text:string,extra:Omit<KnowledgeSelection,"replyId">) {
  answer(state,text)
  state.knowledgeSelection={...extra,replyId:state.messages.at(-1)!.id}
  return true
}
function offer(state:State,data:Change,version:number,description:string) {
  const remove=data.kind!=="base" && !data.record
  prompt(state, description+"。回复“确认"+(remove?"删除":"保存")+"”后写入当前企业资料库。",{change:{data,version,description}})
  if (data.kind==="persona" && data.record) state.messages.at(-1)!.personas=[data.record]
  return true
}
export async function offerPortrait(state:State,name:string,dataUrl:string) {
  const {kb,versions} = await snapshot(state,"edit")
  const cards = (kb.audiencePersonas || []).filter(p=>p.name===name)
  if (cards.length!==1 || !validPersonaPortrait(dataUrl)) { answer(state,"请核对已保存画像的唯一名称，并选择有效的形象图片。"); return }
  const record={...cards[0],portraitDataUrl:dataUrl}
  offer(state,{kind:"persona",id:record.id,record},versions.knowledgeBase,"将替换画像《"+name+"》的形象图")
}
function applyChange(kb:ClientKnowledgeBase, change:Change) {
  if (change.kind==="base") Object.assign(kb,change.patch)
  else if (change.kind==="asset") {
    const asset=change.record
    kb.assets = asset ? kb.assets.some(a=>a.id===change.id) ? kb.assets.map(a=>a.id===change.id?asset:a) : [asset,...kb.assets] : kb.assets.filter(a=>a.id!==change.id)
  }
  else {
    const cards=kb.audiencePersonas || []
    kb.audiencePersonas=change.record ? cards.some(p=>p.id===change.id) ? cards.map(p=>p.id===change.id ? change.record! : p) : [...cards,change.record] : cards.filter(p=>p.id!==change.id)
  }
  return {...kb,revision:kb.revision+1,updatedAt:new Date().toISOString()}
}
function option<T extends string>(options:{value:T;label:string}[], value:string) { return options.find(o=>o.value===value || o.label===value)?.value }

export async function handleKnowledgeRecords(state:State, raw:string, replyTo?:string) {
  let text = raw.trim().replace(/^(?:途途[，,\s]*|帮我|请帮我|请|麻烦你|我想)+/u,"")
  const pending = state.knowledgeSelection
  const bound = !!pending && replyingToQuote(state,pending.replyId) && replyTo===pending.replyId
  if (bound && /^(?:算了|取消|不用了)[。！!]?$/u.test(text)) { delete state.knowledgeSelection; answer(state,"已取消刚才的资料操作。"); return true }
  if (pending?.change && confirm.test(text) && (bound || replyTo===pending.replyId)) {
    if (!bound) {answer(state,"请重新核对要更改的资料后确认。");return true}
    const {data,version,description}=pending.change
    const removal=data.kind!=="base" && !data.record
    if (text.includes("删除")!==removal) return offer(state,data,version,description)
    const {kb,versions}=await snapshot(state,"edit")
    delete state.knowledgeSelection
    try {
      if (versions.knowledgeBase!==version) throw new Error("资料库已经更新。请重新指定资料和修改内容。")
      const saved=await patchWorkspaceClient({userId:state.scope.ownerId,clientId:state.scope.clientId,patch:{knowledgeBase:applyChange(kb,data)},expectedVersions:versions,unsetFields:[]})
      if (!saved) throw new Error("当前企业资料已移除。")
    } catch (error) {answer(state,error instanceof WorkspaceConflictError?"资料库已经更新，请重新指定对象。":error instanceof Error?error.message:"保存失败。");return true}
    answer(state,"已"+(removal?"删除":"保存")+"。"+description.replace(/^将/u,""),data.kind==="persona" && data.record?{personas:[data.record]}:undefined)
    return true
  }
  let collectedId:string | undefined
  if (bound && pending.collect && !edits.test(text) && !reads.test(text) && !nondirect.test(text) && !/^(?:确认|开始|写|生成|做|好[的啊]?$)|[？?]$/u.test(text)) {
    const hasFields=Object.keys(fields(text,{...assetFields,...personaFields})).length>0
    collectedId=pending.collect.targetId
    text=pending.collect.command+"，"+(hasFields?"":pending.collect.field+"：")+text
  }
  const list=pending?.list
  if (bound && list) {
    const bare = /^(?:查看|选(?:择)?|用|删除|编辑)?\s*(?:第([一二两三四五六七八九十百\d]+)(?:个|项|张|条|份)|([1-9]\d*))[。！!]?$/u.exec(text)
    const noun = list.kind==="asset" ? "事实资料" : "画像"
    if (bare) text=(list.resume || (/^删除/u.test(text)?"删除":/^编辑/u.test(text)?"编辑":"查看"))+noun+"第"+(bare[1] || bare[2])+"条"
    else if (ordinal.test(text) && edits.test(text) && !namedKind.test(text)) text=text.replace(ordinal, match=>noun+match)
    else if (!namedKind.test(text) && !edits.test(text) && !reads.test(text) && !nondirect.test(text) && !/[，。？?!]/u.test(text)) {
      const {kb}=await snapshot(state,"view")
      const name=clean(text.replace(/^(?:选(?:择)?|用)/u,""))
      const visible=list.kind==="asset"?kb.assets.some(a=>list.ids.includes(a.id) && a.title===name):kb.audiencePersonas?.some(p=>list.ids.includes(p.id)&&p.name===name)
      if (visible) text=(list.resume || "查看")+noun+"《"+name+"》"
    }
  }
  if (!state.scope.clientId || !namedKind.test(text) || nondirect.test(text)) return false
  const command=text.split(/[，,；;\n]|(?:标题|名称|内容|正文|需求|场景|来源网址|标签|审核状态|资料类型)[：:]/u)[0]
  const read=reads.test(text)
  const write=edits.test(text) && !/[？?]$/u.test(command)
  if (!read && !write) return false
  // Import, generation and candidate review have dedicated conversational flows.
  if (/导入|生成|写.{0,12}文章|整理|查看.{0,8}候选|画像(?:素材|依据)导/u.test(command.replace(/[《“「][^》”」]+[》”」]/gu,""))) return false
  const kind:Kind = /画像/u.test(text.split(/[，,；;]/u)[0]) ? "persona" : "asset"
  const basicFields=kind==="asset" && /知识库|资料库/u.test(text) ? fields(text,basics) : {}
  const basic= Object.keys(basicFields).length>0 && !/事实资料|条目|画像/u.test(command) || /基础资料|知识库概况/u.test(command)
  const create=/^(?:新增|新建|添加)/u.test(text)
  const remove=/^(?:删除|移除)/u.test(text) || /^(?:把|将).+(?:删掉|删除|移除)[。！!]?$/u.test(text)
  const targetText=text.split(/[，,；;\n]|(?:标题|名称|内容|核心需求|需求|形象|头像)(?:修改为|改成|改为|换成|设为|设置为|[：:])/u)[0]
  const noun = /(?:已保存的|已确认的)?(?:客户画像|受众画像|用户画像|客群画像|画像|知识库条目|资料库条目|事实资料|资料条目)/u
  const actionTarget=targetText.replace(/^(?:列出|查询|查看|打开|看看|删除|移除|编辑|修改|更新|更换|新建|新增|添加|归档|恢复|把|将)/u,"")
    .replace(/(?:的)?(?:预设形象|头像|形象|删除|移除|删掉|归档)[。！!]?$/u,"").replace(/[。！!]$/u,"").trim()
  const leadingNoun=noun.exec(actionTarget)
  const bareTitle=leadingNoun && (leadingNoun.index === 0
    ? actionTarget.slice(leadingNoun[0].length).replace(/^的|的$/gu,"").trim()
    : leadingNoun.index + leadingNoun[0].length === actionTarget.length || actionTarget.slice(leadingNoun.index+leadingNoun[0].length)==="的"
      ? actionTarget.slice(0,leadingNoun.index).replace(/的$/u,"").trim() : "")
  const title=quoted.exec(targetText)?.[1] || (bareTitle && !/[,，。！？、：:《》“”]|^(?:第|所有|列表|清单|有哪些|一下|一张|一个)/u.test(bareTitle) ? bareTitle : undefined)
  const position=ordinal.exec(text)
  if (write && /^(?:把|将)/u.test(text) && !/改|换|更新|设为|设置|删除|删掉|移除|恢复|归档/u.test(text)) return false
  if (write && !basic && !create && !remove && !title && !position && !collectedId) return false
  const {kb,versions}=await snapshot(state,read?"view":"edit")
  if (basic) {
    if (read) {answer(state,Object.entries(basics).map(([k,v])=>k+"："+([kb[v]].flat().join("、") || "未填写")).join("\n"));return true}
    if (!Object.keys(basicFields).length) {answer(state,"请告诉我要改的字段，例如“把知识库的产品改为工业泵、计量泵”。");return true}
    const patch=Object.fromEntries(Object.entries(basicFields).map(([key,value])=>[key,key==="summary"||key==="subjectName"?value:listValues(value)]))
    return offer(state,{kind:"base",patch},versions.knowledgeBase,"将更新知识库"+Object.entries(basics).filter(([,v])=>Object.hasOwn(patch,v)).map(([k,v])=>k+"为“"+basicFields[v]+"”").join("、"))
  }
  const rows = kind==="asset"?kb.assets.map(a=>({id:a.id,title:a.title})): (kb.audiencePersonas || []).map(p=>({id:p.id,title:p.name}))
  const selected=collectedId ? rows.filter(r=>r.id===collectedId) : title ? rows.filter(r=>r.title===title) : position && bound && pending.list?.kind===kind ? rows.filter(r=>r.id===pending.list!.ids[geoNumberValue(position[1])-1]) : []
  if (read && !title && !position || !create && selected.length!==1) {
    if (!rows.length) {answer(state,"当前企业没有已保存的"+label(kind)+"。");return true}
    if (collectedId && !selected.length) {answer(state,"原来选中的"+label(kind)+"已经移除，请重新查看列表。");return true}
    const visible=selected.length>1 ? selected : rows
    const warning=!selected.length && (title || position && bound) ? "当前列表没有匹配该名称或序号的"+label(kind)+"。\n" : ""
    return prompt(state,warning+"请按下列名称或序号指定"+label(kind)+"。\n"+visible.map((r,i)=>(i+1)+". "+r.title).join("\n"),{list:{kind,ids:visible.map(r=>r.id),resume:remove?"删除":undefined}})
  }
  const id=create?randomUUID():selected[0].id
  const asset=kb.assets.find(a=>a.id===id), card=kb.audiencePersonas?.find(p=>p.id===id)
  if (read) {
    const data=kind==="asset" && asset?[asset.title,asset.content,optionLabel(STATUS_OPTIONS,asset.status),asset.sourceUrls.join("、"),asset.tags.join("、")].filter(Boolean).join("\n"):card?.name || ""
    answer(state,data,card?{personas:[card]}:undefined); return true
  }
  const target=title || selected[0]?.title
  if (remove) return offer(state,{kind,id},versions.knowledgeBase,"将删除"+label(kind)+"《"+target+"》")
  const values=fields(text,kind==="asset"?assetFields:personaFields)
  const name = values.title || values.name || target
  if (!name) return prompt(state,"这"+(kind==="asset"?"条资料的标题":"张画像的名称")+"是什么？",{collect:{command:text,field:kind==="asset"?"标题":"名称"}})
  if (create && rows.some(r=>r.title===name)) { answer(state,"已存在同名"+label(kind)+"《"+name+"》。请指定已有记录或使用新的名称。");return true }
  if (kind==="asset") {
    if (create && rows.length>=1000) { answer(state,"本企业已达到资料条目上限，请先整理现有条目。"); return true }
    if (!asset && !values.content) return prompt(state,"要保存到《"+name+"》的资料内容是什么？",{collect:{command:text,field:"内容"}})
    const record:GeoKnowledgeAsset={id,kind:"advantage",status:"provided",evidenceLevel:"primary",tags:[],sourceUrls:[],subjectName:kb.subjectName,...asset, title:name,content:values.content || asset?.content || "", updatedAt:new Date().toISOString()}
    if (/^归档/u.test(text)) values.status="已归档"
    const status=values.status && option(STATUS_OPTIONS,values.status), type=values.kind && option(KIND_OPTIONS,values.kind), evidence=values.evidenceLevel && option(EVIDENCE_OPTIONS,values.evidenceLevel)
    if (values.status && !status || values.kind && !type || values.evidenceLevel && !evidence) {answer(state,"请核对资料类型、审核状态或证据等级。可用状态包括"+STATUS_OPTIONS.map(o=>o.label).join("、")+"。");return true}
    if (status) record.status=status
    if (type) record.kind=type
    if (evidence) record.evidenceLevel=evidence
    if (values.tags) record.tags=listValues(values.tags)
    if (values.sourceUrls) {
      const urls=listValues(values.sourceUrls)
      if (urls.some(v=>!/^https?:\/\/[^\s]+$/iu.test(v))) {answer(state,"请给出完整的来源网址。");return true}
      record.sourceUrls=urls
    }
    if (!create && !Object.keys(values).length) return prompt(state,"要怎样修改《"+name+"》？请回复“内容：……”或“审核状态：已复核”等。",{collect:{command:text,field:"内容",targetId:id}})
    return offer(state,{kind,id,record},versions.knowledgeBase,(create?"将新增":"将更新")+"事实资料《"+name+"》\n"+[record.content,optionLabel(KIND_OPTIONS,record.kind),optionLabel(STATUS_OPTIONS,record.status),optionLabel(EVIDENCE_OPTIONS,record.evidenceLevel),...record.tags,...record.sourceUrls].join(" · "))
  }
  if (create && rows.length>=MAX_AUDIENCE_PERSONAS) {answer(state,"本企业已达到画像数量上限。");return true}
  const record:AudiencePersona={id,context:"",needs:"",criteria:"",source:"",status:"draft",avatar:suggestPersonaAvatar(name),...card,name}
  for (const key of ["context","needs","criteria","source"] as const) if (values[key]) record[key]=values[key]
  if (values.status) {
    if (!["已确认","确认","草稿"].includes(values.status)) {answer(state,"画像状态可选“草稿”或“已确认”。");return true}
    record.status=values.status==="草稿"?"draft":"confirmed"
  }
  if (values.avatar || /恢复预设形象/u.test(text)) {
    const avatar= values.avatar && PERSONA_AVATARS.find(o=>o.key===values.avatar || o.label===values.avatar.replace(/(?:的)?Q版(?:形象|头像)?$/iu,""))
    if (values.avatar && !avatar) {answer(state,"可以选择这些预设形象。\n"+PERSONA_AVATARS.map(a=>a.label).join("、"));return true}
    record.avatar=avatar?avatar.key:suggestPersonaAvatar(name)
    delete record.portraitDataUrl
  }
  if (!create && !Object.keys(values).length && !/恢复预设形象/u.test(text)) {
    return prompt(state,"要怎样修改《"+name+"》？请回复“需求：……”或“形象：采购”等。",{collect:{command:text,field:"核心需求",targetId:id}})
  }
  return offer(state,{kind,id,record},versions.knowledgeBase,(create?"将新增":"将更新")+"画像《"+name+"》\n"+[record.context,record.needs,record.criteria,record.source,record.status==="draft"?"草稿":"已确认",PERSONA_AVATARS.find(a=>a.key===record.avatar)?.label+"形象"].filter(Boolean).join(" · "))
}
function optionLabel(options:{value:string;label:string}[],value:string) { return options.find(o=>o.value===value)?.label || value }
