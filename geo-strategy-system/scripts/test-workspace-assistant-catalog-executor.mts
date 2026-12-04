import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp,rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

const folder = await mkdtemp(path.join(tmpdir(),"tutu-catalog-actions-"))
Object.assign(process.env,{
  DATABASE_URL:"", WORKSPACE_STORE:"file", KV_BACKEND:"file", TEAM_STORE:"file", TASK_CENTER_STORE:"kv",
  WORKSPACE_FILE:path.join(folder,"clients.json"), LOCAL_KV_FILE:path.join(folder,"kv.json"), TEAM_FILE:path.join(folder,"team.json"),
  PENETRATION_HISTORY_STORE:"file", PENETRATION_HISTORY_FILE:path.join(folder,"history.json"),
  LOCAL_PUBLISHER_DATA_DIR:path.join(folder,"publishing"), LOCAL_PUBLISHER_SOCKET:"", GEO_LOCAL_PUBLISHING:"1",
  SYSTEM_OUTPUT_STORE:"file", SYSTEM_OUTPUT_FILE:path.join(folder,"outputs.json"),
})
try {
  const { catalogExecute,catalogPreview,catalogTask } = await import("../src/lib/workspace-assistant/catalog-executor")
  const { catalogResult,localResultLink } = await import("../src/lib/workspace-assistant/catalog-result")
  const { createUser } = await import("../src/lib/auth")
  const { createWorkspaceClient,getWorkspaceClientSections } = await import("../src/lib/workspace-store")
  const { taskCenterTaskId,upsertTaskCenterTask } = await import("../src/lib/task-center/store")
  const { createTeam,saveTeamMember,saveTeamClientShare } = await import("../src/lib/team-store")
  const user = await createUser({email:"catalog@example.test",password:"Tutu-Run-8343"})
  const scope = {userId:user.id,ownerId:user.id,billingUserId:user.id,clientId:"fixture-org"}
  await createWorkspaceClient(user.id,{id:scope.clientId,name:"甲企业"})
  const other = {...scope,clientId:"other-org"}
  await createWorkspaceClient(user.id,{id:other.clientId,name:"乙企业"})
  const info = await catalogExecute(scope,"penetration.history.list",{},randomUUID())
  assert.match(info.text,/查询结果/u)
  await assert.rejects(catalogPreview(scope,"penetration.exclusions.update",{clientId:other.clientId,add:"乙企"},randomUUID()),/当前对话/u)
  const add = {add:"本企业确认排除品牌"}
  const id = randomUUID()
  const quote = await catalogPreview(scope,"penetration.exclusions.update",add,id)
  assert.equal(quote.credits,0)
  assert.match(quote.summary,/本企业确认排除品牌/u)
  const exclusions = async (clientId:string) => (await getWorkspaceClientSections(user.id,clientId,["core"]))?.sections.core?.excludedSubjects || []
  assert.deepEqual(await exclusions(scope.clientId),[])
  const result = await catalogExecute(scope,"penetration.exclusions.update",add,id)
  assert.match(result.text,/本企业确认排除品牌/u)
  assert.deepEqual(await exclusions(scope.clientId),[add.add])
  assert.deepEqual(await exclusions(other.clientId),[])
  assert.deepEqual(await catalogExecute(scope,"penetration.exclusions.update",add,id),result)
  await assert.rejects(catalogExecute(scope,"penetration.exclusions.update",{remove:add.add},id),/确认编号/u)
  const {publishingService} = await import("../src/lib/local-publishing/service")
  const publisher = publishingService()
  try {
    const create = {operation:"account.add",input:{platform:"DEMO_CSDN",label:"私人采购媒体账号"}}
    await catalogExecute(scope,"publishing.local.run",create,randomUUID())
    const state = await catalogExecute(scope,"publishing.local.read",{operation:"state"},randomUUID())
    const account = state.choices?.find(c => c.field === "accountIds" && c.label === "私人采购媒体账号")
    assert.ok(account)
    const group = {operation:"account.group",input:{id:account.id,groupName:"采购部"}}
    assert.match((await catalogPreview(scope,"publishing.local.run",group,randomUUID())).summary,/私人采购媒体账号[\s\S]*采购部/u)
    await catalogExecute(scope,"publishing.local.run",group,randomUUID())
    assert.match((await catalogExecute(scope,"publishing.local.read",{operation:"state"},randomUUID())).text,/采购部/u)
    for (const [client,title] of [[scope,"采购指南"],[other,"其他企业内部稿"]] as const) {
      await catalogExecute(client,"publishing.local.run",{operation:"article.save",input:{title,markdown:"这是该企业的发布稿件。"}},randomUUID())
    }
    const own = await catalogExecute(scope,"publishing.local.read",{operation:"state"},randomUUID())
    assert.match(own.text,/采购指南/u)
    assert.doesNotMatch(own.text,/其他企业内部稿/u)
    const foreign = (await catalogExecute(other,"publishing.local.read",{operation:"state"},randomUUID())).choices?.find(c => c.label === "其他企业内部稿")
    assert.ok(foreign)
    await assert.rejects(catalogExecute(scope,"publishing.local.read",{operation:"article.get",id:foreign.id},randomUUID()),/当前企业/u)
    await assert.rejects(catalogPreview(scope,"publishing.local.run",{operation:"batch.create",input:{accountIds:[account.id],articleIds:[foreign.id],mode:"publish"}},randomUUID()),/当前企业/u)
  } finally {
    if (publisher.watchdog) clearInterval(publisher.watchdog)
    publisher.child?.kill()
  }
  const team = await createTeam({ownerUserId:user.id,name:"测试团队"})
  const reader = await createUser({email:"reader@example.test",password:"Tutu-Reader-843"})
  await saveTeamMember({teamId:team.id,userId:reader.id,role:"member",permissionKeys:["client.view","penetration.view"],operatorUserId:user.id})
  await saveTeamClientShare({teamId:team.id,clientOwnerUserId:user.id,clientId:scope.clientId,clientName:"甲企业",scope:"all",operatorUserId:user.id})
  const readerScope = {...scope,userId:reader.id,teamId:team.id}
  assert.match((await catalogExecute(readerScope,"penetration.history.list",{},randomUUID())).text,/查询结果/u)
  await assert.rejects(catalogExecute(readerScope,"penetration.exclusions.update",{remove:add.add},randomUUID()),/权限|只能查看历史数据/u)
  const {handleDirectoryTurn} = await import("../src/lib/workspace-assistant/client-directory")
  const {emptyConversation} = await import("../src/lib/workspace-assistant/store")
  const {mutateWorkspaceClientLatest} = await import("../src/lib/workspace-store")
  const {saveVideoProductionItem,newVideoProductionId} = await import("../src/lib/video-production/store")
  const {normalizeVideoProductionSettings} = await import("../src/lib/video-production/options")
  const videoBatch = newVideoProductionId("vpb")
  const video = {id:newVideoProductionId("vpi"),batchId:videoBatch,clientId:scope.clientId,question:"为采购选型",advantage:"",settings:normalizeVideoProductionSettings({}),
    status:"succeeded" as const,dataOwnerUserId:user.id,createdByUserId:user.id,requestId:"video-test",createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),
    script:{perspective:"采购",title:"选型说明",coverTitle:"选型",coverImageBrief:"",description:"",tags:[],estimatedSeconds:10,segments:[
      {id:"seg-1",voiceover:"先确认量程，再比较精度。",subtitleKeywords:[],seconds:5}]}}
  await saveVideoProductionItem(video)
  await saveVideoProductionItem({...video,id:newVideoProductionId("vpi"),teamId:team.id,question:"团队专有视频"})
  const videos = await catalogExecute(scope,"video.list",{},randomUUID())
  assert.match(videos.text,/为采购选型/u)
  assert.doesNotMatch(videos.text,/团队专有视频/u)
  const videoResult = await catalogTask(scope,"video:"+videoBatch)
  assert.equal(videoResult.done,true)
  assert.match(videoResult.text,/先确认量程/u)
  assert.ok(!(await catalogTask(other,"video:"+videoBatch)).text.includes("量程"))
  assert.equal((await catalogTask(readerScope,"video:"+videoBatch)).done,true)
  assert.ok(!localResultLink("/api/account/premium/a/%2E%2E/b"))
  assert.ok(!localResultLink("//other.test/"))
  assert.ok(localResultLink("/api/account/premium/fixture-org/cards/files/file-1"))
  const profile = emptyConversation(other)
  assert.equal(await handleDirectoryTurn(profile,"修改品牌词库"),false)
  assert.equal(await handleDirectoryTurn(profile,"如果把当前企业行业改为钢铁呢？"),false)
  assert.equal(await handleDirectoryTurn(profile,"把当前企业的行业改成仪器，官网改成https://fixture.example.com"),true)
  const firstQuote = profile.messages.at(-1)!.id
  assert.match(profile.messages.at(-1)!.text,/仪器/u)
  assert.equal((await getWorkspaceClientSections(other.ownerId,other.clientId,["core"]))!.sections.core!.industry,"")
  await handleDirectoryTurn(profile,"确认修改","unrelated-id")
  assert.equal((await getWorkspaceClientSections(other.ownerId,other.clientId,["core"]))!.sections.core!.industry,"")
  await handleDirectoryTurn(profile,"确认修改",profile.messages.at(-1)!.id)
  const changed = (await getWorkspaceClientSections(other.ownerId,other.clientId,["core"]))!
  assert.equal(changed.sections.core!.website,"https://fixture.example.com/")
  assert.equal(changed.sections.core!.industry,"仪器")
  assert.equal(await handleDirectoryTurn(profile,"删除当前企业"),true)
  await mutateWorkspaceClientLatest({userId:other.ownerId,clientId:other.clientId,mutate:()=>({patch:{industry:"仪器公司"}})})
  await handleDirectoryTurn(profile,"确认删除",profile.messages.at(-1)!.id)
  assert.match(profile.messages.at(-1)!.text,/已被更新/u)
  const deniedTeam = emptyConversation(readerScope)
  assert.equal(await handleDirectoryTurn(deniedTeam,"删除当前企业"),true)
  assert.match(deniedTeam.messages.at(-1)!.text,/个人工作台/u)
  assert.ok(await getWorkspaceClientSections(scope.ownerId,scope.clientId,["core"]))
  await handleDirectoryTurn(profile,"删除当前企业")
  await handleDirectoryTurn(profile,"确认删除",firstQuote)
  assert.ok(await getWorkspaceClientSections(other.ownerId,other.clientId,["core"]))
  await handleDirectoryTurn(profile,"确认删除",profile.messages.at(-1)!.id)
  assert.equal(profile.messages.at(-1)!.deletedClientId,other.clientId)
  assert.equal(await getWorkspaceClientSections(other.ownerId,other.clientId,["core"]),null)
  const now = new Date().toISOString()
  const src = {source:"background" as const,sourceJobId:"catalog-job",kind:"diagnosis",module:"diagnosis" as const,
    actorUserId:user.id,workspaceOwnerUserId:user.id,clientId:scope.clientId,title:"设备企业诊断",status:"running" as const,
    progressPercent:20,stage:"正在生成报告",createdAt:now,updatedAt:now}
  await upsertTaskCenterTask(src)
  const taskId = taskCenterTaskId(src.source,src.sourceJobId)
  assert.equal((await catalogTask(scope,taskId)).done,false)
  assert.match((await catalogTask(other,taskId)).text,/当前企业没有/u)
  await upsertTaskCenterTask({...src,status:"failed",error:"测试终态"})
  assert.match((await catalogTask(scope,taskId)).text,/测试终态/u)
  assert.equal((await catalogTask(scope,taskId)).done,true)
  const rendered = catalogResult("报告", { channels:[{id:"ch-1",name:"行业频道",token:"secret-do-not-print"}],apiKey:"secret-do-not-print" })
  assert.deepEqual(rendered.choices,[{id:"ch-1",label:"行业频道",field:"channelIds"}])
  assert.doesNotMatch(rendered.text,/secret-do-not-print/u)
  console.log("PASS catalog actions: authenticated reads/writes, quote/replay, tenant and role isolation, real publisher, video results, version-bound profile edits/deletion, task state and links")
} finally { await rm(folder,{recursive:true,force:true}) }
