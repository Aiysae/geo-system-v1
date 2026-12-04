import "server-only"
import { createHash, randomUUID } from "node:crypto"
import { z } from "zod"
import { requireOperationAccess } from "@/lib/team-access"
import { listWorkspaceClients } from "@/lib/workspace-store"
import { estimateFeatureCredits } from "@/lib/pricing"
import { getContentPremiumSubscription } from "@/lib/premium/content-billing"
import { DEFAULT_ARTICLE_MODEL_PROVIDER } from "@/lib/article-model-default"
import { getUserById } from "@/lib/auth"
import { getCredits } from "@/lib/credits"
import { withoutAudiencePersonas } from "@/lib/audience-personas"
import { buildWorkspaceResultUrl } from "@/lib/workspace-navigation"
import { publishingService } from "@/lib/local-publishing/service"
import { resolvePublishingPlatformProfile } from "@/lib/publishing-plan/platform-profiles"
import { getPenetrationModelReadiness } from "@/lib/penetration/model-readiness"
import { normalizeAutomationDate } from "@/lib/penetration/automation-time"
import { prepareArticleModelSelection } from "@/lib/article-model-runtime"
import type { PublishingSnapshot } from "@/lib/local-publishing/types"
import { dispatchDurableTaskOrFallback, cancelQueuedDurableTask, type TaskWorkerOutcome } from "@/lib/task-queue"
import { syncTaskCenterTask } from "@/lib/task-center/store"
import { jobPayloadHash } from "@/lib/job-request-idempotency"
import { createStoredWorkflow, getStoredWorkflow, listStoredWorkflows, listPendingWorkflows, mutateWorkflow } from "./store"
import { estimateWorkflowArticleCredits } from "./article-settings"
import { workflowWritingTasks } from "./writing"
import { applyMandateDecision, mandateTermsSchema } from "./mandate"
import { listArticleQuestionMaterials } from "@/lib/article-question-materials"
import type { GeoWorkflowDependencies, GeoWorkflowInput, GeoWorkflowPreview, GeoWorkflowRun, GeoWorkflowStepKind } from "./types"
import type { TeamModuleKey, TeamPermissionAction } from "@/lib/team-permissions"
import type { ArticleBatchQuestionTask } from "@/types"

const schema = z.object({
 clientId: z.string().trim().min(1).max(200), teamId: z.string().trim().max(200).optional(),
 requestId: z.string().regex(/^[A-Za-z0-9_-]{16,160}$/).optional(), goal: z.string().max(1000).optional(),
 questions: z.array(z.string().trim().min(1).max(500)).max(84).optional(), questionCount: z.number().int().min(1).max(84).optional(),
 writing: z.object({
   source: z.enum(["auto","custom","materials","strategy"]),
   topics: z.array(z.string().trim().min(1).max(500)).max(1000).optional(),
   materialIds: z.array(z.string().trim().min(1).max(200)).max(1000).optional(),
   questionIds: z.array(z.string().trim().min(1).max(200)).max(1000).optional(),
 }).strict().optional(),
 models: z.array(z.enum(["doubao","deepseek","qwen","kimi","ernie","hunyuan","zhipu"])).min(1).max(7).optional(),
 modelProvider: z.string().max(120).optional(), model: z.string().max(200).optional(),
 platforms: z.array(z.string().trim().min(1).max(120)).max(10).optional(), articleCount: z.number().int().min(1).max(30).optional(),
 dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), publishMode: z.enum(["drafts","owned","news"]).optional(),
 accountIds: z.array(z.string().min(1).max(200)).max(20).optional(), mediaIds: z.array(z.string().uuid()).max(20).optional(),
 publishAuthorized: z.boolean().optional(), maxCredits: z.number().int().min(0).max(1000000),
 mandate: mandateTermsSchema.optional(),
 maxNewsPublishes: z.number().int().min(0).max(20).optional(), retestDelayHours: z.number().min(0).max(24*90).optional(),
 knowledge: z.object({mode:z.enum(["reuse","import"]),text:z.string().max(500000).optional(),name:z.string().max(180).optional(),autoCommit:z.boolean().optional()}).optional(),
 extensions: z.object({ imageText: z.boolean().optional(), site: z.object({enabled:z.literal(true),siteId:z.string().max(200).optional()}).optional() }).optional(),
 dryRun: z.boolean().optional(),
}).strict()
const labels: Record<GeoWorkflowStepKind,string> = {
 knowledge:"客户资料",questions:"检测问题",baseline:"基线检测",strategy:"关键词策略",planning:"本次执行安排",content:"分平台文章",
 imageText:"图文创作",site:"官网预览",transfer:"转入发布素材",publishing:"发布与回执",delay:"等待复测窗口",retest:"发布后复测",report:"交付报告",
}
const terminal = new Set(["succeeded","cancelled"])
const blockedStatuses = new Set(["paused","blocked","failed","succeeded","cancelled"])
function deadlineWakeup(run: GeoWorkflowRun): TaskWorkerOutcome {
 if (!run.input.mandate || terminal.has(run.status)) return {}
 return { requeue:true, delayMs:Math.max(0, Date.parse(run.input.mandate.deadline)-Date.now()) }
}
const iso = () => new Date().toISOString()
export const workflowRequestId = (runId: string, step: string) => `gw_${createHash("sha256").update(`${runId}:${step}`).digest("hex").slice(0,48)}`
export function workflowResultUrl(run: Pick<GeoWorkflowRun,"id"|"clientId"|"teamId">) {
 return buildWorkspaceResultUrl({clientId:run.clientId,teamId:run.teamId,module:"plan",view:"automation",jobId:run.id})
}
async function accessFor(userId: string, input: GeoWorkflowInput, write: boolean) {
 const user=await getUserById(userId)
 if(!user || user.status!=="active")throw Object.assign(new Error("账号已停用或不存在"),{name:"CLIENT_ACCESS_DENIED"})
 const permissions: Array<[TeamModuleKey,TeamPermissionAction]> = [["client","view"],["penetration",write?"execute":"view"],["keyword",write?"execute":"view"],["article",write?"execute":"view"],["report",write?"execute":"view"]]
 if (write) permissions.push(["article","export"])
 if (input.knowledge?.mode === "import") permissions.push(["client",write?"edit":"view"])
 if (input.extensions?.site?.enabled) permissions.push(["client",write?"edit":"view"])
 if (input.publishMode === "owned") permissions.push(["feedback",write?"edit":"view"])
 let first
 for (const [module,action] of permissions) {
   const access = await requireOperationAccess({userId,clientId:input.clientId,teamId:input.teamId,module,action})
   first ||= access
 }
 return first!
}
async function prepare(userId: string, raw: GeoWorkflowInput, lockedTasks?: ArticleBatchQuestionTask[]) {
 const parsed = schema.parse(raw) as GeoWorkflowInput
 const access = await accessFor(userId,parsed,true)
 const client = (await listWorkspaceClients(access.dataOwnerUserId)).find(item=>item.client.id===parsed.clientId)?.client
 if (!client) throw new Error("客户档案不存在")
 const questions = parsed.questions?.length ? [...new Set(parsed.questions)]
   : [...new Set(client.questions || [])].slice(0,parsed.questionCount || 84)
 const platforms = [...new Set(parsed.platforms?.length ? parsed.platforms : ["zhihu"])]
 const input: GeoWorkflowInput = {...parsed, teamId:access.teamId, questions, questionCount:questions.length || parsed.questionCount || 10,
   models:[...new Set(parsed.models?.length ? parsed.models : client.selectedModels?.length ? client.selectedModels : ["deepseek" as const])],
   modelProvider: parsed.modelProvider || client.articleGeneration?.modelProvider || DEFAULT_ARTICLE_MODEL_PROVIDER,
   model: parsed.model || client.articleGeneration?.model || "", platforms, articleCount:parsed.articleCount || 1,
   publishMode:parsed.publishMode || "drafts",
   retestDelayHours:parsed.retestDelayHours ?? 72,accountIds:[...new Set(parsed.accountIds || [])],mediaIds:[...new Set(parsed.mediaIds || [])],
   maxNewsPublishes:parsed.maxNewsPublishes || 0,knowledge:parsed.knowledge || {mode:"reuse"},
 } as GeoWorkflowInput
 delete input.dryRun
 if(input.dateFrom)input.dateFrom=normalizeAutomationDate(input.dateFrom)
 const articleTasks = lockedTasks ?? workflowWritingTasks(client,input,await listArticleQuestionMaterials(access.dataOwnerUserId,client.id))
 const n = input.questionCount!, modelCount = input.models!.length, full = input.publishMode !== "drafts"
 const costs: Partial<Record<GeoWorkflowStepKind,number>> = {
   knowledge:input.knowledge?.mode === "import" ? estimateFeatureCredits("keywordExtract") : 0,
   questions:questions.length ? 0 : estimateFeatureCredits("legacyQueryGenerateUnit",n),
   baseline:estimateFeatureCredits("penetrationSlot",n*modelCount),strategy:articleTasks.length ? 0 : estimateFeatureCredits("keywordStrategyGenerate"),
   content:estimateWorkflowArticleCredits(client,input,articleTasks),
   retest:full ? estimateFeatureCredits("penetrationSlot",n*modelCount) : 0,
 }
 if (input.extensions?.imageText || input.extensions?.site?.enabled) {
   const extensions = await import("./extensions")
   Object.assign(costs,extensions.estimateWorkflowExtensions(input))
 }
 const kinds: GeoWorkflowStepKind[] = ["knowledge","questions","baseline","strategy","planning","content"]
 if (input.extensions?.imageText) kinds.push("imageText")
 if (input.extensions?.site?.enabled) kinds.push("site")
 kinds.push("transfer")
 if (full) kinds.push("publishing","delay","retest")
 kinds.push("report")
 const steps = kinds.map(id=>({id,label:labels[id],estimatedCredits:costs[id] || 0}))
 const estimatedCredits = steps.reduce((sum,step)=>sum+step.estimatedCredits,0)
 const newsPublishes = input.publishMode === "news" ? input.mediaIds!.length : 0
 const warnings: string[] = []
 if (input.mandate) {
   if (input.publishMode !== "owned" || input.accountIds?.length !== 1 || platforms.length !== 1 || input.articleCount !== 1)
     warnings.push("客户托管每轮支持一个自有账号、一个平台和一篇稿件")
   if (!input.goal?.trim()) warnings.push("请填写客户托管目标")
   if (Date.parse(input.mandate.deadline) <= Date.now()) warnings.push("请选择未来的托管截止时间")
 }
 for(const readiness of await Promise.all(input.models!.map(getPenetrationModelReadiness))) {
   if(!readiness.ready)warnings.push(readiness.reason||`${readiness.model} 尚未通过检测配置预检`)
 }
 try {Object.assign(input,await prepareArticleModelSelection(input.modelProvider,input.model))}
 catch(error) {warnings.push(error instanceof Error?error.message:"文章生成模型尚未就绪")}
 if (input.knowledge?.mode === "import" && !input.knowledge.text?.trim()) warnings.push("导入资料正文缺失")
 if (full && input.publishAuthorized !== true) warnings.push("发布需要明确确认本次账号或新闻栏目范围")
 if (input.publishMode === "owned" && !input.accountIds?.length) warnings.push("请选择本次获准发布的自有账号")
 if (input.publishMode === "owned" && input.accountIds?.length) {
   try {
     const snapshot=await publishingService().request(userId,"state") as PublishingSnapshot
     const planned=new Set(platforms.map(platform=>resolvePublishingPlatformProfile({platformKey:platform,platformName:platform,contentType:"article"}).geoPlatform))
     for(const id of input.accountIds) {
       const account=snapshot.accounts.find(item=>item.id===id)
       if(!account){warnings.push("所选发布账号不存在或不属于当前账号");continue}
       const profile=resolvePublishingPlatformProfile({platformKey:account.platform,platformName:account.platform,contentType:"article"})
       if(!planned.has(profile.geoPlatform))warnings.push(`${account.label} 与本次文章平台不匹配`)
       const platform=snapshot.platforms.find(item=>item.id===account.platform)
       if(!platform?.contentTypes.includes("article"))warnings.push(`${account.label} 所属平台暂未支持文章发布`)
     }
   } catch(error) {warnings.push(error instanceof Error?error.message:"发布账号读取失败，请检查本机执行器")}
 }
 if (input.publishMode === "news" && !input.mediaIds?.length) warnings.push("请选择本次获准提交的新闻媒体栏目")
 if (input.publishMode === "news" && (input.articleCount!==1||platforms.length!==1)) warnings.push("新闻工作流支持一篇新闻稿投放至所选栏目，请设置每平台 1 篇并选择 1 个写作平台")
 if (newsPublishes > input.maxNewsPublishes!) warnings.push("所选新闻栏目数量超过本次新闻次数上限")
 if (estimatedCredits > input.maxCredits) warnings.push("预计积分超过本次预算上限")
 const subscription = await getContentPremiumSubscription({ownerUserId:userId,clientId:input.clientId,teamId:access.teamId,workspaceOwnerUserId:access.dataOwnerUserId,billingUserId:access.billingUserId})
 const questionWalletCredits = costs.questions || 0
 if (questionWalletCredits) {
   const available = await getCredits(access.billingUserId)
   if (available < questionWalletCredits) warnings.push(`自动生成检测题需要 ${questionWalletCredits} 普通积分，当前可用 ${available}。请填写指定检测问题、复用已有问题，或补充普通积分后重新检查。`)
 }
 if(input.publishMode==="news") {
   // Media orders reserve news quota on the shared brand. Team content generation keeps its regular wallet.
   const mediaSubscription = access.mode === "team" ? await getContentPremiumSubscription({ownerUserId:access.dataOwnerUserId,clientId:input.clientId}) : subscription
   if(mediaSubscription?.status!=="active")warnings.push("新闻媒体发布需要当前客户有效的品牌高级版")
   else if(newsPublishes>mediaSubscription.balances.news.available)warnings.push("当前品牌可用的新闻投放次数不足")
 }
 if(!subscription&&input.extensions?.site?.enabled)warnings.push("官网生成需要为当前客户开通高级版")
 const preview: GeoWorkflowPreview = {input,writingTasks:articleTasks,steps,estimatedCredits,maxCredits:input.maxCredits,withinBudget:estimatedCredits<=input.maxCredits,
   newsPublishes,billing:subscription ? "premium":"wallet",...(questionWalletCredits ? {questionWalletCredits} : {}),warnings,canStart:!warnings.length}
 return {input,access,client,preview,articleTasks}
}
export async function previewWorkflow(userId: string, input: GeoWorkflowInput, lockedTasks?: ArticleBatchQuestionTask[]): Promise<GeoWorkflowPreview> { return (await prepare(userId,input,lockedTasks)).preview }
export async function createWorkflow(userId: string, raw: GeoWorkflowInput) {
 if (!raw.requestId) throw new Error("请提供稳定的工作流请求编号")
 schema.parse(raw)
 const id = `gw_${createHash("sha256").update(`${userId}:${raw.requestId}`).digest("hex").slice(0,32)}`
 const inputHash = jobPayloadHash({...raw,dryRun:undefined})
 const existing=await getStoredWorkflow(id)
 if(existing) {
   if(existing.inputHash!==inputHash)throw new Error("该请求编号已用于不同工作流配置")
   const access=await accessFor(userId,existing.input,true)
   if(access.dataOwnerUserId!==existing.ownerUserId||access.teamId!==existing.teamId)throw Object.assign(new Error("工作流不属于当前客户权限范围"),{name:"CLIENT_ACCESS_DENIED"})
   await syncWorkflowTask(existing)
   if(!blockedStatuses.has(existing.status))await scheduleWorkflow(existing.id)
   return {run:existing,reused:true}
 }
 const prepared = await prepare(userId,raw)
 const {input,access,client,preview,articleTasks} = prepared
 if (!preview.canStart) throw new Error(preview.warnings.join("；"))
 const now = iso()
 const run: GeoWorkflowRun = {id,requestId:input.requestId!,inputHash,ownerUserId:access.dataOwnerUserId,actorUserId:userId,billingUserId:access.billingUserId,
   clientId:input.clientId,clientName:client.name,teamId:access.teamId,input,
   ...(input.mandate ? {mandate:{round:1,history:[]}} : {}),
   clientSnapshot:{...client, knowledgeBase:withoutAudiencePersonas(client.knowledgeBase)},articleTasks,status:"queued",stage:"已排队",progressPercent:0,
   steps:preview.steps.map(step=>({...step,status:step.id==="strategy"&&articleTasks.length?"skipped":"pending",
     ...(step.id==="strategy"&&articleTasks.length?{message:"已锁定本轮写作资料，跳过策略生成，不扣策略积分"}:{}),
     requestId:workflowRequestId(id,step.id),admittedCredits:0,children:[],outputRefs:[],data:{}})),
   outputRefs:[],estimatedCredits:preview.estimatedCredits,admittedCredits:0,maxCredits:input.maxCredits,newsPublishes:preview.newsPublishes,createdAt:now,updatedAt:now}
 const created = await createStoredWorkflow(run)
 if (created.run.inputHash !== inputHash) throw new Error("该请求编号已用于不同工作流配置")
 await syncWorkflowTask(created.run)
 if (!blockedStatuses.has(created.run.status)) await scheduleWorkflow(created.run.id)
 return created
}
export async function getWorkflow(userId: string, runId: string) {
 const run = await getStoredWorkflow(runId)
 if (!run) return null
 const access=await accessFor(userId,run.input,false)
 if(access.dataOwnerUserId!==run.ownerUserId || access.teamId!==run.teamId) throw Object.assign(new Error("工作流不属于当前客户权限范围"),{name:"CLIENT_ACCESS_DENIED"})
 return run
}
export async function listWorkflows(userId: string, clientId: string, teamId?: string) {
 const access = await requireOperationAccess({userId,clientId,teamId,module:"client",action:"view"})
 const runs = await listStoredWorkflows(access.dataOwnerUserId,clientId)
 const visible: GeoWorkflowRun[] = []
 for (const run of runs) { if (run.teamId !== access.teamId) continue; try { await accessFor(userId,run.input,false);visible.push(run) } catch {} }
 return visible
}
export async function updateWorkflow(userId: string, runId: string, action: "pause"|"resume"|"cancel"|"handoff") {
 if (!["pause","resume","cancel","handoff"].includes(action)) throw new Error("工作流操作无效")
 const source = await getStoredWorkflow(runId)
 if (!source) throw new Error("工作流不存在")
 const access=await accessFor(userId,source.input,true)
 if(access.dataOwnerUserId!==source.ownerUserId || access.teamId!==source.teamId) throw Object.assign(new Error("工作流不属于当前客户权限范围"),{name:"CLIENT_ACCESS_DENIED"})
 const changed = await mutateWorkflow(runId,run=>{
   if (terminal.has(run.status)) return
   if (run.status === "cancelling" && action !== "cancel") throw new Error("正在停止，请等待子任务结算")
   if (userId !== run.actorUserId && (action === "handoff" || (action === "resume" && run.mandate?.handoffRequested))) throw new Error("请使用发起委托的账号接手并确认发布素材")
   if (action === "handoff") {
     if (!run.mandate) throw new Error("只有托管稿件支持发布前接手")
     const publishing = run.steps.find(step => step.id === "publishing")
     if (!publishing || publishing.startedAt || publishing.status !== "pending") throw new Error("本轮稿件已经进入发布步骤")
     run.mandate.handoffRequested = true
     const content = run.steps.find(step => step.id === "content")
     if (run.status === "blocked" && content?.status === "blocked") {
       content.status = "pending"
       run.status = "queued"
       run.stage = "准备可供人工复核的发布素材"
       delete run.error
     }
     if (run.steps.find(step => step.id === "transfer")?.status === "succeeded") {
       run.status = "paused"
       run.stage = "发布前已暂停，请在发布素材中编辑并保存，再继续托管"
       delete run.nextRunAt
     }
   }
   if (action === "pause") {run.status="paused";run.stage="已暂停，当前子任务保留进度";delete run.nextRunAt}
   if (action === "cancel") {run.status="cancelling";run.stage="正在停止子任务并按原路径结算";delete run.nextRunAt}
   if (action === "resume") {
     if (run.status === "cancelling") throw new Error("正在停止，请等待子任务结算")
     if (run.mandate?.handoffRequested && run.status === "paused" && run.steps.find(step => step.id === "transfer")?.status === "succeeded") delete run.mandate.handoffRequested
     run.status="queued";run.stage="继续执行";delete run.error;delete run.nextRunAt
     const step=run.steps.find(item=>!["succeeded","skipped"].includes(item.status))
     if (step) {step.status="pending";step.data.resumeRequested=true}
   }
 })
 if (!changed) throw new Error("工作流不存在")
 if (action === "handoff" && changed.run.status !== "queued" && changed.run.status !== "paused") {
   await syncWorkflowTask(changed.run)
   return changed.run
 }
 await cancelQueuedDurableTask("geoWorkflow",runId)
 const timer=timers.get(runId);if(timer){clearTimeout(timer);timers.delete(runId)}
 if(changed.run.status === "paused") {
   if(changed.run.mandate)await scheduleWorkflow(runId,deadlineWakeup(changed.run).delayMs)
 } else if (!terminal.has(changed.run.status)) await scheduleWorkflow(runId)
 await syncWorkflowTask(changed.run)
 return changed.run
}
const timers = new Map<string,ReturnType<typeof setTimeout>>()
export async function scheduleWorkflow(runId: string, delayMs = 0) {
 if (process.env.GEO_WORKFLOW_AUTORUN === "0") return
 await dispatchDurableTaskOrFallback("geoWorkflow",runId,()=>{
   if (timers.has(runId)) return
   const timer=setTimeout(()=>{timers.delete(runId);void runWorkflowFromWorker(runId).then(outcome=>outcome.requeue ? scheduleWorkflow(runId,outcome.delayMs):undefined).catch(error=>console.error("[geo-workflow]",error instanceof Error?error.message:"任务失败"))},Math.max(0,Math.min(delayMs,2147483647)))
   timer.unref();timers.set(runId,timer)
 },{delayMs})
}
export async function resumePendingGeoWorkflows() {
 for (const run of await listPendingWorkflows()) {
   const delay = blockedStatuses.has(run.status) ? deadlineWakeup(run).delayMs : Math.max(0,Date.parse(run.nextRunAt || "")-Date.now()) || 0
   await scheduleWorkflow(run.id,delay)
 }
}
export async function runWorkflowFromWorker(runId: string, supplied?: GeoWorkflowDependencies): Promise<TaskWorkerOutcome> {
 const token=randomUUID(), now=Date.now()
 const claimed=await mutateWorkflow(runId,run=>{
   const expired = run.input.mandate && !terminal.has(run.status) && Date.parse(run.input.mandate.deadline)<=now
   if (blockedStatuses.has(run.status) && !expired) return false
   if (run.lease && run.lease.until>now) return false
   run.lease={token,until:now+120000};return true
 })
 if (!claimed) return {}
 if (!claimed.result) {
   if (terminal.has(claimed.run.status)) return {}
   if (blockedStatuses.has(claimed.run.status) && !claimed.run.lease) return deadlineWakeup(claimed.run)
   return {requeue:true,delayMs:5000}
 }
 const heartbeat=setInterval(()=>{void mutateWorkflow(runId,run=>{if(run.lease?.token===token)run.lease.until=Date.now()+120000})},30000);heartbeat.unref()
 try {
   let run=claimed.run
   const dependencies=supplied || (await import("./business")).businessDependencies
   const deadline = run.input.mandate ? Date.parse(run.input.mandate.deadline) : Infinity
   if (run.mandate && Date.now() >= deadline && run.status !== "cancelling") {
     const expired = await mutateWorkflow(runId, current => {
       if (current.lease?.token !== token || terminal.has(current.status) || current.status === "cancelling") return
       current.mandate!.stopReason = "deadline"
       current.status = "cancelling"
       current.stage = "托管已到截止时间，正在结算已开始的任务"
       delete current.nextRunAt
     })
     if (!expired) return {}
     run = expired.run
   }
   if (run.status === "cancelling") {
     let settled=true
     for(const step of run.steps) if (!(await dependencies.cancel(run,step))) settled=false
     const saved=await mutateWorkflow(runId,current=>{
       if(settled&&current.lease?.token===token&&current.status==="cancelling"){current.status="cancelled";current.stage=current.mandate?.stopReason==="deadline"?"托管已到截止时间，已停止并结算":"已停止，子任务已按原路径结算";current.finishedAt=iso();delete current.error;for(const step of current.steps)if(!["succeeded","skipped"].includes(step.status))step.status="cancelled"}
     })
     if(saved)await syncWorkflowTask(saved.run)
     return settled?{}:{requeue:true,delayMs:5000}
   }
   const due=Date.parse(run.nextRunAt || "")
   if(due>Date.now())return {requeue:true,delayMs:Math.max(0,Math.min(due,deadline,Date.now()+86400000)-Date.now())}
   const access=await accessFor(run.actorUserId,run.input,true)
   if(access.dataOwnerUserId!==run.ownerUserId || access.teamId!==run.teamId || access.billingUserId!==run.billingUserId) throw Object.assign(new Error("客户权限或扣费主体已变化，请检查授权范围"),{name:"CLIENT_ACCESS_DENIED"})
   const current=run.steps.find(step=>!["succeeded","skipped"].includes(step.status))
   if(!current)return await finishWorkflow(run)
   const started=await mutateWorkflow(runId,value=>{
     if(value.lease?.token!==token||value.status==="paused"||value.status==="cancelling")return false
     const step=value.steps.find(item=>item.id===current.id)!
     if (value.mandate && Date.now() >= deadline) return false
     if (step.id === "publishing" && value.mandate?.handoffRequested && !step.startedAt) {
       value.status = "paused"
       value.stage = "发布前已暂停，请在发布素材中编辑并保存，再继续托管"
       delete value.nextRunAt
       return false
     }
     if(!step.startedAt){
       if(value.admittedCredits+step.estimatedCredits>value.maxCredits)throw new Error("当前步骤预计积分超过剩余授权预算")
       value.admittedCredits+=step.estimatedCredits;step.admittedCredits=step.estimatedCredits;step.startedAt=iso()
     }
     value.status="running";value.startedAt ||= iso();value.stage=step.label;step.status="running";return true
   })
   if(!started?.result){
     if(started?.run.status==="paused"){await syncWorkflowTask(started.run);return deadlineWakeup(started.run)}
     return {requeue:true,delayMs:1000}
   }
   run=started.run
   const step=run.steps.find(item=>item.id===current.id)!
   const checkpoint = async (patch: Parameters<GeoWorkflowDependencies["execute"]>[2] extends (patch:infer P)=>Promise<void> ? P : never) => {
     const saved=await mutateWorkflow(runId,value=>{
       if(value.lease?.token!==token)throw new Error("工作流已由另一执行器接管")
       const latest=value.steps.find(item=>item.id===step.id)!;Object.assign(latest,patch);Object.assign(step,patch)
       return value.status==="paused"||value.status==="cancelling"
     })
     if(saved?.result)throw new Error("工作流已暂停或正在停止")
   }
   const outcome=await dependencies.execute(run,step,checkpoint)
   const changed=await mutateWorkflow(runId,value=>{
     if(value.lease?.token!==token)return
     const latest=value.steps.find(item=>item.id===step.id)!
     Object.assign(latest,outcome)
     if(outcome.status==="succeeded")latest.finishedAt=iso()
     value.outputRefs=value.steps.flatMap(item=>item.outputRefs)
     value.progressPercent=Math.round(value.steps.filter(item=>["succeeded","skipped"].includes(item.status)).length/value.steps.length*100)
     if(value.status==="paused"||value.status==="cancelling")return
     // A request to review can arrive while the article worker is reading quality results.
     // Read that result once more with the persisted handoff flag before blocking the user.
     if (step.id === "content" && outcome.status === "blocked" && value.mandate?.handoffRequested && !run.mandate?.handoffRequested) {
       latest.status = "pending"
       value.status = "queued"
       value.stage = "准备人工复核稿件"
       return
     }
     value.status=outcome.status==="succeeded"?"queued":outcome.status
     value.stage=outcome.message || latest.label
     if(outcome.status==="waiting"||outcome.status==="running")value.nextRunAt=new Date(Math.min(deadline,Date.now()+(outcome.delayMs??5000))).toISOString()
     else delete value.nextRunAt
     if(outcome.status==="blocked"||outcome.status==="failed")value.error=outcome.message
   })
   if(!changed)return {}
   await syncWorkflowTask(changed.run)
   if(changed.run.steps.every(item=>["succeeded","skipped"].includes(item.status)) && changed.run.status!=="cancelling" && changed.run.status!=="paused") return await finishWorkflow(changed.run)
   const delayMs = changed.run.status==="cancelling"?1000:outcome.delayMs??(outcome.status==="succeeded"?0:5000)
   return blockedStatuses.has(changed.run.status)?deadlineWakeup(changed.run):{requeue:true,delayMs:Math.max(0, Math.min(delayMs, deadline-Date.now()))}
 } catch(error) {
   const message=(error instanceof Error?error.message:"工作流执行失败").replace(/sk-[A-Za-z0-9_-]+/g,"sk-***").slice(0,600)
   const saved=await mutateWorkflow(runId,run=>{
     if(run.lease?.token!==token)return
     if(run.status==="cancelling"){run.error=message;run.stage=`等待子任务结算：${message}`;return}
     if(!["paused","cancelled","succeeded"].includes(run.status)){run.status="blocked";run.error=message;run.stage=message;const step=run.steps.find(item=>!["succeeded","skipped"].includes(item.status));if(step){step.status="blocked";step.message=message}}
   })
   if(saved)await syncWorkflowTask(saved.run)
   return saved?.run.status==="cancelling"?{requeue:true,delayMs:1000}:saved?deadlineWakeup(saved.run):{}
 } finally {
   clearInterval(heartbeat)
   await mutateWorkflow(runId,run=>{if(run.lease?.token===token)delete run.lease})
 }
}
async function finishWorkflow(run:GeoWorkflowRun): Promise<TaskWorkerOutcome> {
 const decision = run.mandate ? await (await import("./mandate-decision")).decideMandateRound(run) : undefined
 const saved=await mutateWorkflow(run.id,current=>{
   if(current.lease?.token!==run.lease?.token||["paused","cancelling","cancelled"].includes(current.status)||current.steps.some(step=>!["succeeded","skipped"].includes(step.status)))return
   if (decision) { applyMandateDecision(current,decision,iso()); return }
   current.status="succeeded";current.progressPercent=100;current.completedScope=current.input.publishMode==="drafts"?"prepared":"closed_loop";current.stage=current.completedScope==="prepared"?"稿件准备及基线报告已完成；尚未执行发布闭环":"发布回执、延迟复测与报告已完成";current.finishedAt=iso();delete current.nextRunAt
 })
 if(saved)await syncWorkflowTask(saved.run)
 return saved && !blockedStatuses.has(saved.run.status) ? { requeue:true, delayMs:0 } : saved ? deadlineWakeup(saved.run) : {}
}
async function syncWorkflowTask(run:GeoWorkflowRun) {
 await syncTaskCenterTask({source:"geoWorkflow",sourceJobId:run.id,kind:"geoWorkflow",module:"article",actorUserId:run.actorUserId,workspaceOwnerUserId:run.ownerUserId,
 clientId:run.clientId,clientName:run.clientName,title:run.mandate?"途途客户托管":"GEO 自动执行",status:run.status==="paused"?"blocked":run.status==="cancelling"||run.status==="waiting"?"running":run.status,
 progressPercent:run.progressPercent,stage:run.stage,error:run.error,resultUrl:workflowResultUrl(run),canCancel:!terminal.has(run.status),createdAt:run.createdAt,updatedAt:run.updatedAt,startedAt:run.startedAt,finishedAt:run.finishedAt,metadata:{teamId:run.teamId}})
}

/** Internal snapshots contain unrelated workspace modules and execution leases. */
export function publicWorkflowRun(run:GeoWorkflowRun) {
 const {clientSnapshot,lease,ownerUserId,actorUserId,billingUserId,inputHash,...visible}=run
 void clientSnapshot;void lease;void ownerUserId;void actorUserId;void billingUserId;void inputHash
 const visibleData=new Set(["questions","allocations","planId","receipts","rejected","dueAt","scope","baselineJobId","retestJobId","approvedCount","assetIds","batches","imported","confirmedAt","sourceStrategyId","note","itemId","siteId"])
 return {...visible,steps:visible.steps.map(step=>({...step,data:Object.fromEntries(Object.entries(step.data).filter(([key])=>visibleData.has(key)))}))}
}
