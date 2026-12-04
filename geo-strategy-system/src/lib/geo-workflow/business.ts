import "server-only"
import { NextRequest } from "next/server"
import { runWithAgentActor } from "@/lib/agent/actor-context"
import { getBackgroundJob, getBackgroundJobByRequest, createBackgroundJob, cancelBackgroundJob } from "@/lib/background-jobs"
import { createArticleBatch, getArticleBatch, cancelArticleBatch, retryFailedArticleBatchItems, type CreateArticleBatchInput } from "@/lib/article-batches/manager"
import { getOwnedStoredArticleBatch, findStoredArticleBatchByRequest } from "@/lib/article-batches/store"
import { submitPenetrationJob } from "@/lib/penetration/job-creation"
import { getPenetrationJob, cancelPenetrationJob } from "@/lib/penetration/jobs"
import { getCommercialReportJob, getCommercialReportFile, cancelCommercialReportJob } from "@/lib/reports/report-jobs"
import { getWorkspaceKnowledgeImport, findKnowledgeImportByRequest } from "@/lib/knowledge-import/store"
import { listWorkspaceClients } from "@/lib/workspace-store"
import { normalizeClientKnowledgeBase } from "@/lib/client-knowledge-base"
import { withoutAudiencePersonas } from "@/lib/audience-personas"
import { getArticlePromptOption } from "@/lib/article-prompt-meta"
import { getClientSubjectType, formatPersonSubjectContext } from "@/lib/analysis-subject"
import { articlePlatformLabel, resolvePublishingPlatformProfile } from "@/lib/publishing-plan/platform-profiles"
import { buildWorkspaceResultUrl } from "@/lib/workspace-navigation"
import { buildPremiumWorkspaceUrl, buildPublishingWorkspaceUrl } from "@/lib/premium/workspace-navigation"
import { publishingService } from "@/lib/local-publishing/service"
import { importProductionArticles } from "@/lib/local-publishing/production-import"
import { getMediaOrder, findMediaOrderByRequest } from "@/lib/premium-media/store"
import { jobIdFromRequest } from "@/lib/job-request-idempotency"
import { shanghaiDateOnly } from "@/lib/penetration/automation-time"
import { workflowRequestId, workflowResultUrl } from "./service"
import { workflowArticleSettings } from "./article-settings"
import { strategyKeywordTasks } from "./writing"
import { extractQuestionAdvantages, resolveQuestionAdvantage } from "@/lib/geo-strategy/question-advantages"
import type { GeoStrategyPlan } from "@/types/geo-strategy"
import type { GeoWorkflowRun,GeoWorkflowStep,GeoWorkflowStepResult,GeoWorkflowCheckpoint,GeoWorkflowChild,GeoWorkflowDependencies,GeoWorkflowOutputRef } from "./types"
import type { BackgroundJobKind,Client,PenetrationResult,ArticleBatchQuestionTask } from "@/types"
import type { PublishingSnapshot, PublishingTask } from "@/lib/local-publishing/types"

const running = (message:string):GeoWorkflowStepResult=>({status:"running",message,delayMs:3000})
const blocked = (message:string):GeoWorkflowStepResult=>({status:"blocked",message})
const done = (message:string,outputRefs:GeoWorkflowOutputRef[]=[],data?:Record<string,unknown>):GeoWorkflowStepResult=>({status:"succeeded",message,outputRefs,...(data?{data}:{})})
const object = (value:unknown):Record<string,unknown>=>value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{}
const childrenWith = (step:GeoWorkflowStep,child:GeoWorkflowChild)=>[...step.children.filter(item=>item.id!==child.id),child]
const workspace = (run:GeoWorkflowRun,module:"client"|"penetration"|"keyword"|"article"|"report",id?:string)=>buildWorkspaceResultUrl({clientId:run.clientId,teamId:run.teamId,module:module==="client"?"keyword":module==="report"?"feedback":module,view:module==="client"?"knowledge":module==="article"?"batch":undefined,jobId:id})
const lookupPublishingBatch=(run:GeoWorkflowRun,requestId:string)=>publishingService().request(run.actorUserId,"batch.lookup",{requestKey:requestId}) as Promise<{id:string;tasks:PublishingTask[]}|null>
async function callRoute(path:string,handler:(request:NextRequest)=>Promise<Response>,body:Record<string,unknown>|FormData) {
 const url=new URL(path,"http://127.0.0.1:3000")
 const form=body instanceof FormData
 const response=await handler(new NextRequest(url,{method:"POST",headers:{Origin:url.origin,Host:url.host,...(!form?{"Content-Type":"application/json"}:{})},body:form?body:JSON.stringify(body)}))
 const result=await response.json() as Record<string,unknown>
 if(!response.ok)throw new Error(String(result.error||result.message||`任务提交未完成（${response.status}）`))
 return result
}
async function currentClient(run:GeoWorkflowRun):Promise<Client> {
 const client = (await listWorkspaceClients(run.ownerUserId)).find(item=>item.client.id===run.clientId)?.client || run.clientSnapshot
 return { ...client, knowledgeBase: withoutAudiencePersonas(client.knowledgeBase) }
}
function questionList(run:GeoWorkflowRun):string[] {
 const saved=run.steps.find(step=>step.id==="questions")?.data.questions
 return Array.isArray(saved)?saved.map(String):run.input.questions || []
}
async function payloadOnce(step:GeoWorkflowStep,checkpoint:GeoWorkflowCheckpoint,build:()=>Promise<Record<string,unknown>>|Record<string,unknown>) {
 if(step.data.payload)return object(step.data.payload)
 const payload=await build();await checkpoint({data:{...step.data,payload}});return payload
}
async function background(run:GeoWorkflowRun,step:GeoWorkflowStep,checkpoint:GeoWorkflowCheckpoint,kind:BackgroundJobKind,build:()=>Promise<Record<string,unknown>>|Record<string,unknown>) {
 const payload=await payloadOnce(step,checkpoint,build)
 let attempt=Number(step.data.attempt || 0)
 let requestId=attempt?workflowRequestId(step.requestId,`retry_${attempt}`):step.requestId
 let job=await getBackgroundJobByRequest(run.actorUserId,kind,requestId)
 if(job && ["failed","cancelled"].includes(job.status) && step.data.resumeRequested===true && job.creditsRefunded && !job.result && !job.partialArticle) {
   attempt++;requestId=workflowRequestId(step.requestId,`retry_${attempt}`)
   await checkpoint({data:{...step.data,attempt,resumeRequested:false}})
   job=await getBackgroundJobByRequest(run.actorUserId,kind,requestId)
 }
 if(!job) {
   const result=await createBackgroundJob({kind,clientId:run.clientId,requestId,payload,ownerUserId:run.actorUserId,billingUserId:run.billingUserId,runtimeUserId:run.billingUserId,workspaceOwnerUserId:run.ownerUserId,teamId:run.teamId})
   if(!result.ok){const data=await result.response.json();throw new Error(String(data.error||"子任务创建失败"))}
   job=result.job
 }
 await checkpoint({data:{...step.data,resumeRequested:false},children:childrenWith(step,{kind:"background",id:job.id,requestId,status:job.status})})
 return job
}
async function knowledge(run:GeoWorkflowRun,step:GeoWorkflowStep,checkpoint:GeoWorkflowCheckpoint):Promise<GeoWorkflowStepResult> {
 if(run.input.knowledge?.mode!=="import") {
   const client=await currentClient(run),kb=normalizeClientKnowledgeBase(client.knowledgeBase,{subjectType:client.subjectType,subjectName:client.ourBrand||client.name,aliases:client.brandAliases})
   return done(`已复用客户资料库（${kb.assets.length} 条资料）`,[{kind:"knowledge",id:run.clientId,label:"客户资料库",url:workspace(run,"client")}],{assetIds:kb.assets.map(asset=>asset.id),updatedAt:client.updatedAt})
 }
 let attempt=Number(step.data.attempt||0)
 let requestId=attempt?workflowRequestId(step.requestId,`retry_${attempt}`):step.requestId
 let existing=await findKnowledgeImportByRequest(run.actorUserId,requestId)
 if(existing && ["failed","cancelled"].includes(existing.status) && step.data.resumeRequested===true) {
   const child=existing.backgroundJobId?await getBackgroundJob(existing.backgroundJobId,run.actorUserId):await getBackgroundJobByRequest(run.actorUserId,"knowledgeImport",requestId)
   if(!child || (["failed","cancelled"].includes(child.status)&&child.creditsRefunded)) {
     attempt++;requestId=workflowRequestId(step.requestId,`retry_${attempt}`)
     await checkpoint({data:{...step.data,attempt,importId:undefined,resumeRequested:false}})
     existing=await findKnowledgeImportByRequest(run.actorUserId,requestId)
   }
 }
 let importId=existing?.id||String(step.data.importId||"")
 if(!importId) {
   const form=new FormData();form.set("clientId",run.clientId);form.set("requestId",requestId);if(run.teamId)form.set("teamId",run.teamId)
   form.set("files",new File([run.input.knowledge.text||""],run.input.knowledge.name?.endsWith(".txt")?run.input.knowledge.name:"workflow-material.txt",{type:"text/plain"}))
   const route=await import("@/app/api/knowledge-base/imports/route")
   try {
     const result=await callRoute("/api/knowledge-base/imports",route.POST,form),record=object(result.import)
     importId=String(record.id)
   } catch(error) {
     const saved=await findKnowledgeImportByRequest(run.actorUserId,requestId)
     if(saved)await checkpoint({data:{...step.data,importId:saved.id},children:childrenWith(step,{kind:"knowledgeImport",id:saved.id,requestId})})
     throw error
   }
 }
 await checkpoint({data:{...step.data,importId,resumeRequested:false},children:childrenWith(step,{kind:"knowledgeImport",id:importId,requestId})})
 // The existing GET reconciles the finished extraction into reviewable candidates.
 const statusRoute=await import("@/app/api/knowledge-base/imports/[importId]/route")
 const query=new URLSearchParams({clientId:run.clientId,...(run.teamId?{teamId:run.teamId}:{})})
 const response=await statusRoute.GET(new NextRequest(`http://127.0.0.1:3000/api/knowledge-base/imports/${importId}?${query}`),{params:Promise.resolve({importId})})
 if(!response.ok){const detail=await response.json();throw new Error(String(detail.error||"资料导入状态同步失败"))}
 const record=await getWorkspaceKnowledgeImport(importId,run.ownerUserId,run.clientId)
 if(!record)return blocked("资料导入记录已缺失，请检查客户资料库")
 if(record.backgroundJobId)await checkpoint({children:childrenWith(step,{kind:"background",id:record.backgroundJobId,requestId,status:record.status})})
 const refs=[{kind:"knowledge_import",id:importId,label:"查看导入资料",url:workspace(run,"client")}]
 if(record.status==="completed")return done(record.stage,refs,{...step.data,approvedCount:record.approvedCount})
 if(["failed","cancelled"].includes(record.status))return blocked(record.error||"资料提炼已停止，请检查导入记录")
 if(record.status==="review") {
   if(!run.input.knowledge.autoCommit)return {status:"waiting",message:"资料提炼已完成，等待在客户资料库确认入库",outputRefs:refs,delayMs:15000}
   const candidates=record.candidates.filter(candidate=>candidate.selected && !candidate.duplicateOf && !candidate.conflictWith?.length && !candidate.issues?.length)
   if(!candidates.length)return blocked("没有可自动入库的资料，请核对重复、冲突或待审资料")
   const route=await import("@/app/api/knowledge-base/imports/[importId]/commit/route")
   const query=new URLSearchParams({clientId:run.clientId,...(run.teamId?{teamId:run.teamId}:{})})
   await callRoute(`/api/knowledge-base/imports/${importId}/commit?${query}`,request=>route.POST(request,{params:Promise.resolve({importId})}),{candidates})
 }
 return {...running("正在导入客户资料"),outputRefs:refs}
}
async function questions(run:GeoWorkflowRun,step:GeoWorkflowStep,checkpoint:GeoWorkflowCheckpoint):Promise<GeoWorkflowStepResult> {
 if(run.input.questions?.length)return done(`采用 ${run.input.questions.length} 个已指定问题`,[{kind:"questions",id:run.id,label:"查看本次问题",url:workflowResultUrl(run)}],{questions:run.input.questions})
 const job=await background(run,step,checkpoint,"queryGeneration",()=>({industry:run.clientSnapshot.industry,brand:run.clientSnapshot.ourBrand||run.clientName,subjectType:run.clientSnapshot.subjectType,count:run.input.questionCount}))
 if(job.status!=="succeeded")return ["failed","cancelled"].includes(job.status)?blocked(job.error||"问题生成失败") : running(job.stage)
 const result=object(job.result)
 const values=(Array.isArray(result.questions)?result.questions:[]).map(value=>typeof value==="string"?value:String(object(value).question||"")).filter(Boolean).slice(0,run.input.questionCount)
 if(!values.length)return blocked("问题任务没有产出有效疑问句")
 return done(`已生成 ${values.length} 个检测问题`,[{kind:"background",id:job.id,label:"检测问题",url:workspace(run,"penetration",job.id)}],{...step.data,questions:values})
}
async function detection(run:GeoWorkflowRun,step:GeoWorkflowStep,checkpoint:GeoWorkflowCheckpoint):Promise<GeoWorkflowStepResult> {
 const payload=await payloadOnce(step,checkpoint,()=>({questions:questionList(run),models:run.input.models,ourBrand:run.clientSnapshot.ourBrand||run.clientName,brandAliases:run.clientSnapshot.brandAliases||[],industry:run.clientSnapshot.industry,competitors:run.clientSnapshot.competitors||[],subjectType:run.clientSnapshot.subjectType,personProfile:run.clientSnapshot.personProfile,samplesPerQuestion:1,operation:"replace"}))
 const id=step.children.find(child=>child.kind==="penetration")?.id || jobIdFromRequest("pjob",run.actorUserId,step.requestId)
 let job=await getPenetrationJob(id,run.actorUserId)
 if(!job)job=(await submitPenetrationJob({...payload,actorUserId:run.actorUserId,clientId:run.clientId,teamId:run.teamId,requestId:step.requestId,requireAllModelsReady:true,origin:"automation"})).job
 await checkpoint({children:childrenWith(step,{kind:"penetration",id:job.id,requestId:step.requestId,status:job.status})})
 const refs=[{kind:"penetration",id:job.id,label:step.id==="baseline"?"基线检测":"发布后复测",url:workspace(run,"penetration",job.id)}]
 if(job.status==="succeeded" && job.result && job.completedSlots===job.totalSlots)return done(`${job.completedSlots} 个检测单元已完成`,refs,{...step.data,result:job.result,historyRecordId:job.historyRecordId})
 if(["failed","blocked","cancelled","partial"].includes(job.status))return {...blocked(job.error||"检测尚有未完成单元，请在检测任务中恢复后继续"),outputRefs:refs}
 return {...running(`检测已完成 ${job.completedSlots}/${job.totalSlots}`),outputRefs:refs}
}
async function strategy(run:GeoWorkflowRun,step:GeoWorkflowStep,checkpoint:GeoWorkflowCheckpoint):Promise<GeoWorkflowStepResult> {
 const job=await background(run,step,checkpoint,"keywordStrategy",async()=>{
   const client=await currentClient(run),saved=client.keywordStrategy
   const kb=normalizeClientKnowledgeBase(client.knowledgeBase,{subjectType:client.subjectType,subjectName:client.ourBrand||client.name,aliases:client.brandAliases})
   const items=(kind:string)=>kb.assets.filter(asset=>asset.kind===kind).map((asset,index)=>({id:asset.id||String(index),text:asset.content,enabled:true,confidence:"medium"}))
   const profile=saved?.extractedProfile || {project_name:client.name,subject_type:client.subjectType,industry:client.industry,audience:saved?.audience||"",product_description:saved?.productDesc||kb.assets.filter(asset=>["product","service"].includes(asset.kind)).map(asset=>asset.content).join("\n"),advantages:items("advantage"),weaknesses:items("boundary"),pain_points:[],scenes:[],competitors:client.competitors.map((text,index)=>({id:String(index),text,enabled:true,confidence:"medium"})),terms:[]}
   return {profile,knowledgeBase:kb,strategySettings:{geo_goals:run.input.goal||saved?.geoGoals||""}}
 })
 const refs=[{kind:"strategy",id:job.outputRecordId||job.id,label:"关键词策略",url:workspace(run,"keyword",job.id)}]
 if(job.status==="succeeded")return done("关键词策略已保存",refs,{...step.data,result:job.result})
 return ["failed","cancelled"].includes(job.status)?{...blocked(job.error||"策略生成失败"),outputRefs:refs}:{...running(job.stage),outputRefs:refs}
}
async function planning(run:GeoWorkflowRun,step:GeoWorkflowStep):Promise<GeoWorkflowStepResult> {
 const strategy=run.steps.find(step=>step.id==="strategy")?.data.result as GeoStrategyPlan|undefined
 const tasks=run.articleTasks?.length ? run.articleTasks
   : run.articleTasks ? strategyKeywordTasks(strategy)
   : questionList(run).map(question=>({question,matchedAdvantage:resolveQuestionAdvantage({question},extractQuestionAdvantages(strategy))}))
 const revision = run.mandate && run.mandate.round > 1
 const count = revision ? 1 : run.input.articleCount || 1
 const allocationScope = revision ? step.requestId : run.id
 const plannedDate = revision ? shanghaiDateOnly() : run.input.dateFrom || shanghaiDateOnly()
 if(!tasks.length)return blocked("没有可用于发文的选题")
 const allocations=(run.input.platforms||[]).map(platform=>{
   const questionTasks=Array.from({length:count},(_,index)=>({...tasks[index%tasks.length]}))
   return {platform,plannedDate,questions:questionTasks.map(task=>task.question),questionTasks,requestId:workflowRequestId(allocationScope,`content:${platform}`)}
 })
 return done(`已规划 ${allocations.length} 个平台、${allocations.length*count} 篇独立稿件`,[{kind:"publishing_plan",id:`${run.id}_planning`,label:"本次执行安排",url:workflowResultUrl(run)}],{allocations,sourceStrategyId:run.steps.find(step=>step.id==="strategy")?.outputRefs[0]?.id,note:"按本次授权文章数量安排，不调整客户商业预算"})
}
async function content(run:GeoWorkflowRun,step:GeoWorkflowStep,checkpoint:GeoWorkflowCheckpoint):Promise<GeoWorkflowStepResult> {
 const payload=await payloadOnce(step,checkpoint,async()=>{
   const client=await currentClient(run),saved=run.clientSnapshot.articleGeneration
   const settings=workflowArticleSettings(run.clientSnapshot),subjectType=getClientSubjectType(client)
   const strategy=run.steps.find(item=>item.id==="strategy")?.data.result as GeoStrategyPlan|undefined
   const knowledgeBase=normalizeClientKnowledgeBase(client.knowledgeBase,{subjectType,subjectName:client.ourBrand||client.name,aliases:client.brandAliases})
   const allocations=(run.steps.find(item=>item.id==="planning")?.data.allocations||[]) as Array<{platform:string;questions:string[];questionTasks?:ArticleBatchQuestionTask[];requestId:string}>
   const batches=allocations.map(allocation=>{
     const profile=resolvePublishingPlatformProfile({platformKey:allocation.platform,platformName:allocation.platform,contentType:"article"})
     const sourceTasks:ArticleBatchQuestionTask[]=allocation.questionTasks || allocation.questions.map(question=>({question,matchedAdvantage:resolveQuestionAdvantage({question},extractQuestionAdvantages(strategy))}))
     const questionTasks:ArticleBatchQuestionTask[]=sourceTasks.map(task=>({...task,targetPlatform:profile.geoPlatform,promptKey:task.promptKey||settings.promptKey}))
     const basePayload={...settings,outputKind:"article" as const,modelProvider:run.input.modelProvider!,model:run.input.model||"",coreQuestion:allocation.questions[0],keywords:"",region:knowledgeBase.regions.join("、"),business:[...knowledgeBase.products,...knowledgeBase.services].join("、")||strategy?.profile?.product_description||client.industry,advantages:"",comparisonBrands:saved?.comparisonBrands||[],audience:knowledgeBase.audiences.join("、")||strategy?.profile?.audience||"",extraRequirements:[profile.generationHint,run.input.goal].filter(Boolean).join("\n"),clientName:client.name,brandName:client.ourBrand||run.clientName,subjectType,subjectContext:subjectType==="person"?formatPersonSubjectContext(client.personProfile):"",industry:client.industry,website:client.website,knowledgeBase}
     return {requestId:allocation.requestId,clientId:run.clientId,promptTitle:`${profile.label} · ${getArticlePromptOption(settings.promptKey)?.title||"文章"}`,count:questionTasks.length,topicMode:"questions",questionTasks,similarityRetry:false,basePayload,platform:allocation.platform}
   })
   return {batches}
 })
 const batches=payload.batches as Array<CreateArticleBatchInput & {platform:string}>
 const refs:GeoWorkflowOutputRef[]=[],mappings:Array<{platform:string;batchId:string}>=[]
 let pending=false,issue="",manualReview=false
 for(const payload of batches) {
   let stored=await findStoredArticleBatchByRequest(run.actorUserId,payload.requestId)
   if(!stored) {
     const {platform,...input}=payload;void platform
     const result=await createArticleBatch(input,{actorUserId:run.actorUserId,billingUserId:run.billingUserId,runtimeUserId:run.billingUserId,workspaceOwnerUserId:run.ownerUserId,teamId:run.teamId,allowSingle:true})
     if(!result.ok){const error=await result.response.json();throw new Error(String(error.error||"文章批次提交失败"))}
     stored=await getOwnedStoredArticleBatch(result.batch.id,run.actorUserId)
   }
   if(!stored)throw new Error("文章批次记录缺失")
   if(step.data.resumeRequested===true && stored.items.some(item=>item.status==="failed")) {
     const failed=stored.items.filter(item=>item.status==="failed")
     const refundable=await Promise.all(failed.map(item=>item.jobId?getBackgroundJob(item.jobId,run.actorUserId):null))
     if(refundable.every(job=>!job || job.creditsRefunded===true)) {
       const retried=await retryFailedArticleBatchItems(stored.id,run.actorUserId)
       if(!retried.ok){const error=await retried.response.json();throw new Error(String(error.error||"失败文章重试未提交"))}
     }
   }
   const batch=await getArticleBatch(stored.id,run.actorUserId)
   if(!batch)throw new Error("文章批次记录缺失")
   await checkpoint({children:childrenWith(step,{kind:"articleBatch",id:batch.id,requestId:payload.requestId,status:batch.status})})
   refs.push({kind:"article_batch",id:batch.id,label:`${articlePlatformLabel(payload.platform)} 稿件`,url:workspace(run,"article",batch.id)})
   mappings.push({platform:payload.platform,batchId:batch.id})
   if(!["succeeded","partial","failed","cancelled"].includes(batch.status))pending=true
   else if(batch.status!=="succeeded" || batch.items.some(item=>item.qualityStatus==="review_required")) {
     const reviewable = run.mandate && batch.items.length > 0
       && batch.items.every(item => item.status === "succeeded" && item.hasDraft)
       && batch.items.some(item => item.qualityStatus === "review_required")
     if (reviewable && run.mandate?.handoffRequested) manualReview = true
     else issue = reviewable ? "稿件待人工复核，请申请接手，在发布素材中核对并保存。" : "部分稿件未通过质量检查，请在文章批次中处理后继续"
   }
 }
 await checkpoint({data:{...step.data,batches:mappings,resumeRequested:false},outputRefs:refs})
 if(pending)return {...running("正在按问题与平台生成文章"),outputRefs:refs}
 if(issue)return {...blocked(issue),outputRefs:refs}
 if(manualReview)return done("稿件待人工复核，将转入发布素材供接手编辑",refs,{...step.data,batches:mappings,manualReview:true})
 return done("各平台稿件已生成并通过质量检查",refs,{...step.data,batches:mappings})
}
async function transfer(run:GeoWorkflowRun,step:GeoWorkflowStep,checkpoint:GeoWorkflowCheckpoint):Promise<GeoWorkflowStepResult> {
 const mappings=run.steps.find(item=>item.id==="content")?.data.batches as Array<{platform:string;batchId:string}>
 const imported:Array<{platform:string;articleIds:string[];batchId:string}>=[],refs:GeoWorkflowOutputRef[]=[]
 for(const mapping of mappings||[]) {
   const result=await importProductionArticles(run.actorUserId,{kind:"batch",batchId:mapping.batchId,variant:"original"})
   imported.push({...mapping,articleIds:result.articleIds})
   refs.push(...result.articleIds.map(id=>({kind:"publishing_article",id,label:`${articlePlatformLabel(mapping.platform)} 发布素材`,url:`${buildPublishingWorkspaceUrl(run.clientId,run.teamId)}&${new URLSearchParams({article:id,tab:"articles"})}`})))
   await checkpoint({data:{...step.data,imported},outputRefs:refs})
 }
 if(!imported.length)return blocked("没有可转入发布的文章")
 return done("稿件已转入发布素材库",refs,{...step.data,imported})
}
async function publishOwned(run:GeoWorkflowRun,step:GeoWorkflowStep,checkpoint:GeoWorkflowCheckpoint):Promise<GeoWorkflowStepResult> {
 const snapshots=await publishingService().request(run.actorUserId,"state") as PublishingSnapshot
 const accounts=(run.input.accountIds||[]).map(id=>snapshots.accounts.find(account=>account.id===id))
 if(accounts.some(account=>!account))return blocked("授权账号已被移除，请检查发布账号")
 const imported=run.steps.find(item=>item.id==="transfer")?.data.imported as Array<{platform:string;articleIds:string[]}>
 const batches=(step.data.batches||[]) as Array<{id:string;requestId:string}>
 for(const account of accounts) {
   if(!account)continue
   const profile=resolvePublishingPlatformProfile({platformKey:account.platform,platformName:account.platform,contentType:"article"})
   const articles=imported.filter(item=>resolvePublishingPlatformProfile({platformKey:item.platform,platformName:item.platform,contentType:"article"}).geoPlatform===profile.geoPlatform).flatMap(item=>item.articleIds)
   if(!articles.length)return blocked(`${account.label} 没有对应平台的稿件，请检查平台范围`)
   const requestId=workflowRequestId(step.requestId,account.id)
   if(!batches.some(item=>item.requestId===requestId)) {
     const result=await lookupPublishingBatch(run,requestId)||await publishingService().request(run.actorUserId,"batch.create",{requestKey:requestId,accountIds:[account.id],articleIds:articles,mode:"publish",clientId:run.clientId,teamId:run.teamId}) as {id:string}
     batches.push({id:result.id,requestId})
     await checkpoint({data:{...step.data,batches},children:childrenWith(step,{kind:"publishingBatch",id:result.id,requestId})})
   }
 }
 const tasks:PublishingTask[]=[]
 for(const batch of batches) {
   const found=await lookupPublishingBatch(run,batch.requestId)
   if(!found||found.id!==batch.id||!found.tasks.length)return blocked("发布批次记录缺失，请在发布台核对原任务")
   tasks.push(...found.tasks)
 }
 const refs=tasks.map(task=>({kind:"publishing_task",id:task.id,label:task.title,url:task.remote_url||`${buildPublishingWorkspaceUrl(run.clientId,run.teamId)}&tab=tasks`,status:task.state}))
 const receipts=tasks.filter(task=>task.state==="published"&&task.remote_url).map(task=>({id:task.id,url:task.remote_url,platform:task.platform,publishedAt:task.published_at}))
 await checkpoint({data:{...step.data,batches,receipts,taskIds:tasks.map(task=>task.id)},outputRefs:refs})
 if(tasks.length && tasks.every(task=>task.state==="published"&&task.remote_url))return done("自有账号发布回执已核验",refs,{...step.data,receipts,confirmedAt:new Date().toISOString()})
 if(tasks.some(task=>["failed","cancelled","rejected","blocked","draft"].includes(task.state)))return {...blocked("部分发布任务失败或已停止，请在发布台处理原任务后继续"),outputRefs:refs}
 const login=tasks.some(task=>task.state==="waiting_login")
 return {status:"waiting",message:login?"等待账号登录恢复，原发布任务保留":"等待平台发布审核或回执核验",delayMs:15000,outputRefs:refs}
}
async function publishNews(run:GeoWorkflowRun,step:GeoWorkflowStep,checkpoint:GeoWorkflowCheckpoint):Promise<GeoWorkflowStepResult> {
 let orderId=String(step.data.orderId||await findMediaOrderByRequest({ownerUserId:run.ownerUserId,clientId:run.clientId},step.requestId)||"")
 if(!orderId) {
   const payload=await payloadOnce(step,checkpoint,async()=>{
     const content=run.steps.find(item=>item.id==="content"),child=content?.children.find(item=>item.kind==="articleBatch")
     const batch=child && await getOwnedStoredArticleBatch(child.id,run.actorUserId),article=batch?.items.find(item=>item.status==="succeeded"&&item.markdown)
     if(!article?.markdown)throw new Error("缺少已通过质检的新闻成稿")
     return {requestKey:step.requestId,kind:"news",title:article.title||article.topic,body:article.markdown,channelIds:run.input.mediaIds,confirmed:true}
   })
   const route=await import("@/app/api/account/premium/[clientId]/media/route")
   const query=run.teamId?`?teamId=${encodeURIComponent(run.teamId)}`:""
   const result=await callRoute(`/api/account/premium/${run.clientId}/media${query}`,request=>route.POST(request,{params:Promise.resolve({clientId:run.clientId})}),payload)
   orderId=String(result.orderId)
 }
 await checkpoint({data:{...step.data,orderId},children:childrenWith(step,{kind:"mediaOrder",id:orderId,requestId:step.requestId})})
 const order=await getMediaOrder({ownerUserId:run.ownerUserId,clientId:run.clientId},orderId)
 const refs=order.items.map(item=>({kind:"media_receipt",id:item.id,label:item.name,url:item.url||buildPremiumWorkspaceUrl("media",run.clientId,run.teamId),status:item.state}))
 const receipts=order.items.filter(item=>item.state==="published"&&item.url).map(item=>({id:item.id,url:item.url,platform:item.name}))
 const pending=order.items.filter(item=>!["published","rejected"].includes(item.state)).length
 await checkpoint({data:{...step.data,orderId,receipts,rejected:order.items.filter(item=>item.state==="rejected").map(item=>({id:item.id,note:item.note}))},outputRefs:refs})
 if(pending)return {status:"waiting",message:`新闻回执：${receipts.length} 已发布，${order.items.length-pending-receipts.length} 被拒，${pending} 待运营确认`,delayMs:30000,outputRefs:refs}
 if(!receipts.length)return {...blocked("新闻栏目全部被拒，次数已按原回执规则释放；没有可用于复测的发布记录"),outputRefs:refs}
 return done(`新闻回执已收齐：${receipts.length} 已发布，${order.items.length-receipts.length} 被拒并释放次数`,refs,{...step.data,confirmedAt:new Date().toISOString()})
}
async function report(run:GeoWorkflowRun,step:GeoWorkflowStep,checkpoint:GeoWorkflowCheckpoint):Promise<GeoWorkflowStepResult> {
 const payload=await payloadOnce(step,checkpoint,()=>{
   const selected=run.steps.find(item=>item.id===(run.input.publishMode==="drafts"?"baseline":"retest"))
   const penetration=selected?.data.result as PenetrationResult|undefined
   if(!penetration)throw new Error("缺少已完成的检测结果，报告尚未生成")
   return {requestId:step.requestId,teamId:run.teamId,input:{kind:"penetration",detail:"full",client:run.clientSnapshot,penetration}}
 })
 const jobId=step.children.find(child=>child.kind==="report")?.id || jobIdFromRequest("rjob",run.actorUserId,step.requestId)
 let job=await getCommercialReportJob(jobId,run.ownerUserId)
 if(!job) {
   const route=await import("@/app/api/reports/jobs/route")
   const result=await callRoute("/api/reports/jobs",route.POST,payload)
   job=await getCommercialReportJob(String(result.id),run.ownerUserId)
 }
 if(!job)throw new Error("报告任务尚未建立")
 await checkpoint({children:childrenWith(step,{kind:"report",id:job.id,requestId:step.requestId,status:job.status})})
 const refs=[{kind:"report",id:job.id,label:run.input.publishMode==="drafts"?"基线准备报告":"发布后检测报告",url:`/api/reports/jobs/${job.id}/download`}]
 if(job.status==="succeeded") {
   const file=await getCommercialReportFile(job.id,run.ownerUserId)
   if(!file?.fileSize)return {...blocked("报告任务已完成，但文件尚未可读，请检查原报告任务"),outputRefs:refs}
   return done("报告文件已生成",refs,{...step.data,baselineJobId:run.steps.find(item=>item.id==="baseline")?.children[0]?.id,retestJobId:run.steps.find(item=>item.id==="retest")?.children[0]?.id,receipts:run.steps.find(item=>item.id==="publishing")?.data.receipts||[],scope:run.input.publishMode==="drafts"?"prepared":"closed_loop"})
 }
 if(["failed","cancelled"].includes(job.status))return {...blocked(job.error||"报告生成未完成"),outputRefs:refs}
 return {...running(job.stage),outputRefs:refs}
}
async function execute(run:GeoWorkflowRun,step:GeoWorkflowStep,checkpoint:GeoWorkflowCheckpoint):Promise<GeoWorkflowStepResult> {
 switch(step.id) {
   case "knowledge":return knowledge(run,step,checkpoint)
   case "questions":return questions(run,step,checkpoint)
   case "baseline":case "retest":return detection(run,step,checkpoint)
   case "strategy":return strategy(run,step,checkpoint)
   case "planning":return planning(run,step)
   case "content":return content(run,step,checkpoint)
   case "transfer":return transfer(run,step,checkpoint)
   case "publishing": {
     if(!run.input.publishAuthorized)return blocked("本次发布范围尚未确认")
     const publicationStart=run.input.dateFrom?Date.parse(`${run.input.dateFrom}T00:00:00+08:00`):0
     if(publicationStart>Date.now())return {status:"waiting",message:`稿件已就绪，等待 ${run.input.dateFrom}（北京时间）开始发布`,delayMs:Math.min(publicationStart-Date.now(),86400000),data:{...step.data,dueAt:new Date(publicationStart).toISOString()}}
     return run.input.publishMode==="news"?publishNews(run,step,checkpoint):publishOwned(run,step,checkpoint)
   }
   case "delay": {
     const publication=run.steps.find(item=>item.id==="publishing")
     if(!publication?.data.confirmedAt)return blocked("发布回执尚未确认，复测尚未开始计时")
     const since = String(step.data.observeFrom || publication.data.confirmedAt)
     const due = Date.parse(since) + (run.input.retestDelayHours ?? 72) * 3600000
     const data = { ...step.data, dueAt: new Date(due).toISOString() }
     if(Date.now()<due)return {status:"waiting",message:`等待至 ${new Date(due).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false})}（北京时间）复测`,delayMs:Math.min(due-Date.now(),86400000),data}
     return done("已达到本轮复测时间",[],data)
   }
   case "report":return report(run,step,checkpoint)
   case "imageText":case "site":return (await import("./extensions")).executeWorkflowExtension(run,step,checkpoint)
 }
}
async function cancel(run:GeoWorkflowRun,step:GeoWorkflowStep):Promise<boolean> {
 if(step.id==="imageText"||step.id==="site")return (await import("./extensions")).cancelWorkflowExtension(run,step)
 const children=[...step.children]
 // Discover child work submitted immediately before a process crash using its stable request.
 if(step.id==="knowledge"&&run.input.knowledge?.mode==="import"&&step.startedAt) {
   const attempt=Number(step.data.attempt||0),requestId=attempt?workflowRequestId(step.requestId,`retry_${attempt}`):step.requestId
   const record=await findKnowledgeImportByRequest(run.actorUserId,requestId)
   const job=record?.backgroundJobId?await getBackgroundJob(record.backgroundJobId,run.actorUserId):await getBackgroundJobByRequest(run.actorUserId,"knowledgeImport",requestId)
   if(job&&!children.some(child=>child.id===job.id))children.push({kind:"background",id:job.id,requestId})
 }
 if(step.data.payload && ["questions","strategy"].includes(step.id)) {
   const kind=step.id==="questions"?"queryGeneration":"keywordStrategy",attempt=Number(step.data.attempt||0)
   const requestId=attempt?workflowRequestId(step.requestId,`retry_${attempt}`):step.requestId
   const job=await getBackgroundJobByRequest(run.actorUserId,kind,requestId)
   if(job&&!children.some(child=>child.id===job.id))children.push({kind:"background",id:job.id,requestId})
 }
 if(step.id==="content")for(const input of (object(step.data.payload).batches||[]) as Array<{requestId:string}>) {
   const batch=await findStoredArticleBatchByRequest(run.actorUserId,input.requestId)
   if(batch&&!children.some(child=>child.id===batch.id))children.push({kind:"articleBatch",id:batch.id,requestId:input.requestId})
 }
 if(step.data.payload&&(step.id==="baseline"||step.id==="retest")) {
   const id=jobIdFromRequest("pjob",run.actorUserId,step.requestId)
   if(await getPenetrationJob(id,run.actorUserId))children.push({kind:"penetration",id,requestId:step.requestId})
 }
 if(step.data.payload&&step.id==="report") {
   const id=jobIdFromRequest("rjob",run.actorUserId,step.requestId)
   if(await getCommercialReportJob(id,run.ownerUserId))children.push({kind:"report",id,requestId:step.requestId})
 }
 if(step.id==="publishing"&&step.startedAt) {
   if(run.input.publishMode==="owned")for(const accountId of run.input.accountIds||[]) {
     const requestId=workflowRequestId(step.requestId,accountId),batch=await lookupPublishingBatch(run,requestId)
     if(batch&&!children.some(child=>child.id===batch.id))children.push({kind:"publishingBatch",id:batch.id,requestId})
   }
   if(run.input.publishMode==="news") {
     const id=await findMediaOrderByRequest({ownerUserId:run.ownerUserId,clientId:run.clientId},step.requestId)
     if(id&&!children.some(child=>child.id===id))children.push({kind:"mediaOrder",id,requestId:step.requestId})
   }
 }
 let settled=true
 for(const child of [...new Map(children.map(child=>[child.id,child])).values()]) {
   if(child.kind==="background") {
     const job=await cancelBackgroundJob(child.id,run.actorUserId)
     if(!job||!["succeeded","failed","cancelled"].includes(job.status)||(job.status!=="succeeded"&&!job.creditsRefunded))settled=false
   }
   if(child.kind==="penetration") {
     const job=await cancelPenetrationJob(child.id,run.actorUserId)
     if(!job||!["succeeded","blocked","failed","cancelled"].includes(job.status))settled=false
   }
   if(child.kind==="report") {
     const job=await cancelCommercialReportJob(child.id,run.ownerUserId)
     if(!job||!["succeeded","failed","cancelled"].includes(job.status)||(job.status!=="succeeded"&&(job.creditCost??0)>0&&!job.creditsRefunded))settled=false
   }
   if(child.kind==="articleBatch") {
     const batch=await cancelArticleBatch(child.id,run.actorUserId)
     if(!batch||! ["succeeded","partial","failed","cancelled"].includes(batch.status))settled=false
     const stored=await getOwnedStoredArticleBatch(child.id,run.actorUserId)
     for(const item of stored?.items||[])if(item.jobId) {
       const job=await cancelBackgroundJob(item.jobId,run.actorUserId)
       if(!job||!["succeeded","failed","cancelled"].includes(job.status)||(job.status!=="succeeded"&&!job.creditsRefunded))settled=false
     }
   }
   if(child.kind==="publishingBatch") {
     const batch=await lookupPublishingBatch(run,child.requestId)
     if(!batch||batch.id!==child.id){settled=false;continue}
     for(const task of batch.tasks) {
       if(["published","draft","failed","cancelled","rejected","blocked"].includes(task.state))continue
       if(!["queued","retry_wait","waiting_login"].includes(task.state)){settled=false;continue}
       try {await publishingService().request(run.actorUserId,"task.action",{id:task.id,action:"cancel"})}
       catch {settled=false}
     }
   }
   if(child.kind==="mediaOrder") {
     const order=await getMediaOrder({ownerUserId:run.ownerUserId,clientId:run.clientId},child.id)
     if(order.items.some(item=>!["published","rejected"].includes(item.state)))settled=false
   }
 }
 return settled
}
export const businessDependencies:GeoWorkflowDependencies={
 execute:(run,step,checkpoint)=>runWithAgentActor({userId:run.actorUserId,tokenId:`internal-workflow:${run.id}`,traceId:step.requestId},()=>execute(run,step,checkpoint)),
 cancel:(run,step)=>runWithAgentActor({userId:run.actorUserId,tokenId:`internal-workflow:${run.id}`,traceId:step.requestId},()=>cancel(run,step)),
}
