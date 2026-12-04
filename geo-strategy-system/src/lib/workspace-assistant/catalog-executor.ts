import "server-only"

import { createHash } from "node:crypto"
import { AGENT_ACTIONS, AGENT_ACTION_REGISTRY, estimateAgentAction, parseAgentActionInput, type AgentActionEstimate } from "@/lib/agent/action-catalog"
import { dispatchAgentAction, type AgentActionDispatchResult } from "@/lib/agent/action-dispatch"
import { acquireAgentActionRequest, commitAgentActionRequest, releaseAgentActionRequest } from "@/lib/agent/action-idempotency"
import { prepareAgentAction } from "@/lib/agent/action-preparation"
import { agentPublicOrigin } from "@/lib/agent/public-origin"
import { checkAgentActionReadiness } from "@/lib/agent/readiness"
import { authorizeAgentWorkflowTask } from "@/lib/agent/workflow-actions"
import { isOperationAccessError, requireOperationAccess } from "@/lib/team-access"
import { AgentApiError } from "@/lib/agent/api"
import type { TeamModuleKey, TeamPermissionAction } from "@/lib/team-permissions"
import type { AgentActionContext, AgentActionName, AgentScope } from "@/types/agent"
import { isTaskCenterTerminalStatus } from "@/types/task-center"
import type { AssistantScope } from "./store"
import { isPublisherAction, preparePublisher, publisherBatch } from "./catalog-publisher"
import { catalogResult, localResultLink, resultObject, type CatalogReceipt } from "./catalog-result"

type Input = Record<string, unknown>
const actions = new Map(AGENT_ACTIONS.filter(entry => !entry.deprecated).map(entry => [entry.name,entry]))
const denied = () => Object.assign(new Error("这项资源不属于当前对话的企业、团队或账号。"),{name:"CLIENT_ACCESS_DENIED"})
const operation = (name: string) => name.split(".") as [TeamModuleKey, TeamPermissionAction]

async function session(scope: AssistantScope, permission: string, requestId: string): Promise<AgentActionContext> {
  const [module,action] = operation(permission)
  const access = await requireOperationAccess({userId:scope.userId,clientId:scope.clientId,teamId:scope.teamId,module,action})
  if (access.mode === "client" || access.dataOwnerUserId !== scope.ownerId || access.teamId !== scope.teamId || access.billingUserId !== scope.billingUserId) throw denied()
  const scopes: AgentScope[] = [...access.permissionKeys]
  if (scopes.includes("client.view")) scopes.push("knowledge.view")
  if (scopes.includes("client.edit")) scopes.push("knowledge.import")
  const digest = createHash("sha256").update(JSON.stringify([scope.userId,scope.ownerId,scope.clientId,scope.teamId])).digest("hex")
  return { userId: scope.userId, traceId: requestId, token: { id:"tutu_"+digest, clientMode:"selected",
    clientGrants:[{clientId:scope.clientId,teamId:scope.teamId}], scopes } }
}

function inputs(scope: AssistantScope, action: AgentActionName, input: Input, requestId: string) {
  const entry = actions.get(action)
  if (!entry) throw new Error("工作台中没有这项可调用的操作。")
  if ((input.clientId !== undefined && input.clientId !== scope.clientId) || (input.teamId !== undefined && input.teamId !== scope.teamId)) throw denied()
  const allowed = resultObject(entry.inputSchema.properties)
  const fields = Object.fromEntries(Object.entries(input).filter(([key]) => Object.hasOwn(allowed,key)))
  return parseAgentActionInput(action,{...fields,clientId:scope.clientId,teamId:scope.teamId,requestId,dryRun:true})
}

async function context(scope: AssistantScope, action: AgentActionName, requestId: string) {
  const def = AGENT_ACTION_REGISTRY[action]
  if (!def || def.requiredScope === "dynamic") throw new Error("请使用工作台中的具体业务名称。")
  const op = "operationScope" in def ? def.operationScope! : def.requiredScope
  const auth = await session(scope,op,requestId)
  // API token capabilities can differ from the page permission (e.g. knowledge.import → client.edit).
  // This is an in-process call to exactly this action, after the action's actual workspace permission was checked.
  if (!auth.token.scopes.includes(def.requiredScope)) auth.token.scopes.push(def.requiredScope)
  return auth
}

async function checkSources(scope: AssistantScope, action: AgentActionName, payload: Input) {
  const match = (row: {clientId: string;teamId?:string} | null) => {
    if (!row || row.clientId !== scope.clientId || row.teamId !== scope.teamId) throw denied()
  }
  if (action === "report.create") {
    const report = resultObject(payload.input)
    if (resultObject(report.client).id !== scope.clientId) throw denied()
    const required = [ "penetration", "research", "diagnosis", "difficulty", "keyword" ] as const
    await Promise.all(required.filter(module => report[module] != null || (module === "research" && report.competitorCompare != null))
      .map(module => session(scope,module+".view",String(payload.requestId))))
  }
  if ((action === "article.media.run" || action === "article.batch.delete") && payload.batchId) {
    const { getOwnedStoredArticleBatch } = await import("@/lib/article-batches/store")
    match(await getOwnedStoredArticleBatch(String(payload.batchId),scope.userId))
  }
  if (action.startsWith("article.production.") && payload.runId) {
    const { getContentProductionRun } = await import("@/lib/content-production/store")
    match(await getContentProductionRun(scope.ownerId,String(payload.runId)))
  }
  if (action === "knowledge.commit") {
    const { getWorkspaceKnowledgeImport } = await import("@/lib/knowledge-import/store")
    match(await getWorkspaceKnowledgeImport(String(payload.importId),scope.ownerId,scope.clientId))
  }
  if (action.startsWith("penetration.automation.")) {
    const { getPenetrationAutomationSchedule, getPenetrationAutomationScheduleByClient } = await import("@/lib/penetration/automation-store")
    const schedule = payload.scheduleId ? await getPenetrationAutomationSchedule(scope.ownerId,String(payload.scheduleId))
      : await getPenetrationAutomationScheduleByClient(scope.ownerId,scope.clientId)
    if (schedule || payload.scheduleId) match(schedule)
    if (schedule && action === "penetration.automation.run") {
      const { estimateScheduledCredits } = await import("@/lib/penetration/automation-scheduler")
      return estimateScheduledCredits(schedule)
    }
  }
  if (action === "penetration.rerun.decide") {
    const {getPenetrationJobScope} = await import("@/lib/penetration/jobs")
    const target = await getPenetrationJobScope(String(payload.jobId),scope.userId)
    match(target)
    if (target!.workspaceOwnerUserId !== scope.ownerId) throw denied()
  }
}

const premiumContent = new Set<AgentActionName>(["knowledge.import","article.generate","article.rewrite","article.batch.run","article.batch.retry",
  "article.batch.restart","research.run","diagnosis.run","keyword.extract","keyword.advantages","keyword.strategy.run","keyword.questions.run",
  "keyword.website-prompt.run","penetration.run","penetration.automation.run","image-text.run","image-text.retry","image-text.image.run"])

async function checkBudget(scope: AssistantScope, action: AgentActionName, estimate: AgentActionEstimate) {
  const {credits, resources} = estimate
  if (!credits && !resources?.news && !resources?.commercial) return
  let subscription
  if (estimate.billingSource === "premium") {
    const {getPremiumSubscription} = await import("@/lib/premium/store")
    subscription = await getPremiumSubscription({ownerUserId:scope.ownerId,clientId:scope.clientId})
    if (!subscription) throw new Error("本企业尚未开通此操作使用的品牌高级版。")
  } else if (premiumContent.has(action)) {
    const {getContentPremiumSubscription} = await import("@/lib/premium/content-billing")
    subscription = await getContentPremiumSubscription({ownerUserId:scope.userId,workspaceOwnerUserId:scope.ownerId,
      clientId:scope.clientId,billingUserId:scope.billingUserId,teamId:scope.teamId,kind:action === "knowledge.import" ? "knowledgeImport" : undefined})
  }
  if (subscription) {
    if (subscription.status !== "active") throw new Error("当前品牌的高级版已到期。")
    const limits = subscription.balances
    if (limits.credits.available < credits || limits.news.available < (resources?.news || 0) || limits.commercial.available < (resources?.commercial || 0))
      throw new Error("本企业当前高级版的可用积分或投放次数不足，请核对额度。")
    estimate.billingSource = "premium"
  } else if (credits > 0) {
    const {requireCredits} = await import("@/lib/with-credits")
    if (!(await requireCredits(scope.billingUserId,credits)).ok) throw new Error("当前余额不足，预计需要 " + credits + " 积分。")
  }
}

async function prepare(scope: AssistantScope, action: AgentActionName, parsed: Input, auth: AgentActionContext) {
  const scheduleCredits = await checkSources(scope,action,parsed)
  const publisher = isPublisherAction(action,parsed) ? await preparePublisher(scope,action,parsed) : undefined
  const payload = publisher?.payload ?? await prepareAgentAction(action,parsed,auth)
  delete payload.dryRun
  const estimate = estimateAgentAction(action,payload)
  if (!auth.token.scopes.includes(estimate.scope)) throw new Error("当前工作台权限不允许执行这项操作。")
  if (scheduleCredits !== undefined) estimate.credits = scheduleCredits
  const readiness = await checkAgentActionReadiness(action,payload)
  if (!readiness.ready) throw new Error(readiness.checks.filter(check => check.blocking && !check.ready).map(check => check.reason || check.label).join("。"))
  await checkBudget(scope,action,estimate)
  return {payload,estimate,publisher}
}

export async function catalogPreview(scope: AssistantScope, action: AgentActionName, input: Input, requestId: string) {
  const parsed = inputs(scope,action,input,requestId)
  const auth = await context(scope,action,requestId)
  const {estimate,publisher} = await prepare(scope,action,parsed,auth)
  const entry = actions.get(action)!
  const title = publisher?.summary || entry.title.split("；")[0]
  const details = catalogResult(title, Object.fromEntries(Object.entries(parsed).filter(([key]) => !["requestId","dryRun","confirmed"].includes(key)))).text
  const ids = Object.entries(parsed).filter(([key,value]) => !["requestId","clientId","teamId"].includes(key) && /Ids?$/u.test(key) && (typeof value === "string" || Array.isArray(value)))
    .map(([,value]) => Array.isArray(value) ? value.join("、") : String(value))
  const target = ids.filter(id => !details.includes(id))
  const summary = [details.slice(0,1800), target.length ? "所选对象：" + target.join("、").slice(0,500) : "", !publisher && estimate.label !== entry.title && !details.includes(estimate.label) ? estimate.label : ""].filter(Boolean).join("\n")
  return {credits:estimate.credits,summary,resources:estimate.resources,billingSource:estimate.billingSource}
}

function receipt(scope: AssistantScope, action: AgentActionName, result: AgentActionDispatchResult): CatalogReceipt {
  const entry = actions.get(action)!
  const record = resultObject(result.data)
  const job = resultObject(record.job)
  if (action === "penetration.share.create" || action === "penetration.share.list") {
    const shares = (Array.isArray(record.shares) ? record.shares : record.share ? [record.share] : []).map(resultObject)
    const valid = shares.filter(s => typeof s.token === "string" && typeof s.sharePath === "string" && /^\/penetration\/share\/[a-zA-Z0-9_-]+$/u.test(s.sharePath))
    return catalogResult(entry.title.split("；")[0],{text:valid.length ? "以下为本企业授权的检测分享。" : "当前企业没有可用的检测分享。",
      links:valid.map(s => ({label:"打开检测分享 · " + String(s.createdAt || "").slice(0,10),href:s.sharePath})),
      choices:valid.map(s => ({id:s.token,label:"检测分享 " + s.createdAt,field:"token"}))})
  }
  const office = action === "office.meeting.create" || action === "office.presentation.create"
  const officeRequest = office && String(record.requestId || job.requestId || "")
  const videos = action === "video.run" && Array.isArray(record.items) && record.items.map(resultObject)
  const videoBatch = videos && videos[0]?.batchId
  const taskId = result.task?.taskId || (typeof videoBatch === "string" ? "video:" + videoBatch : undefined) || (officeRequest ? "office:" + officeRequest : typeof record.publisherBatchId === "string" ? "publisher:" + record.publisherBatchId : undefined)
  const heading = action === "publishing.local.read" ? "独立分发查询结果" : entry.title.split("；")[0] + (taskId ? "已受理" : entry.readOnly ? "查询结果" : "处理结果")
  const response = catalogResult(heading,result.data,taskId)
  if (taskId) response.text = [heading, "任务编号 " + taskId, "结果会回到这段对话。"].join("\n")
  if (response.links) response.links = response.links.filter(link => {
    if (!link.href.startsWith("/api/account/premium/")) return true
    return link.href.startsWith("/api/account/premium/"+encodeURIComponent(scope.clientId)+"/")
  })
  return response
}

export async function catalogExecute(scope: AssistantScope, action: AgentActionName, input: Input, requestId: string): Promise<CatalogReceipt> {
  const parsed = inputs(scope,action,input,requestId)
  const auth = await context(scope,action,requestId)
  const origin = agentPublicOrigin(new Request("http://localhost"))
  const execute = async () => {
    const {payload,publisher} = await prepare(scope,action,parsed,auth)
    if (publisher?.data) return {status:200,data:publisher.data}
    if (action === "video.list") {
      const {conversationVideos} = await import("./catalog-video")
      return {status:200,data:{items:await conversationVideos(scope)}}
    }
    const result = await dispatchAgentAction({action,payload,auth,origin})
    if (action === "publishing.local.run" && payload.operation === "batch.create") {
      result.data = {...resultObject(result.data),publisherBatchId:requestId}
    }
    return result
  }
  if (actions.get(action)!.readOnly) return receipt(scope,action,await execute())
  const key = {tokenId:auth.token.id,action,requestId}
  const acquired = await acquireAgentActionRequest({...key,payload:{...parsed,dryRun:undefined}})
  if (acquired.status === "conflict") throw new Error("这个确认编号已用于其他操作，请重新查看计划。")
  if (acquired.status === "pending") throw new Error("这项操作正在提交，请稍后查看进度。")
  if (acquired.status === "existing") {
    // Recheck business-level access (including admin-only operations) before replaying any saved data.
    if (isPublisherAction(action,parsed)) {
      if (scope.teamId || scope.ownerId !== scope.userId) throw denied()
    } else if (action.startsWith("office.")) {
      // In particular a saved profile revision or deleted file no longer matches its pre-write state.
      await prepareAgentAction("office.list",{clientId:scope.clientId,teamId:scope.teamId,requestId},auth)
    } else if (!actions.get(action)!.destructive || action.startsWith("site.") || action === "media.receipt.record")
      await prepareAgentAction(action,{...parsed,dryRun:false},auth)
    return receipt(scope,action,acquired.result)
  }
  let dispatched: AgentActionDispatchResult
  try { dispatched = await execute() } catch (error) {
    await releaseAgentActionRequest(acquired.claim)
    throw error
  }
  // Once dispatched, leave the pending claim in place if writing its receipt fails.
  await commitAgentActionRequest({...key,payloadHash:acquired.payloadHash,claim:acquired.claim,result:dispatched})
  return receipt(scope,action,dispatched)
}

export async function catalogTask(scope: AssistantScope, taskId: string): Promise<{text:string;done:boolean;links?:CatalogReceipt["links"]}> {
  try { return await readCatalogTask(scope,taskId) } catch (error) {
    if (isOperationAccessError(error) || error instanceof AgentApiError && [401,403].includes(error.status))
      return {done:true,text:"该任务的查看权限已变化。"}
    if (error instanceof AgentApiError && [404,410].includes(error.status))
      return {done:true,text:"该任务已过期或已从当前企业移除。"}
    throw error
  }
}
async function readCatalogTask(scope: AssistantScope, taskId: string): Promise<{text:string;done:boolean;links?:CatalogReceipt["links"]}> {
  if (taskId.startsWith("video:")) {
    await session(scope,"article.view",taskId)
    const {videoBatchResult} = await import("./catalog-video")
    return videoBatchResult(scope,taskId.slice("video:".length))
  }
  if (taskId.startsWith("publisher:")) {
    await session(scope,"feedback.manage",taskId)
    return publisherBatch(scope,taskId.slice("publisher:".length))
  }
  if (taskId.startsWith("office:")) {
    const requestId = taskId.slice("office:".length)
    const action: AgentActionName = "office.job.get"
    const parsed = inputs(scope,action,{jobRequestId:requestId},requestId)
    const auth = await context(scope,action,requestId)
    const {payload} = await prepare(scope,action,parsed,auth)
    const result = await dispatchAgentAction({action,payload,auth,origin:agentPublicOrigin(new Request("http://localhost"))})
    const {text,links} = receipt(scope,action,result)
    const state = resultObject(result.data)
    return {text,links,done:["settled","released"].includes(String(state.status))}
  }
  const {getTaskCenterTask,getTaskCenterCancellationTarget} = await import("@/lib/task-center/store")
  const [task,target] = await Promise.all([getTaskCenterTask(taskId,scope.userId),getTaskCenterCancellationTarget(taskId,scope.userId)])
  if (!task || !target || target.clientId !== scope.clientId || target.teamId !== scope.teamId || target.workspaceOwnerUserId !== scope.ownerId)
    return {text:"当前企业没有可查看的这项任务。",done:true}
  const auth = await session(scope,task.kind === "knowledgeImport" ? "client.view" : target.module+".view",taskId)
  await authorizeAgentWorkflowTask(auth,target)
  const done = isTaskCenterTerminalStatus(task.status)
  const heading = [task.title,task.stage,task.error].filter(Boolean).join(" · ")
  const links = localResultLink(task.resultUrl) ? [{label:"查看工作台结果",href:task.resultUrl}] : []
  if (!done || !["succeeded","partial"].includes(task.status)) return {text:heading,done,links}
  const {loadAgentTaskResult} = await import("@/lib/agent/task-result")
  const data = resultObject(await loadAgentTaskResult(target,scope.userId))
  const result = catalogResult(heading,data.result ?? data)
  if (target.source === "report") {
    const {reportDownloadLinks} = await import("./history")
    links.push(...await reportDownloadLinks(scope,[{id:target.sourceJobId,label:task.title}]))
  }
  return {text:result.text,links:[...links,...result.links || []],done}
}
