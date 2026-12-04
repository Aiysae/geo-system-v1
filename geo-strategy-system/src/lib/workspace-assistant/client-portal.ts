import "server-only"
import { runWithAgentActor } from "@/lib/agent/actor-context"
import { resolveWorkspaceAccess } from "@/lib/client-accounts"
import { kv } from "@/lib/kv"
import { MODEL_LABELS } from "@/lib/model-labels"
import { cancelPenetrationJob, getPenetrationJob } from "@/lib/penetration/jobs"
import { normalizePenetrationSamplesPerQuestion } from "@/lib/penetration/user-location"
import { requireOperationAccess } from "@/lib/team-access"
import type { TeamPermissionKey } from "@/lib/team-permissions"
import type { WorkspaceVersions } from "@/lib/workspace-sync"
import type { Client } from "@/types"
import { deliveryView, type DeliveryView, type PortalKind, type PortalRef, type PortalSource } from "./client-portal-data"
import { geoNumberValue } from "./geo-language"
import { namedModels, parseNativeRequest, type NativeIntent } from "./native-language"
import { MissingNativeInput, nativePrice, prepareNativePlan, submitNativePlan, type NativePlan } from "./native-jobs"
import { conversationId, emptyConversation, withConversation, type AssistantScope } from "./store"
import type { AssistantConversation } from "./types"

type Detection = Extract<NativeIntent, {kind:"detect"}>
type Preview = {cancelId:string;label:string} | {plan:NativePlan;credits:number;intent?:Detection} | {patch:Pick<Partial<Client>,"questions"|"selectedModels">;versions:WorkspaceVersions;label:string}
type PortalQuery = {kind:"list";source:PortalKind;refs:PortalRef[]} | {kind:"detail";ref:PortalRef;raw?:boolean} | {kind:"overview";source:Exclude<PortalSource,PortalKind>}
  | {kind:"collect";field:"questions"|"models";prompt:string;intent:Detection;estimateOnly:boolean}
  | {kind:"preview";preview:Preview;estimateOnly?:boolean} | {kind:"job";jobId:string} | {kind:"text";text:string}
type Turn = {id:string;text:string;response:PortalQuery;attachmentId?:string}
const storageKey = (scope:AssistantScope) => "geo:tutu-client-portal:v1:"+conversationId(scope)
const assistantId = (id:string) => "a-"+id
const kinds = {report:"已发布报告",feedback:"执行反馈",history:"检测记录"}
const message = (text:string):PortalQuery=>({kind:"text",text})
const denied = () => Object.assign(new Error("当前客户面板授权已变化，请重新打开途途。"),{name:"CLIENT_ACCESS_DENIED"})
async function verify(scope:AssistantScope) {
  const access = await resolveWorkspaceAccess(scope.userId,scope.clientId)
  if (!access.ok || access.mode!=="client" || !access.clientId || access.ownerUserId!==scope.ownerId || scope.teamId
    || scope.readScope!=="client-portal:"+[access.link.penetrationResultDetail,...[...access.link.permissionKeys].sort()].join(",")) throw denied()
  return access.link.permissionKeys
}
function help(keys:TeamPermissionKey[]) {
  const options = ["阅读现有的调研、诊断、难度评估、关键词策略与单篇稿件"]
  if (keys.includes("feedback.view")) options.push("查看已发布周报、月报、执行反馈和生效发布规划")
  if (keys.includes("penetration.view")) options.push("查看对你开放的检测结果和检测设置")
  if (keys.includes("penetration.edit")) options.push("修改检测问题或模型")
  if (keys.includes("penetration.execute")) options.push("预估积分并在确认后发起检测")
  return "当前客户交付面板可以"+options.join("；")+"。"
}
const number = /第([零一二两三四五六七八九十百\d]+)(?:个|份|项|条|次|轮|篇)?/u
const reportFilter = (text:string) => /周报/u.test(text)?"weekly":/月报/u.test(text)?"monthly":undefined
function readKind(text:string):PortalKind | undefined {
  if (/检测|渗透|提及率|原始回答|模型原文/u.test(text)) return "history"
  if (/周报|月报|反馈报告|交付报告|报告/u.test(text)) return "report"
  if (/反馈|执行日历|执行记录|执行动作|交付进[度展]|执行进[度展]|最近做了什么/u.test(text)) return "feedback"
}
const onlyQuote = /询价|报价|多少钱|多少(?:钱|积分)|价格|预算|费用|预估/u
const confirm = /^(?:确认(?:检测|执行|开始|修改|保存)?|开始吧|按这个计划执行)[。！!]?$/u
const cancelled = /^(?:请|帮我|麻烦你?|那就|那|我想)?(?:先不|先别|暂不|不要|不用|取消|算了|别执行|停止操作)/u
const asksHow = /(?:[能可]以吗|能不能|是否|可不可以|怎么|如何|能否|会不会|权限|能做什么|能看哪些|支持哪些|如果)/u

async function planDetection(scope:AssistantScope, view:DeliveryView, keys:TeamPermissionKey[], intent:Detection, id:string, estimateOnly:boolean):Promise<PortalQuery> {
  await requireOperationAccess({...scope,module:"penetration",action:"execute"})
  if (!keys.includes("penetration.edit")) {
    const saved=(await view.saved("core")).snapshot.sections.core as Partial<Client>
    if ((intent.questions || []).some(q=>!saved.questions?.includes(q)) || intent.models.some(m=>!saved.selectedModels?.includes(m))
      || intent.samples !== undefined && intent.samples !== normalizePenetrationSamplesPerQuestion(saved.penetrationSamplesPerQuestion))
      return message("你的检测权限可使用已保存的问题、模型和采样设置。")
  }
  try {
    const plan=await prepareNativePlan(emptyConversation(scope),intent,id)
    return {kind:"preview",preview:{plan,credits:nativePrice(plan),intent},estimateOnly}
  } catch(error) {
    if (error instanceof MissingNativeInput && (error.slot==="questions" || error.slot==="models")) {
      if (!keys.includes("penetration.edit")) return message("请让项目团队先保存可用的检测问题和模型。")
      return {kind:"collect",field:error.slot,prompt:error.message,intent,estimateOnly}
    }
    throw error
  }
}

type JobView = {text:string;running:boolean}
async function jobView(scope:AssistantScope,id:string):Promise<JobView> {
  await requireOperationAccess({...scope,module:"penetration",action:"view"})
  const job = await getPenetrationJob(id,scope.userId)
  if (!job || job.clientId!==scope.clientId) return {text:"本企业下找不到这次检测。",running:false}
  const labels = {queued:"已排队",running:"正在运行",succeeded:"已完成",blocked:"等待处理",failed:"失败",cancelled:"已取消"}
  return {text:"检测"+labels[job.status]+"，已完成 "+job.completedSlots+"/"+job.totalSlots+" 个检测单元。\n任务编号 "+job.id,
    running:job.status==="queued" || job.status==="running"}
}
async function render(view:DeliveryView, query:PortalQuery, getJob:(id:string)=>Promise<JobView>):Promise<string> {
  try {
    switch(query.kind) {
      case "text": return query.text
      case "list": {
        const entries = await view.items(query.source)
        const lines = query.refs.map((ref,i)=>{
          const item = entries.find(e=>e.id===ref.id)
          return item?(i+1)+". "+item.label+" · "+item.summary:undefined
        }).filter(Boolean)
        return lines.length ? kinds[query.source]+"\n"+lines.join("\n")+"\n可回复“查看第几份”继续。" : "当前没有对你开放的"+kinds[query.source]+"。"
      }
      case "detail": return await view.detail(query.ref,query.raw)
      case "overview": return await view.overview(query.source)
      case "collect": return query.prompt
      case "job": return (await getJob(query.jobId)).text
      case "preview": {
        const p = query.preview
        const price = "plan" in p ? p.plan.label+"\n预计 "+p.credits+" 积分。" : p.label
        return price+(query.estimateOnly?"本次仅询价。":"\n回复“确认执行”后提交。")
      }
    }
  } catch (error) {return error instanceof Error?error.message:"暂时读不到当前客户的这项交付结果。"}
}
async function answerTurn(scope:AssistantScope,view:DeliveryView,keys:TeamPermissionKey[],turns:Turn[],text:string,id:string,replyTo?:string,attachmentId?:string):Promise<PortalQuery> {
  const last=turns.at(-1)
  const inReply = last && (!replyTo || replyTo===assistantId(last.id)) ? last.response : undefined
  if (attachmentId) return message("企业资料导入由项目团队管理。"+help(keys))
  const stop = /^(?:请|帮我)?(?:取消|停止|终止)(?:这次|本次|当前|刚才的)?检测(?:任务)?[。！!]?$/u.test(text)
  if (stop) {
    if (inReply?.kind==="preview" || inReply?.kind==="collect") return message("已取消这个待确认的操作。")
    await requireOperationAccess({...scope,module:"penetration",action:"execute"})
    const previous=turns.findLast(t=>t.response.kind==="job")?.response
    if (!previous || previous.kind!=="job") return message("这段对话里还没有提交过检测任务。")
    const current=await jobView(scope,previous.jobId)
    if (!current.running) return message(current.text)
    return {kind:"preview",preview:{cancelId:previous.jobId,label:"准备停止检测任务 "+previous.jobId+"。"}}
  }
  if (cancelled.test(text)) return message("已取消待确认的操作。")
  if (confirm.test(text)) {
    if (!replyTo || inReply?.kind!=="preview" || inReply.estimateOnly) return message("没有与这条确认对应的待执行事项。")
    const preview=inReply.preview
    if ("cancelId" in preview) {
      await requireOperationAccess({...scope,module:"penetration",action:"execute"})
      const current=await jobView(scope,preview.cancelId)
      if (!current.running) return message(current.text)
      await cancelPenetrationJob(preview.cancelId,scope.userId)
      return {kind:"job",jobId:preview.cancelId}
    }
    if ("patch" in preview) {
      await requireOperationAccess({...scope,module:"penetration",action:"edit"})
      await view.saveDetectionInputs(preview.patch,preview.versions)
      return message("检测设置已保存。")
    }
    if (!preview.intent) return message("请重新预览这次检测，核对范围和积分。")
    const checked=await planDetection(scope,view,keys,preview.intent,preview.plan.requestId,false)
    if (checked.kind!=="preview" || !("plan" in checked.preview)) return checked
    if (checked.preview.credits!==preview.credits || JSON.stringify(checked.preview.plan.payload)!==JSON.stringify(preview.plan.payload)) return checked
    const submission=await submitNativePlan(scope,checked.preview.plan)
    return submission.task?{kind:"job",jobId:submission.task.id}:message("本次检测尚未提交。")
  }
  if (/(?:任务|这次检测|检测任务).{0,8}(?:进度|状态|怎么样|好了吗)|做到哪/u.test(text)) {
    const job=turns.findLast(t=>t.response.kind==="job")?.response
    return job?.kind==="job"?job:message("这段对话里还没有提交过检测任务。")
  }
  const detectConfig = /(?:检测|疑问句).{0,6}(?:问题|模型|设置)|检测配置|疑问句列表/u.test(text)
  // A saved detection question can contain “如何” or “是否”; intent comes from the instruction preceding it.
  const command = text.split(/(?:改为|改成|设为|设置为|如下|[：:])/u,1)[0]
  if (inReply?.kind==="collect" && replyTo && !/^(?:请|帮我)?(?:查看|看看|列出|查询|创建|修改|设置|新建|发起|开始|介绍|你能|你是|不要|先别)/u.test(text)) {
    const intent={...inReply.intent}
    if (inReply.field==="models") {
      intent.models=namedModels(text)
      if (!intent.models.length) return inReply
    } else intent.questions=text.replace(/^问题[：:]\s*/u,"").split(/[\n；;]/u).map(q=>q.trim()).filter(Boolean)
    return planDetection(scope,view,keys,intent,id,inReply.estimateOnly)
  }
  if (asksHow.test(command) && !onlyQuote.test(command)) return message(help(keys))
  if (detectConfig && /(?:修改|改成|改为|设置为|设为|替换|保存|添加|新增)/u.test(text)) {
    await requireOperationAccess({...scope,module:"penetration",action:"edit"})
    const {snapshot}=await view.saved("core")
    const current=snapshot.sections.core as Partial<Client>
    if (/模型/u.test(text)) {
      if (/排除|除了|不要|不用|去掉|删除/u.test(text)) return message("请列出要保留的全部模型，例如“检测模型改为豆包和千问”。")
      const models=namedModels(text)
      if (!models.length) return message("请回复完整设置，例如“检测模型改为豆包和千问”。")
      return {kind:"preview",preview:{patch:{selectedModels:models},versions:snapshot.versions,label:"将检测模型设为 "+models.map(model=>MODEL_LABELS[model]).join("、")+"。"}}
    }
    const body=text.match(/(?:改为|改成|替换为|设为|如下|[：:])\s*([\s\S]+)$/u)?.[1]
    if (!body) return message("请列出问题，例如“添加检测问题：采购时如何比较服务商？”。多道问题可分行。")
    const questions=body.split(/[\n；;]/u).map(q=>q.trim()).filter(Boolean)
    const result=/添加|新增/u.test(text)?[...new Set([...(current.questions||[]),...questions])]:questions
    return {kind:"preview",preview:{patch:{questions:result},versions:snapshot.versions,label:"将保存以下检测问题：\n"+result.join("\n")}}
  }
  if (detectConfig && !/发起|开始|运行|跑一|重测|重新测|询价/u.test(text)) {
    await requireOperationAccess({...scope,module:"penetration",action:"view"})
    return {kind:"overview",source:"core"}
  }
  const native=parseNativeRequest(text)
  const detection=/发起检测|开始检测|运行检测|跑一次检测|跑检测|重新检测/u.test(text)
  if (native?.kind==="detect" || detection || onlyQuote.test(text) && /检测|测.*提及/u.test(text)) {
    if (/发布|写文章|删除|再生成|再制作|先别|先不|不要|暂不|不(?:用|必|需要)/u.test(text)) return message(help(keys))
    const intent=native?.kind==="detect"?native:{kind:"detect" as const,models:namedModels(text)}
    return planDetection(scope,view,keys,intent,id,onlyQuote.test(text))
  }
  const asksToRead = /^(?:请|帮我|给我|途途[，,]?)?(?:查看|看看|查一下|看一下|看|找出|有哪些|打开|列出|展示|读取|查询)/u.test(text)
  if (!asksToRead && /(?:生成|制作|撰写|写|创建|编辑|新增|删除|导入|上传|同步|发布|提交|修改|切换|执行|启动|整理|设置)(?:一份|两篇|一篇|新的|这份)?(?:周报|月报|报告|文章|图文|企业|客户|反馈|规划|诊断|任务|问题|运营)|完整\s*GEO|(?:帮我|给我)写|(?:帮我|给我)(?:创建|删除|发布)|(?:提交|录入)反馈/u.test(text)) return message(help(keys))
  if (/发布规[划画]|发布计划|排期/u.test(text)) return {kind:"overview",source:"plan"}
  const existing = ([["compare",/竞品|竞争对手/u],["research",/调研/u],["diagnosis",/诊断/u],["difficulty",/难度/u],["keywordStrategy",/关键词/u],["articleGeneration",/稿件|文章|成稿/u]] as const).find(([,match])=>match.test(text))
  if (existing) return {kind:"overview",source:existing[0]}
  const kind=readKind(text)
  const ordinal=text.match(number)?.[1]
  const raw=/原始|回答原文|模型原文/u.test(text)
  const named=text.match(/[《“「]([^》”」]+)[》”」]/u)?.[1]
  const pointed=raw || !!ordinal || !!named || /上一份|这份|这条|这一项|全文|完整报告|完整周报|完整月报|最近一[份次]|最新(?:的)?(?:周报|月报|报告|检测)/u.test(text)
  if (pointed && inReply?.kind==="detail" && (!kind || kind===inReply.ref.kind) && !ordinal && !named) return {...inReply,raw}
  if (!kind && !pointed) return message(help(keys))
  const source=kind || (inReply?.kind==="list"?inReply.source:undefined)
  if (!source) return message("要看哪类记录？可以先说“列出检测记录”或“查看已发布报告”。")
  const visible=await view.items(source,reportFilter(text))
  if (pointed) {
    const previous=inReply?.kind==="list" && inReply.source===source ? inReply.refs : undefined
    const selected = ordinal ? previous?.[geoNumberValue(ordinal)-1] : named ? visible.filter(x=>x.label===named).length===1?visible.find(x=>x.label===named):undefined
      : /这份|这条|这一项/u.test(text) && previous?.length!==1 ? undefined : visible[0]
    if (selected && visible.some(v=>v.id===selected.id)) return {kind:"detail",ref:{kind:source,id:selected.id},raw}
    if (ordinal && previous || named) return message("当前可见列表里找不到这个选项，请重新列出记录。")
  }
  return {kind:"list",source,refs:visible.slice(0,25).map(({id})=>({kind:source,id}))}
}
async function conversation(scope:AssistantScope,turns:Turn[],view:DeliveryView):Promise<AssistantConversation> {
  const jobs=new Map<string,Promise<JobView>>()
  let nativeRunning=false
  const getJob=(id:string)=>{
    const found=jobs.get(id) ?? jobView(scope,id).then(job=>{if(job.running) nativeRunning=true; return job})
    jobs.set(id,found)
    return found
  }
  const pairs=await Promise.all(turns.map(async turn=>([
    {id:turn.id,role:"user" as const,text:turn.text},
    {id:assistantId(turn.id),role:"assistant" as const,text:await render(view,turn.response,getJob)},
  ])))
  const last=turns.at(-1)?.response
  return {messages:pairs.flat(),outputs:[],nativeRunning,status:last?.kind==="collect" || last?.kind==="preview"&&!last.estimateOnly?"waiting":"idle"}
}
export async function readClientPortal(scope:AssistantScope):Promise<AssistantConversation> {
  await verify(scope)
  return runWithAgentActor({userId:scope.userId,tokenId:"tutu-client-portal",traceId:"portal-read"},async()=>
    conversation(scope,await kv.get<Turn[]>(storageKey(scope)) || [],deliveryView(scope)))
}
export async function sendClientPortal(scope:AssistantScope,text:string,requestId:string,replyTo?:string,attachmentId?:string):Promise<AssistantConversation> {
  if (text.length>2000 && !attachmentId) throw new Error("请用 1 至 2000 字说明要办理的事项。")
  const key=storageKey(scope)
  return withConversation(key,()=>runWithAgentActor({userId:scope.userId,tokenId:"tutu-client-portal",traceId:requestId},async()=>{
    const keys=await verify(scope)
    const turns=await kv.get<Turn[]>(key) || []
    const view=deliveryView(scope)
    const prior=turns.find(turn=>turn.id===requestId)
    if (prior && (prior.text!==text || prior.attachmentId!==attachmentId)) throw new Error("该消息编号已用于其他内容，请重新发送。")
    if (!prior) {
      let response:PortalQuery
      try {response=await answerTurn(scope,view,keys,turns,text.trim(),requestId,replyTo,attachmentId)}
      catch(error) {response=message(error instanceof Error?error.message:"暂时未完成，请重试。")}
      turns.push({id:requestId,text,response,attachmentId})
      turns.splice(0,Math.max(0,turns.length-24))
      await kv.set(key,turns)
    }
    return conversation(scope,turns,view)
  }))
}
