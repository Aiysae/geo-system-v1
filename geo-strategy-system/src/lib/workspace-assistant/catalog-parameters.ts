import "server-only"
import type { AgentActionName, AgentModuleKey } from "@/types/agent"
import type { Client } from "@/types"
import { getWorkspaceClientSections } from "@/lib/workspace-store"
import type { WorkspaceSection } from "@/lib/workspace-sync"
import { requireOperationAccess } from "@/lib/team-access"
import { shanghaiDateOnly } from "@/lib/penetration/automation-time"
import { geoNumberValue } from "./geo-language"
import type { AssistantScope } from "./store"

export type CatalogInput = Record<string, unknown>
export type CatalogChoice = { id: string; label: string; field?: string }
export type CatalogContext = {
  pending?: { action: AgentActionName; input: CatalogInput; field?: string; estimateOnly?: boolean }
  choices?: CatalogChoice[]
}
export type FieldSchema = { type?: string; enum?: unknown[]; const?: unknown; description?: string; properties?: Record<string, FieldSchema>; items?: FieldSchema; anyOf?: FieldSchema[]; default?: unknown }
export const fixedFields = new Set(["clientId","teamId","requestId","dryRun","userId","actorUserId","ownerUserId","billingUserId","dataOwnerUserId","workspaceOwnerUserId","runtimeUserId","tokenId","__proto__","constructor","prototype"])
export const plain = (v: unknown): v is CatalogInput => !!v && typeof v === "object" && !Array.isArray(v)
export const isResourceField = (name: string) => /(?:^id$|Ids?$|^ids$|^token$)/u.test(name)
const numerals = "[0-9零一二两三四五六七八九十百]+"
const position = new RegExp("第\\s*(" + numerals + ")\\s*(个|项|条|份|笔|组|篇|页|版|号)?(?:的)?(发布账号|账号|稿件|文章|订单|文件|录音|素材|作品|任务|栏目|报告|计划|批次)?","gu")
const urlPattern = /https?:\/\/[^\s，。；、「」“”《》<>]+/iu
const today = () => shanghaiDateOnly(new Date())
function dates(text: string) {
  return [...text.matchAll(/\d{4}-\d{2}-\d{2}/gu)].map(m => m[0])
}
export function choiceValue(text: string, field: string, choices: CatalogChoice[], multiple: boolean): string | string[] | undefined {
  const list = choices.filter(c => !c.field || c.field === field || c.field.replace(/s$/u,"") === field.replace(/s$/u,""))
  if (!list.length) return
  const matched = choices.filter(c => list.includes(c) && (text.includes(c.id) || (c.label.length > 1 && text.includes(c.label))))
  const entities:Record<string,string[]> = {
    页:["pageId"],版:["version"],笔:["orderId"],篇:["articleId","itemId","outputId"],发布账号:["accountId"],账号:["accountId"],
    稿件:["articleId","itemId","outputId"],文章:["articleId","itemId","outputId"],订单:["orderId"],文件:["fileId"],
    录音:["recordingId"],素材:["assetId","materialId","fileId"],作品:["itemId"],任务:["taskId","runId","jobRequestId"],栏目:["channelId"],报告:["reportId"],计划:["planId","scheduleId"],批次:["batchId"],
  }
  const picked: CatalogChoice[] = []
  for (const m of text.matchAll(position)) {
    const type = entities[m[3]] || entities[m[2]]
    if (type && !type.includes(field.replace(/s$/u,""))) continue
    // “第二个” follows the displayed list. “第二个账号” counts only accounts.
    const item = (type ? list : choices)[geoNumberValue(m[1]) - 1]
    if (!list.includes(item)) return
    picked.push(item)
  }
  if (!picked.length && /^\s*(?:选(?:择)?)?\s*[1-9]\d*\s*$/u.test(text)) {
    const item = choices[Number(text.replace(/\D/gu,"")) - 1]
    if (!list.includes(item)) return
    picked.push(item)
  }
  const ids = [...new Set([...matched,...picked].map(c => c.id))]
  if (ids.length === 1) return multiple ? ids : ids[0]
  if (ids.length > 1 && multiple) return ids
}
export const localPublishingInputSchema:FieldSchema = {type:"object",properties:{
  id:{type:"string"},groupName:{type:"string"},title:{type:"string"},markdown:{type:"string"},articleIds:{type:"array",items:{type:"string"}},
  accountIds:{type:"array",items:{type:"string"}},mode:{type:"string",enum:["draft","publish"]},
}}
export function fieldAt(schema: FieldSchema, field: string) {
  let current: FieldSchema | undefined = schema
  for (const key of field.split(".")) current = /^\d+$/u.test(key) ? current?.items : current?.properties?.[key]
  return current
}
export function withField(input: CatalogInput, field: string, value: unknown): CatalogInput {
  const keys = field.split(".")
  if (keys.some(k => fixedFields.has(k) || /^_/u.test(k)) || field === "request") return input
  function put(node: unknown, depth: number): unknown {
    if (depth === keys.length) return value
    const key = keys[depth]
    if (/^\d+$/u.test(key)) {
      const n = Number(key)
      if (!Number.isSafeInteger(n) || n > 600) return node
      const arr = Array.isArray(node) ? [...node] : []
      arr[n] = put(arr[n], depth + 1)
      return arr
    }
    const clone = plain(node) ? { ...node } : {}
    clone[key] = put(clone[key], depth + 1)
    return clone
  }
  return put(input, 0) as CatalogInput
}
const enums: Record<string,string> = { "周报":"weekly","月报":"monthly","行业":"industry","品牌":"brand","人物":"person","全国":"national","暂停":"paused","恢复":"active","启用":"active","新闻媒体":"news","商业媒体":"commercial","发布":"publish","撤回":"withdraw","审核通过":"approve","定时发布":"schedule","删除":"delete","采纳":"apply","放弃":"discard","撤销":"undo","内部":"internal","客户可见":"client","已完成":"completed","计划中":"planned","详细":"full","精简":"concise","综合":"combined","新增客户":"new_launch","维护期":"maintenance" }
export function answerField(text: string, field: string, schema: FieldSchema | undefined, choices: CatalogChoice[]) {
  const name = field.split(".").at(-1)!
  const value = text.trim().replace(/^(?:是|选(?:择)?|就用|改用|设为)\s*/u,"").replace(/[。！!]+$/u,"")
  if (!value || !schema) return
  if (isResourceField(name)) {
    const chosen = choiceValue(text, name, choices, schema.type === "array")
    if (chosen !== undefined) return chosen
    const ids = value.split(/[、，,\s]+/u)
    if (ids.every(id => /^[A-Za-z0-9][A-Za-z0-9_.:-]{2,199}$/u.test(id) && /\D/u.test(id))) return schema.type === "array" ? ids : ids.length === 1 ? ids[0] : undefined
    return
  }
  if (schema.enum) return schema.enum.find(member => member === value || member === enums[value])
  if (schema.type === "integer" || schema.type === "number") {
    const number = value.match(new RegExp("^(" + numerals + ")(?:个|次|天|页|秒|分钟|份|篇|条|版|道)?$","u"))
    if (number) return geoNumberValue(number[1])
    return
  }
  if (schema.type === "boolean") {
    if (/^(?:是|开启|打开|启用|需要|允许|true)$/u.test(text.trim())) return true
    if (/^(?:否|关闭|停用|不需要|不要|false)$/u.test(text.trim())) return false
    return
  }
  if (schema.type === "string") {
    if (/url|website/i.test(name)) return value.match(urlPattern)?.[0]
    if (/Date$|^date$/u.test(name)) return dates(value)[0] || (/今天/u.test(value) ? today() : undefined)
    return value
  }
  if (schema.type === "array" && schema.items?.type === "string") return value.split(/[、，,\n]/u).map(s => s.trim()).filter(Boolean)
  if (field === "questions" && schema.items?.properties?.question) return value.split(/\n/u).filter(Boolean).map(question => ({ question }))
}

const sectionModule: Partial<Record<WorkspaceSection, AgentModuleKey>> = { core:"client", penetration:"penetration", research:"research", diagnosis:"diagnosis", difficulty:"difficulty", keywordStrategy:"keyword" }
async function savedClient(scope: AssistantScope, sections: WorkspaceSection[]): Promise<Client> {
  for (const section of new Set<WorkspaceSection>(["core", ...sections])) {
    const access = await requireOperationAccess({ ...scope, module: sectionModule[section]!, action: "view" })
    if (access.dataOwnerUserId !== scope.ownerId || access.teamId !== scope.teamId) throw new Error("企业的访问权限已变化，请重新选择企业。")
  }
  const record = await getWorkspaceClientSections(scope.ownerId,scope.clientId,sections)
  if (!record) throw new Error("找不到当前企业的工作台资料。")
  return Object.assign({ id: scope.clientId }, ...Object.values(record.sections)) as Client
}

export async function savedCatalogInputs(scope: AssistantScope, action: AgentActionName, text: string): Promise<CatalogInput> {
  const needsCore = ["diagnosis.run","research.run","difficulty.run","penetration.questions.generate","penetration.run","research.compare"]
  if (needsCore.includes(action)) {
    const client = await savedClient(scope, [])
    const brand = client.ourBrand || client.name
    if (action === "difficulty.run") return {industry:client.industry, mode:/行业/u.test(text) ? "industry" : "brand", targetBrand:brand, website:client.website, subjectType:client.subjectType }
    if (action === "penetration.questions.generate") return {brand, industry:client.industry, subjectType:client.subjectType, personProfile:client.personProfile}
    const common = {ourBrand:brand, industry:client.industry, subjectType:client.subjectType, personProfile:client.personProfile, website:client.website}
    if (action === "diagnosis.run") return common
    if (action === "penetration.run") return {...common, questions:client.questions, models:client.selectedModels, competitors:client.competitors, brandAliases:client.brandAliases}
    if (action === "research.compare") return {...common, competitors:client.competitors, selectedCompetitors:client.competitors}
    return {...common, competitors:client.competitors, aliases:client.brandAliases}
  }
  if (["keyword.extract","keyword.advantages","keyword.questions.run","keyword.website-prompt.run","keyword.strategy.run"].includes(action)) {
    const client = await savedClient(scope, ["keywordStrategy"])
    const k = client.keywordStrategy
    const projectInfo = {project_name:client.ourBrand || client.name, industry:client.industry, product_description:k?.productDesc, core_advantages:k?.coreAdvantages, audience:k?.audience, geo_goals:k?.geoGoals}
    if (action === "keyword.extract") return {projectInfo}
    if (action === "keyword.questions.run") return {strategy:k?.strategyPlan ?? undefined, totalCount:k?.questionCount || undefined, categoryConfig:k?.categoryConfig, questionModelProvider:k?.questionModelProvider}
    if (action === "keyword.website-prompt.run") return {plan:k?.strategyPlan ?? undefined}
    return { profile:k?.extractedProfile || projectInfo }
  }
  if (action === "report.create") {
    const defs = [["penetration","渗透率"],["research","调研"],["diagnosis","诊断"],["difficulty","难度"],["keyword","关键词"]] as const
    const kind = defs.find(([,label]) => text.includes(label))?.[0] || "combined"
    const needed = defs.filter(([key]) => kind === "combined" || kind === key).map(([key]) => key === "keyword" ? "keywordStrategy" : key)
    const c = await savedClient(scope,needed)
    const k = c.keywordStrategy
    const input = {kind,detail:/详细|完整/u.test(text) ? "full" : "concise",client:{id:scope.clientId,name:c.name,subjectType:c.subjectType,personProfile:c.personProfile,ourBrand:c.ourBrand || c.name,brandAliases:c.brandAliases || [],industry:c.industry,website:c.website}, penetration:c.penetration, research:c.research, competitorCompare:c.competitorCompare,diagnosis:c.diagnosis,difficulty:c.difficultyAssessments?.[0],keyword:k?.strategyPlan ? {strategyPlan:k.strategyPlan, questions:k.questions || [],totalQuestionCount:k.questions?.length || 0} : undefined}
    if (!needed.some(section => input[section === "keywordStrategy" ? "keyword" : section])) throw new Error("当前企业还没有这份报告所需的已保存结果。请先完成对应的检测、调研或测评，再生成报告。")
    return {input}
  }
  return {}
}

export function explicitCatalogInputs(action: AgentActionName, text: string, schema: FieldSchema, choices: CatalogChoice[]): CatalogInput {
  const input: CatalogInput = {}
  const fields = schema.properties || {}
  const url = text.match(urlPattern)?.[0]
  if (url) for (const key of ["website", "url", "publishedUrl"]) if (fields[key]) input[key] = url
  const topic = text.match(/[《“「]([^》”」]{1,300})[》”」]/u)?.[1] || text.match(/(?:主题(?:是|为)?|围绕|关于)[：:\s]*([^，。；]{1,160}?)(?:的(?:官网文章|短视频脚本|视频文案|口播稿)|[。！？]|$)/u)?.[1]?.trim()
  if (topic && fields.topic) input.topic = topic
  if (action === "brand.vocabulary.import") {
    const terms = text.match(/(?:词库|词表)(?:中|里)?[，,:：\s]+([\s\S]+)/u)?.[1]
    if (terms) input.text = terms.split(/[、，,]/u).join("\n")
  }
  if (action === "site.domain.bind") {
    const hostname = text.match(/(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,})/iu)?.[1]
    if (hostname) input.hostname = hostname.toLowerCase()
  }
  if (action === "office.presentation.create") {
    const title = topic || text.match(/(?:做|生成|制作|准备|写)(?:一个|一份|一套|个)?(?:关于|围绕)?([^，。；《》]{2,45}?)的?(?:演示文稿|幻灯片|PPT)/iu)?.[1]
    if (title && !/^(?:一个|一套|一份|个|份|套)$/u.test(title)) input.title = title.replace(/的$/u,"")
    if (/(?:听众|受众|面向|用于|展示|重点|讲解|说明|要点|页数|目标|页|包括|涵盖)/u.test(text)) input.brief = text
  }
  if (action === "office.meeting.create" && topic) input.title = topic
  if (action === "office.card.save") {
    const name = text.match(/(?:姓名(?:是|为)?|名字(?:是|为)?)[：:\s]*([\p{Script=Han}·]{2,12})(?=[，,。；;\s]|$)/u)?.[1]
    const role = text.match(/(?:职务|职位|岗位)(?:是|为)?[：:\s]*([^，,。；;\s]{1,40})/u)?.[1]
    if (name) input.name = name
    if (role) input.role = role
  }
  if (action === "publishing.local.run") {
    if (/分组|改组|设为/u.test(text)) {
      input.operation = "account.group"
      const id = choiceValue(text,"accountId",choices,false)
      const groupName = text.match(/(?:分组(?:为|到)?|改组(?:为|到)?|设为|归到|放入)[“「《：:\s]*([^”」》。，,]{1,60})/u)?.[1]?.trim()
      input.input = {id, groupName}
    } else if (/发布|分发|提交/u.test(text) && /账号/u.test(text)) {
      input.operation = "batch.create"
      input.input = {articleIds:choiceValue(text,"articleIds",choices,true),accountIds:choiceValue(text,"accountIds",choices,true),
        mode:/草稿/u.test(text) ? "draft" : /发布到|直接发布|对外发布/u.test(text) ? "publish" : undefined}
    } else if (/保存|存入/u.test(text)) { input.operation = "article.save"; input.input = {title:topic,markdown:text.match(/(?:正文|内容)[：:]([\s\S]+)/u)?.[1]?.trim()} }
  }
  if (action === "video.run") {
    if (topic) input.questions = [{question:topic}]
    const settings: CatalogInput = {}
    if (/数字人|口播/u.test(text)) settings.type = "avatar"
    else if (/图文视频/u.test(text)) settings.type = "slides"
    const seconds = text.match(/(\d+)\s*秒/u)?.[1]
    if (seconds) settings.targetSeconds = Number(seconds)
    for (const [word,id] of [["抖音","douyin"],["小红书","xiaohongshu"],["视频号","wechatChannels"],["快手","kuaishou"]]) if (text.includes(word)) settings.platform = id
    if (Object.keys(settings).length) input.settings = settings
  }
  if (action === "feedback.report.create" || action === "feedback.report.options") {
    if (/月报|月度/u.test(text)) input.type = "monthly"
    else if (/周报|周度/u.test(text)) input.type = "weekly"
    const date = dates(text)[0]
    if (date) input.targetDate = date
    else if (/上个?月|上月/u.test(text)) {
      const month = new Date(today() + "T00:00:00Z")
      month.setUTCDate(0)
      input.targetDate = month.toISOString().slice(0,10)
    }
  }
  if (action === "site.article.manage") {
    const verb = ["定时发布","撤回","审核通过","发布","编辑"].find(v => text.includes(v))
    if (verb) input.operation = verb === "编辑" ? "edit" : enums[verb]
  }
  if (action === "media.order.create") {
    input.confirmed = true // The caller still binds dispatch to the quoted plan and its confirmation message.
    if (/商业媒体/u.test(text)) input.kind = "commercial"
    else if (/新闻媒体/u.test(text)) input.kind = "news"
  }
  if (action === "publishing.local.read" && /队列|账号|状态|分发稿件|发布库/u.test(text)) input.operation = "state"
  if (action === "penetration.automation.set-status") input.status = /暂停/u.test(text) ? "paused" : "active"
  if (action === "penetration.automation.save") {
    const interval = text.match(/每(?:隔)?([1-7一二两三四五六七])天/u)?.[1]
    if (interval || /每天/u.test(text)) input.intervalDays = interval ? geoNumberValue(interval) : 1
    const time = text.match(/\b([01]?\d|2[0-3])[:：]([0-5]\d)\b/u)
    if (time) input.timeLocal = time[1].padStart(2,"0") + ":" + time[2]
    input.startDate = dates(text)[0] || today()
  }
  const quantity = new RegExp("(" + numerals + ")\\s*(?:道|个|条|份)\\s*(?:检测|目标|疑问句|问题|关键词|核心优势)","u").exec(text)
  if (quantity) {
    for (const key of ["count","totalCount"]) if (fields[key]) input[key] = geoNumberValue(quantity[1])
  }
  if (action === "publishing.tasks.list" && /今天|今日/u.test(text)) input.date = today()
  const idFields = Object.keys(fields).filter(key => !fixedFields.has(key) && isResourceField(key))
  for (const key of idFields) {
    const allowed = choices.filter(c => c.field ? c.field.replace(/s$/u,"") === key.replace(/s$/u,"") : idFields.length === 1)
    const selected = allowed.length && choiceValue(text,key,choices,fields[key].type === "array")
    if (selected) { input[key] = selected; continue }
    if (idFields.length === 1) {
      const id = text.match(/\b(?:[a-z][a-z0-9]*_[A-Za-z0-9_-]{4,160}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\b/iu)?.[0]
      if (id) input[key] = fields[key].type === "array" ? [id] : id
    }
  }
  return input
}
