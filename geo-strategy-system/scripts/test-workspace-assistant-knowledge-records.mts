import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { NextRequest } from "next/server"
import sharp from "sharp"
import type { AssistantConversation } from "../src/lib/workspace-assistant/types"

const dir = await mkdtemp(path.join(tmpdir(), "tutu-knowledge-edit-"))
Object.assign(process.env, { DATABASE_URL: "", KV_BACKEND: "file", WORKSPACE_STORE: "file", TEAM_STORE: "file",
  LOCAL_KV_FILE: path.join(dir,"kv.json"), WORKSPACE_FILE: path.join(dir,"workspace.json"), TEAM_FILE: path.join(dir,"teams.json"),
  AUTH_SECRET: "workspace-knowledge-acceptance-fixture" })
const { createUser } = await import("../src/lib/auth")
const { runWithAgentActor } = await import("../src/lib/agent/actor-context")
const { createWorkspaceClient, listWorkspaceClients, mutateWorkspaceClientLatest } = await import("../src/lib/workspace-store")
const { normalizeClientKnowledgeBase } = await import("../src/lib/client-knowledge-base")
const { POST } = await import("../src/app/api/workspace-assistant/route")
const { POST: upload } = await import("../src/app/api/workspace-assistant/attachments/route")

try {
  const owner = await createUser({email:"knowledge-owner@fixture.example",password:"KnowledgeTest333"})
  const userId = owner.id
  const actor = {userId,tokenId:"tutu-session",traceId:"test"}
  const clientId = "edit-test"
  const base = normalizeClientKnowledgeBase({assets:[{id:"warranty",title:"保修期",content:"原保修期",kind:"service"},{id:"shipping",title:"交货期",content:"30天",kind:"service"}]}, {subjectType:"brand",subjectName:"设备甲"})
  await createWorkspaceClient(userId,{id:clientId,name:"设备甲",knowledgeBase:base})
  await createWorkspaceClient(userId,{id:"other-test",name:"设备乙",knowledgeBase:{...base,subjectName:"设备乙"}})
  const saved = async (target=clientId) => (await listWorkspaceClients(userId)).find(x=>x.client.id===target)!.client.knowledgeBase!
  let latest:AssistantConversation|undefined
  async function say(message:string, options:{attachmentId?:string;requestId?:string;replyTo?:string}={}) {
    const body={clientId,message,requestId:randomUUID(),replyTo:latest?.messages.at(-1)?.id,...options}
    const req=new NextRequest("http://localhost/api/workspace-assistant",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)})
    const res=await runWithAgentActor(actor,()=>POST(req))
    const json=await res.json()
    assert.equal(res.status,200,JSON.stringify(json))
    latest=json.conversation
    return latest!.messages.at(-1)!
  }

  assert.match((await say("把知识库的产品改为《压力泵》")).text,/确认保存/u)
  await say("确认保存")
  assert.deepEqual((await saved()).products,["压力泵"])
  assert.match((await say("新增事实资料")).text,/标题/u)
  assert.match((await say("产品检测")).text,/资料内容/u)
  const draft=await say("内容：《材料批次复核》，资料类型：报告数据，标签：交付")
  assert.match(draft.text,/材料批次复核/u)
  assert.equal((await saved()).assets.length,2)
  await say("取消")
  assert.equal((await saved()).assets.length,2)
  const preview=await say("新增事实资料，标题：《材料记录》，内容：每批由软件生成验收记录，资料类型：报告数据")
  assert.match(preview.text,/确认保存/u)
  const saveId=randomUUID()
  await say("确认保存",{requestId:saveId,replyTo:preview.id})
  await say("确认保存",{requestId:saveId,replyTo:preview.id})
  const inserted=(await saved()).assets.filter(a=>a.title==="材料记录")
  assert.equal(inserted.length,1)
  assert.equal(inserted[0].kind,"report")

  assert.match((await say("列出事实资料")).text,/2\. 保修期/u)
  await mutateWorkspaceClientLatest({userId,clientId,mutate:c=>({patch:{knowledgeBase:{...c.knowledgeBase!,assets:[...c.knowledgeBase!.assets].reverse()}}})})
  assert.match((await say("编辑第二个")).text,/保修期/u)
  const edit=await say("内容：保修三年")
  assert.match(edit.text,/保修期[\s\S]*保修三年/u)
  await mutateWorkspaceClientLatest({userId,clientId,mutate:c=>({patch:{knowledgeBase:{...c.knowledgeBase!,assets:c.knowledgeBase!.assets.map(a=>a.id==="warranty"?{...a,content:"另一个编辑的保修期"}:a)}}})})
  assert.match((await say("确认保存")).text,/已经更新/u)
  assert.equal((await saved()).assets.find(a=>a.id==="warranty")!.content,"另一个编辑的保修期")
  const missing=await say("删除事实资料《其他企业独有的条款》")
  assert.doesNotMatch(missing.text,/回复“确认删除”/u)
  await say("确认删除",{replyTo:edit.id})
  assert.equal((await saved()).assets.length,3)

  const create=await say("新增画像《采购负责人》，使用场景：设备验收，需求：追溯单据，状态：已确认")
  assert.match(create.text,/设备验收/u)
  await say("确认保存")
  let card=(await saved()).audiencePersonas!.find(c=>c.name==="采购负责人")!
  assert.ok(card)
  assert.equal(card.status,"confirmed")
  assert.equal(card.avatar,"procurement")
  await say("列出客户画像")
  const updated=await say("把第一个画像的需求改为核查质检报告，头像改为质检品控")
  assert.match(updated.text,/核查质检报告[\s\S]*质检品控/u)
  await say("确认保存")
  card=(await saved()).audiencePersonas!.find(c=>c.id===card.id)!
  assert.equal(card.needs,"核查质检报告")
  assert.equal(card.avatar,"quality")

  const byName=await say("把采购负责人的画像头像改为财务")
  assert.match(byName.text,/采购负责人[\s\S]*财务形象/u)
  await say("取消")
  await say("查看已保存的画像")
  assert.equal((await say("采购负责人")).personas?.[0].id,card.id)
  const requestId=randomUUID(), instruction="给画像《采购负责人》更换头像"
  const form=new FormData()
  form.set("clientId",clientId); form.set("requestId",requestId); form.set("message",instruction)
  const image=await sharp({create:{width:32,height:32,channels:3,background:"#1166aa"}}).webp().toBuffer()
  form.append("files",new File([new Uint8Array(image)],"圆形象.webp",{type:"image/webp"}))
  const uploadResponse=await runWithAgentActor(actor,()=>upload(new NextRequest("http://localhost/api/workspace-assistant/attachments",{method:"POST",body:form})))
  const uploaded=await uploadResponse.json()
  assert.equal(uploadResponse.status,200,JSON.stringify(uploaded))
  const portrait=await say(instruction,{requestId,attachmentId:uploaded.attachment.id})
  assert.match(portrait.personas?.[0].portraitDataUrl || "",/^data:image\/webp;base64,/u)
  assert.equal((await saved()).audiencePersonas![0].portraitDataUrl,undefined)
  await say("确认保存")
  assert.equal((await saved()).audiencePersonas![0].portraitDataUrl,portrait.personas![0].portraitDataUrl)
  assert.match((await say("删除画像《采购负责人》")).text,/确认删除/u)
  const mismatch=await say("确认保存")
  assert.match(mismatch.text,/确认删除/u)
  await say("确认删除")
  assert.equal((await saved()).audiencePersonas!.length,0)
  assert.equal((await saved("other-test")).assets.length,2)
  console.log("PASS knowledge and persona records through chat: create, cancel, replay, ordinal targets, version conflict, edits, preset and uploaded portrait, deletion and isolation")
} finally {
  await rm(dir,{recursive:true,force:true})
}
