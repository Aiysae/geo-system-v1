import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { execFileSync } from "node:child_process"
import sharp from "sharp"
import { startFixture, until, save } from "./harness.mjs"

const f = await startFixture()
try {
  const { createAgentToken } = await import("../../src/lib/agent/store")
  const { AGENT_SCOPE_PRESETS } = await import("../../src/lib/agent/scopes")
  const { token } = await createAgentToken({ ownerUserId: f.owner.id, name: "fixture", scopes: AGENT_SCOPE_PRESETS.full,
    clientMode: "selected", clientGrants: [{ clientId: f.scope.clientId }] })
  async function action(key: string, input: Record<string, unknown> = {}, expected?: number) {
    const response = await fetch(f.origin + "/api/agent/v1/actions/" + key, { method: "POST", headers: {
      "content-type": "application/json", authorization: "Bearer " + token }, body: JSON.stringify({ requestId: randomUUID(), clientId: f.scope.clientId, ...input }) })
    const body = await response.json()
    if (expected) assert.equal(response.status, expected, JSON.stringify(body))
    else assert.ok(response.ok, JSON.stringify(body))
    return body.data
  }
  async function chat(text: string, replyTo?: string, cookie = f.ownCookie) {
    const res = await f.api("/api/workspace-assistant",{cookie,body:{clientId:f.scope.clientId,message:text,requestId:randomUUID(),replyTo}})
    return res.data.conversation.messages.at(-1)
  }
  const settings = async () => (await f.api("/api/account/notification-settings",{cookie:f.ownCookie})).data.settings
  const original = await settings()
  const toggle = original.emailEnabled ? "关闭邮件提醒" : "开启邮件提醒"
  const preview = await chat(toggle)
  assert.match(preview.text,/确认账户操作/u)
  assert.deepEqual(await settings(),original)
  await chat("我的会员等级",preview.id)
  const stale = await chat("确认账户操作",preview.id)
  assert.match(stale.text,/失效/u)
  assert.deepEqual(await settings(),original)
  const updatedQuote = await chat(toggle)
  assert.match((await chat("确认账户操作",updatedQuote.id)).text,/已完成/u)
  assert.deepEqual(await settings(),{...original,emailEnabled:!original.emailEnabled})
  assert.match((await chat("查看我的团队")).text,/成员|团队/u)
  const manual = await chat("我要修改登录密码")
  assert.equal(manual.links[0].href,"/account?tab=settings")
  assert.equal((await chat("下载 macOS 桌面客户端")).links[0].href,"/api/desktop/download/mac")
  assert.match((await chat("查看报告出品方")).text,/势途/u)
  assert.match((await chat("我的代运营订单")).text,/代运营/u)
  async function attachment(message:string,fields:{file?:File; part?:{name:string;size:number;id:string;type:string}; requestId?:string}) {
    const requestId = fields.requestId || randomUUID()
    const form = new FormData()
    form.set("clientId",f.scope.clientId);form.set("message",message);form.set("requestId",requestId)
    if (fields.file) form.set("files",fields.file)
    if (fields.part) form.set("officeParts",JSON.stringify([fields.part]))
    const raw = await fetch(f.origin+endpointAttachments,{method:"POST",headers:{cookie:f.ownCookie},body:form})
    const data=await raw.json()
    assert.ok(raw.ok,JSON.stringify(data))
    assert.match(data.attachment.id,/^asset_/u)
    return {attachmentId:data.attachment.id,message,requestId}
  }
  const endpointAttachments="/api/workspace-assistant/attachments"
  const vocabSubmission=await attachment("导入品牌词库 CSV",{file:new File(["词项,分类\n泵密封,采购"],"词表.csv",{type:"text/csv"})})
  const receipt=await f.api("/api/workspace-assistant",{cookie:f.ownCookie,body:{clientId:f.scope.clientId,...vocabSubmission}})
  assert.match(receipt.data.conversation.messages.at(-1).text,/已导入当前品牌词库/u)
  const repeat=await f.api("/api/workspace-assistant",{cookie:f.ownCookie,body:{clientId:f.scope.clientId,...vocabSubmission}})
  assert.equal(repeat.data.conversation.messages.length,receipt.data.conversation.messages.length)
  assert.match((await chat("查看品牌词库")).text,/泵密封 · 采购/u)
  const png=await sharp({create:{width:20,height:20,channels:3,background:"red"}}).png().toBuffer()
  const imageFile=new File([new Uint8Array(png)],"产品.png",{type:"image/png"})
  const kbPath="/api/workspace/clients/"+f.scope.clientId
  const knowledge=async()=>(await f.api(kbPath+"?sections=knowledgeBase",{cookie:f.ownCookie})).data.snapshot.sections.knowledgeBase.knowledgeBase
  const existingKnowledge=await knowledge()
  await f.api(kbPath,{cookie:f.ownCookie,method:"PATCH",body:{force:true,patch:{knowledgeBase:{...existingKnowledge,audiencePersonas:[
    {id:"surface-buyer",name:"采购负责人",status:"confirmed",avatar:"procurement",needs:"验收仪器设备"}]}}}})
  const medium=await sharp(png).resize(160,160).webp().toBuffer()
  const portraitFile=new File([new Uint8Array(medium)],"买家.webp",{type:"image/webp"})
  const validPortrait="data:image/webp;base64,"+medium.toString("base64")
  const portraitInstruction="给画像《采购负责人》更换头像"
  await assert.rejects(attachment(portraitInstruction,{file:new File(["not an image"],"伪装.webp",{type:"image/webp"})}),/无效/u)
  await assert.rejects(attachment(portraitInstruction,{file:new File([new Uint8Array(24*1024+1)],"过大.webp",{type:"image/webp"})}),/压缩/u)
  const pick=await chat(portraitInstruction)
  assert.equal(pick.fileInstruction,portraitInstruction)
  const submission=await attachment(portraitInstruction,{file:portraitFile})
  const previewPortrait=(await f.api("/api/workspace-assistant",{cookie:f.ownCookie,body:{clientId:f.scope.clientId,...submission}})).data.conversation.messages.at(-1)
  assert.match(previewPortrait.text,/确认保存/u)
  assert.equal((await knowledge()).audiencePersonas[0].portraitDataUrl,undefined)
  await chat("确认保存",previewPortrait.id)
  assert.equal((await knowledge()).audiencePersonas[0].portraitDataUrl,validPortrait)
  const background=await attachment("上传图文背景素材",{file:imageFile})
  assert.match((await f.api("/api/workspace-assistant",{cookie:f.ownCookie,body:{clientId:f.scope.clientId,...background}})).data.conversation.messages.at(-1).text,/图文背景/u)
  const part={name:"名片海报.png",type:"image/png",id:randomUUID().replaceAll("-",""),size:png.length}
  const put=await fetch(f.origin+"/api/account/premium/"+f.scope.clientId+"/cards/parts/"+part.id+"/0",{method:"PUT",headers:{cookie:f.ownCookie},body:new Uint8Array(png)})
  assert.ok(put.ok)
  const office=await attachment("上传名片附件",{part})
  const stored=(await f.api("/api/workspace-assistant",{cookie:f.ownCookie,body:{clientId:f.scope.clientId,...office}})).data.conversation.messages.at(-1)
  assert.match(stored.text,/私有名片素材/u)
  assert.equal(Buffer.compare(Buffer.from(await (await fetch(f.origin+stored.links[0].href,{headers:{cookie:f.ownCookie}})).arrayBuffer()),png),0)
  const wrong=await f.api("/api/workspace-assistant",{cookie:f.ordinaryCookie,body:{...office,clientId:f.ordinaryScope.clientId,requestId:randomUUID()},statuses:[400,403]})
  assert.match(wrong.data.error,/当前对话|权限/u)
  const materialPrompt=await chat("上传会议录音")
  assert.equal(materialPrompt.fileInstruction,"上传会议录音")
  const wave=execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","sine=frequency=440:duration=1","-ac","1","-ar","8000","-f","wav","pipe:1"])
  const recording={name:"采购会议.wav",type:"audio/wav",id:randomUUID().replaceAll("-",""),size:wave.length}
  const partResponse=await fetch(f.origin+"/api/account/premium/"+f.scope.clientId+"/cards/parts/"+recording.id+"/0",{method:"PUT",headers:{cookie:f.ownCookie},body:new Uint8Array(wave)})
  assert.ok(partResponse.ok)
  const priorCredit=(await f.wallet()).credits.available
  const recordingUpload=await attachment("上传会议录音并生成会议纪要",{part:recording})
  const meeting=(await f.api("/api/workspace-assistant",{cookie:f.ownCookie,body:{clientId:f.scope.clientId,...recordingUpload}})).data.conversation.messages.at(-1)
  assert.match(meeting.text,/100.*高级积分/u)
  assert.match(meeting.text,/确认执行/u)
  assert.equal((await f.wallet()).credits.available,priorCredit)
  await chat("取消",meeting.id)
  const recorderPage = await fetch(f.origin+"/workspace",{method:"HEAD",headers:{cookie:f.ownCookie}})
  assert.ok(recorderPage.ok)
  assert.match(recorderPage.headers.get("permissions-policy") || "", /microphone=\(self\)/u)
  const missingFile = await chat("下载办公文件")
  assert.match(missingFile.text,/文件/u)
  const candidates = await chat("列出候选项",missingFile.id)
  assert.match(candidates.text,/回复序号/u)
  const selectedFile = await chat("第一个",candidates.id)
  assert.match(selectedFile.links?.[0]?.href || "", /\/cards\/files\/[a-f\d]{32}$/u)
  assert.equal((await fetch(f.origin+selectedFile.links[0].href,{headers:{cookie:f.ownCookie}})).ok,true)
  const word = "探针采购现场验收"
  assert.equal((await action("brand.vocabulary.import", { text: word })).result.added, 1)
  assert.ok((await action("brand.vocabulary.list")).result.entries.some((entry:{term:string})=>entry.term === word))
  const csv = (await action("brand.vocabulary.export")).result.links[0].href
  assert.match(await (await fetch(f.origin + csv, { headers: { cookie: f.ownCookie } })).text(), /探针采购现场验收/u)
  const card = (await action("office.card.save", { name: "张晓", role: "采购主管" })).result
  const first = (await action("office.list")).result.cards.find((c: { id: string }) => c.id === card.id)
  assert.equal(first.enabled, false)
  const edit = { requestId:randomUUID(), id:first.id,revision:first.revision,role:"采购负责人" }
  await action("office.card.save",edit)
  await action("office.card.save",edit)
  const updated = (await action("office.list")).result.cards[0]
  assert.equal(updated.name, first.name)
  assert.equal(updated.role, "采购负责人")
  await action("office.card.save", { id: first.id, revision: first.revision, role: "过期版本" }, 409)
  await action("office.list", { clientId: f.ordinaryScope.clientId }, 403)
  const binding = (await action("site.settings.get")).result.config
  assert.equal(binding.enabled, false)
  await action("site.settings.save", { revision: binding.revision, enabled: false, displayName: "隔离官网", contact: "验收客服", approvedSources: [] })
  assert.equal((await action("site.settings.get")).result.config.displayName, "隔离官网")
  const siteSettings = await chat("查看官网客服")
  for (const value of ["隔离官网","验收客服","已批准的对外资料：0 份"]) assert.ok(siteSettings.text.includes(value),siteSettings.text)
  const bindPlan = await chat("绑定官网域名 buyer.example.test")
  assert.match(bindPlan.text,/确认执行/u)
  const bindResult = await chat("确认执行",bindPlan.id)
  assert.match(bindResult.text,/_geo-verify\.buyer\.example\.test/u)
  assert.match(bindResult.text,/shitu-geo=[a-f0-9]{64}/u)
  const {recordPremiumLead} = await import("../../src/lib/premium-site/leads")
  await recordPremiumLead({scope:f.scope,source:"site",sourceId:"probe-site",visitorKey:"probe-visitor",entry:"企业产品页",contact:"验收采购部",message:"需要一套设备参数表"})
  const leads = await chat("查看官网线索")
  for (const value of ["验收采购部","新线索","官网","企业产品页","需要一套设备参数表"]) assert.ok(leads.text.includes(value),leads.text)
  const requestId = randomUUID()
  const input = { requestId, title: "采购验收", brief: "核对随箱记录、复核仪器编号" }
  const balance = (await f.wallet()).credits.available
  const quote = await action("office.presentation.create", { ...input, dryRun: true })
  assert.equal(quote.estimate.credits, 100)
  assert.equal((await f.wallet()).credits.available, balance)
  const job = (await action("office.presentation.create", input)).result
  assert.equal(job.requestId, requestId)
  const done = await until(async () => {
    const current = (await action("office.job.get", { jobRequestId: requestId })).result
    assert.notEqual(current.status, "released", current.phase)
    return current.status === "settled" && current
  }, "office PPT delivered", 120000)
  const file = await fetch(f.origin + done.links[0].href, { headers: { cookie: f.ownCookie } })
  assert.ok(file.ok)
  assert.equal(Buffer.from(await file.arrayBuffer()).subarray(0,2).toString(), "PK")
  await action("office.presentation.create", input)
  assert.equal(balance - (await f.wallet()).credits.available, 100)
  await save("assistant-surface", { status: "passed", csv: true, scopedCardEdit: true, foreignClientDenied: true, staleCardDenied: true,
    websiteSettings: true, vocabularyRowsInChat:true, siteSettingsInChat:true, domainTxtInChat:true, leadDetailsInChat:true,
    pptx: true, conversationReminders: true, confirmedAndStaleVerified:true, guidanceLinks:true, confirmedPremiumCredits: 100, replayAdditionalCredits: 0,
    personaPortraitConfirmed:true, invalidPortraitRejected:true, imageTextBackground:true, cardAttachment:true, recordingQuoted:true, microphoneEnabled:true })
  console.log("PASS account settings, stale confirmations, external handoffs, vocabulary CSV, confirmed persona portrait, image assets, WAV meeting quote, microphone policy, client isolation and actual PPTX with one charge")
} catch (error) { console.error(error); process.exitCode = 1 } finally { await f.cleanup() }
process.exit(process.exitCode || 0)
