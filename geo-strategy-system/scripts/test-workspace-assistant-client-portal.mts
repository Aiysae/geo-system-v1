import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { NextRequest } from "next/server"
import type { Client } from "../src/types"
import type { AssistantConversation } from "../src/lib/workspace-assistant/types"

const dir = await fs.mkdtemp(path.join(os.tmpdir(),"tutu-delivery-"))
process.env.KV_BACKEND="file"
process.env.LOCAL_KV_FILE=path.join(dir,"kv.json")
for (const name of ["WORKSPACE","TEAM","PENETRATION_HISTORY","SYSTEM_OUTPUT"]) {
  process.env[name+"_STORE"]="file"
  process.env[name+"_FILE"]=path.join(dir,name+".json")
}
process.env.AUTH_SECRET="private-fixture-secret-for-delivery-assistant-checks"
delete process.env.DATABASE_URL
const {createUser}=await import("../src/lib/auth")
const {runWithAgentActor}=await import("../src/lib/agent/actor-context")
const {createWorkspaceClient,mutateWorkspaceClientLatest}=await import("../src/lib/workspace-store")
const {saveClientAccountLink,setClientAccountPermissions,setClientAccountStatus}=await import("../src/lib/client-accounts")
const {buildPenetrationBatchResult}=await import("../src/lib/penetration/result-merge")
const {buildPenetrationHistoryRecord,savePenetrationHistoryRecord}=await import("../src/lib/penetration/history-store")
const {penetrationHistoryActionId,setActionPublications}=await import("../src/lib/client-feedback/publication")
const {saveClientExecutionAction,getClientExecutionProfile,feedbackPeriodForDate,saveClientFeedbackReport}=await import("../src/lib/client-feedback/store")
const {createClientFeedbackReport}=await import("../src/lib/client-feedback/report-service")
const {GET,POST}=await import("../src/app/api/workspace-assistant/route")
const {assistantScope}=await import("../src/lib/workspace-assistant/access")
try {
  const owner=await createUser({email:"delivery-owner@example.com",password:"DeliveryTest123"})
  const customer=await createUser({email:"delivery-customer@example.com",password:"DeliveryTest123"})
  const now=new Date().toISOString()
  const client:Client={id:"client-delivery-fixture",name:"限定交付企业",ourBrand:"限定交付",subjectType:"brand",brandAliases:[],competitors:[],industry:"服务",questions:["这个供应商如何？"],selectedModels:["qwen"],website:"https://example.com",createdAt:now,updatedAt:now}
  await createWorkspaceClient(owner.id,client)
  const grant=await saveClientAccountLink({userId:customer.id,ownerUserId:owner.id,clientId:client.id,clientName:client.name,operatorUserId:owner.id})
  const context={clientId:client.id,ownerUserId:owner.id,actorUserId:owner.id}
  await saveClientExecutionAction({...context,value:{title:"仅限内部的检查",visibility:"internal",description:"SECRET_INTERNAL",occurredAt:now,status:"completed"}})
  const visible=await saveClientExecutionAction({...context,value:{title:"客户可见交付",description:"工作已交付",occurredAt:now,status:"completed",visibility:"client"}})
  await setActionPublications({...context,operatorUserId:owner.id,actionIds:[visible.id],publication:"full"})
  const profile=await getClientExecutionProfile(owner.id,client.id)
  const reportBase={...context,client,profile}
  const published=(await createClientFeedbackReport({...reportBase,period:feedbackPeriodForDate(profile,"weekly"),publish:true})).report
  await saveClientFeedbackReport({...published,snapshot:{...published.snapshot,reportTitle:"正式周报",executiveSummary:["客户有权阅读的正文"]}})
  const draft=(await createClientFeedbackReport({...reportBase,period:feedbackPeriodForDate(profile,"monthly"),publish:false})).report
  await saveClientFeedbackReport({...draft,snapshot:{...draft.snapshot,reportTitle:"尚未公开的草稿"}})
  const detection=buildPenetrationBatchResult({operation:"replace",incomingByModel:{qwen:[{question:client.questions[0],answer:"RAW_CLIENT_ANSWER",mentionedBrands:[client.ourBrand],topRecommended:client.ourBrand,hitOur:true,extraction:{status:"succeeded",attempts:1,version:2}}]},ourBrand:client.ourBrand,brandAliases:[],competitors:[],subjectType:"brand",generatedAt:now})
  const record=buildPenetrationHistoryRecord({id:"pjob-delivery-history",actorUserId:owner.id,request:{clientId:client.id,clientName:client.name,subjectType:"brand",ourBrand:client.ourBrand,brandAliases:[],industry:client.industry,website:client.website,questions:client.questions,competitors:[],models:["qwen"],activeModels:["qwen"],skippedModels:[],operation:"replace"},status:"succeeded",result:detection,completedSlots:1,totalSlots:1,createdAt:now,completedAt:now})
  await savePenetrationHistoryRecord(owner.id,record)
  const historyAction=penetrationHistoryActionId(record.id)
  const publishHistory=(publication:"internal"|"full")=>setActionPublications({...context,operatorUserId:owner.id,actionIds:[historyAction],publication})
  const actor={userId:customer.id,tokenId:"portal-test",traceId:"portal-test"}
  let latest:AssistantConversation|undefined
  async function turn(text:string,id=randomUUID(),replyTo=latest?.messages.at(-1)?.id) {
    const req=new NextRequest("http://localhost/api/workspace-assistant",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({clientId:client.id,message:text,requestId:id,replyTo})})
    const r=await runWithAgentActor(actor,()=>POST(req))
    const payload=await r.json()
    assert.equal(r.status,200,JSON.stringify(payload))
    latest=payload.conversation
    return latest!.messages.at(-1)!.text
  }
  async function read() {
    const r=await runWithAgentActor(actor,()=>GET(new NextRequest("http://localhost/api/workspace-assistant?clientId="+client.id)))
    return {status:r.status,body:JSON.stringify(await r.json())}
  }
  assert.match(await turn("查看已发布报告"),/正式周报/u)
  assert.match(await turn("看第一份"),/客户有权阅读的正文/u)
  assert.doesNotMatch((await read()).body,/尚未公开的草稿/u)
  await saveClientFeedbackReport({...published,status:"draft"})
  assert.doesNotMatch((await read()).body,/正式周报|客户有权阅读的正文/u)
  assert.match(await turn("查看执行反馈"),/客户可见交付/u)
  assert.doesNotMatch((await read()).body,/仅限内部的检查|SECRET_INTERNAL/u)
  assert.match(await turn("查看生效发布规划"),/没有.*生效发布规划/u)
  assert.match(await turn("列出检测记录"),/没有对你开放/u)
  await publishHistory("full")
  assert.match(await turn("列出检测记录"),/限定交付/u)
  assert.match(await turn("查看第一条检测记录的原始回答"),/RAW_CLIENT_ANSWER/u)
  await publishHistory("internal")
  assert.doesNotMatch((await read()).body,/RAW_CLIENT_ANSWER/u)
  await publishHistory("full")
  assert.match(await turn("发起检测要多少积分"),/预计[\s\S]*积分[\s\S]*询价/u)
  assert.match(await turn("确认执行"),/没有.*待执行/u)
  assert.match(await turn("检测问题改为：新的检测问题如何比较？"),/确认执行/u)
  const confId=randomUUID(), receiptId=latest!.messages.at(-1)!.id
  assert.match(await turn("确认执行",confId,receiptId),/设置已保存/u)
  assert.match(await turn("确认执行",confId,receiptId),/设置已保存/u)
  assert.match(await turn("查看检测设置"),/新的检测问题/u)
  assert.match(await turn("请不要修改检测模型"),/取消待确认/u)
  assert.match(await turn("取消当前检测"),/还没有提交/u)
  assert.match(await turn("给采购写两篇文章"),/当前客户交付面板/u)
  const replaceSettings=(questions:string[],selectedModels:Client["selectedModels"])=>mutateWorkspaceClientLatest({userId:owner.id,clientId:client.id,mutate:()=>({patch:{questions,selectedModels}})})
  await replaceSettings([],[])
  assert.match(await turn("发起检测"),/哪个模型/u)
  assert.match(await turn("豆包"),/检测问题/u)
  assert.match(await turn("如何评估供应商？"),/如何评估供应商[\s\S]*确认执行/u)
  assert.match(await turn("取消当前检测"),/取消这个待确认/u)
  await replaceSettings(["旧问题"],["qwen"])
  assert.match(await turn("发起检测"),/旧问题/u)
  await replaceSettings(["已更新的问题"],["qwen"])
  assert.match(await turn("确认执行"),/已更新的问题[\s\S]*确认执行/u)
  assert.equal(latest!.nativeRunning,false)
  await setClientAccountPermissions({userId:customer.id,operatorUserId:owner.id,permissionKeys:["feedback.view","penetration.view"],penetrationResultDetail:"summary"})
  assert.doesNotMatch((await read()).body,/新的检测问题|RAW_CLIENT_ANSWER/u)
  assert.match(await turn("发起检测"),/仅支持查看|权限/u)
  assert.match(await turn("查看最新检测的原始回答"),/概览/u)
  await assert.rejects(assistantScope(customer.id,"client-other"),/已授权/u)
  await assert.rejects(assistantScope(customer.id,client.id,undefined,true),/交付面板/u)
  await setClientAccountPermissions({userId:customer.id,operatorUserId:owner.id,permissionKeys:grant.permissionKeys,penetrationResultDetail:"full"})
  await setClientAccountStatus({userId:customer.id,status:"suspended",operatorUserId:owner.id})
  assert.equal((await read()).status,403)
  console.log("PASS 客户交付对话：已发布报告、反馈、发布规划、原始回答的可见性与即时撤回、检测询价、确认保存、幂等、租户隔离及账号暂停")
} finally {await fs.rm(dir,{recursive:true,force:true})}
