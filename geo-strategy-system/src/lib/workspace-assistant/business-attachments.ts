import "server-only"
import { createHash } from "node:crypto"
import { NextRequest } from "next/server"
import { kv } from "@/lib/kv"
import { acquireDistributedConcurrency } from "@/lib/distributed-concurrency"
import { requireOperationAccess } from "@/lib/team-access"
import { validPersonaPortrait, PERSONA_PORTRAIT_MAX_LENGTH } from "@/lib/audience-personas"
import { catalogExecute, catalogPreview } from "./catalog-executor"
import type { CatalogReceipt } from "./catalog-result"
import { answer } from "./plans"
import { conversationId, type AssistantScope, type AssistantState } from "./store"
import { filePurpose, officeFileKind, portraitName, type FilePurpose } from "./file-purpose"
import { geoNumberValue } from "./geo-language"
import type { FileKind } from "@/lib/premium-card/types"

const digest = (content:string|Buffer)=>createHash("sha256").update(content).digest("hex")
export type OfficePart = { name:string; size:number; type:string; id:string }
type FileReceipt = { instruction: string; purpose: Exclude<FilePurpose,"knowledge">; signature:string; result:CatalogReceipt; recording?:{id:string; title:string}; portrait?:{name:string;dataUrl:string} }
const key = (scope:AssistantScope,id:string)=>"geo:assistant:upload:" + conversationId(scope) + ":" + id
const office = (p:FilePurpose)=>p === "recording" || p === "card"

async function authorize(scope:AssistantScope,purpose:FilePurpose) {
  if (!scope.clientId || scope.readScope?.startsWith("client-portal:")) throw Object.assign(new Error("该账号没有工作台上传权限。"),{name:"CLIENT_ACCESS_DENIED"})
  const moduleKey = purpose === "publishing" ? "feedback" : office(purpose) || purpose === "portrait" ? "client" : purpose === "vocabulary" ? "keyword" : "article"
  const action = purpose === "publishing" ? "manage" : purpose === "vocabulary" ? "execute" : "edit"
  const access = await requireOperationAccess({...scope,module:moduleKey,action})
  if (access.mode === "client" || access.dataOwnerUserId !== scope.ownerId || access.teamId !== scope.teamId) throw new Error("上传权限已经变化。")
  if (office(purpose) || purpose === "vocabulary" || purpose === "publishing") {
    if (scope.teamId || scope.ownerId !== scope.userId) throw new Error("该文件用途仅适用于当前主账号的个人工作区。")
  }
}

async function batchFor(scope:AssistantScope,text:string,fileDigest:string) {
  const {listOwnedStoredArticleBatches} = await import("@/lib/article-batches/store")
  const batches = (await listOwnedStoredArticleBatches(scope.userId,scope.clientId)).filter(b=>b.teamId === scope.teamId)
  if (!batches.length) throw new Error("当前企业还没有可配图的文章批次。可先创建批次，或明确将图片加入图文背景素材。")
  const name = (b:typeof batches[number])=>b.items[0]?.title || b.id
  const named = batches.filter(b=>text.includes(b.id) || text.includes(name(b)))
  if (named.length === 1) return named[0]
  const numbered = /(?:第\s*([一二两三四五六七八九十\d]+)\s*(?:个|项)?(?:文章)?批次|批次\s*(?:编号|第)?\s*([一二两三四五六七八九十\d]+)(?![\w-]))/u.exec(text)
  const selectionKey = key(scope,"配图批次:"+fileDigest)
  if (numbered) {
    const ids=await kv.get<string[]>(selectionKey)
    const id=ids?.[geoNumberValue(numbered[1] || numbered[2])-1]
    const selected=id && batches.find(b=>b.id===id)
    if (selected) return selected
  } else if (batches.length === 1 && !/批次\s*(?:编号|ID|为|叫|《|[a-z\d_])/iu.test(text)) return batches[0]
  const shown=batches.slice(0,12)
  await kv.set(selectionKey,shown.map(b=>b.id),{ex:15*60})
  throw new Error("文件仍在输入框。请写明要配图的批次名称、编号或下列序号：\n" + shown.map((b,i)=>(i+1)+". "+name(b)+"（"+b.id+"）").join("\n"))
}

export async function checkedPortrait(file: File) {
  if (!file.size || file.size > PERSONA_PORTRAIT_MAX_LENGTH || file.type !== "image/webp") throw new Error("请重新选择 PNG、JPEG 或 WebP 头像。")
  const buffer = Buffer.from(await file.arrayBuffer())
  const dataUrl = validPersonaPortrait("data:image/webp;base64," + buffer.toString("base64"))
  if (!dataUrl) throw new Error("头像文件无效或超过 24 KB，请重新选择。")
  const { default: sharp } = await import("sharp")
  try {
    const decoder = sharp(buffer, { failOn:"warning", limitInputPixels:160*160 })
    const info = await decoder.metadata()
    if (info.format !== "webp" || !info.width || !info.height || info.width > 160 || info.height > 160 || (info.pages || 1) > 1) throw new Error()
    await decoder.raw().toBuffer()
  } catch { throw new Error("头像图片无法读取，请重新选择。") }
  return dataUrl
}

export async function saveBusinessAttachment(scope:AssistantScope,requestId:string,instruction:string,purpose:Exclude<FilePurpose,"knowledge">,files:File[],parts:OfficePart[]) {
  if (!/^[\w-]{16,120}$/u.test(requestId) || !instruction || instruction.length > 2000) throw new Error("附件指令无效。")
  const selected = parts.length ? parts : files
  if (!selected.length || selected.length > 8 || purpose !== filePurpose(instruction,selected)) throw new Error("请重新确认文件用途，单次最多 8 个文件。")
  await authorize(scope,purpose)
  const id = "asset_" + digest(requestId)
  const storageKey = key(scope,id)
  if (office(purpose) && (files.length || parts.length !== 1)) throw new Error("请每次发送一份录音或名片附件。")
  if (!office(purpose) && (parts.length || !files.length)) throw new Error("请附上文件后发送。")
  if (purpose === "portrait" && (files.length !== 1 || files[0].size > PERSONA_PORTRAIT_MAX_LENGTH)) throw new Error("请每次发送一张压缩后的客群头像。")
  if (purpose === "vocabulary" && (files.length !== 1 || files[0].size > 2*1024*1024 || !/\.(?:csv|txt)$/iu.test(files[0].name))) throw new Error("品牌词库支持 2 MB 内的单份 CSV 或 TXT。")
  if ((purpose === "article" || purpose === "imageText") && files.some(f=>f.size > 12*1024*1024 || !/\.(?:jpe?g|png|webp)$/iu.test(f.name))) throw new Error("每份配图需为 12 MB 内的 JPG、PNG 或 WebP。")
  const buffers = await Promise.all(files.map(async file=>Buffer.from(await file.arrayBuffer())))
  const fileFingerprints = files.map((file,i)=>[file.name,digest(buffers[i])])
  const signature = digest(JSON.stringify([instruction,purpose,parts,fileFingerprints]))
  const release = await acquireDistributedConcurrency({scope:storageKey,limit:1,leaseSeconds:300,waitTimeoutMs:15000,label:"文件上传"})
  try {
    const previous = await kv.get<FileReceipt>(storageKey)
    if (previous) {
      if (previous.signature !== signature) throw new Error("此上传编号已经用于另一份文件或指令。")
      return {id}
    }
    let result: CatalogReceipt
    let recording: FileReceipt["recording"]
    let portrait: FileReceipt["portrait"]
    if (purpose === "portrait") {
      portrait = {name:portraitName(instruction),dataUrl:await checkedPortrait(files[0])}
      result = {text:"已收到画像头像。"}
    } else if (office(purpose)) {
      const part = parts[0]
      if (!part || !/^[a-f0-9]{32}$/u.test(part.id) || typeof part.name!=="string" || part.name.length>240 || !Number.isSafeInteger(part.size)) throw new Error("办公上传标识无效。")
      const kind:FileKind = officeFileKind(purpose === "recording" ? "recording" : "card",part,instruction)
      const {ownerScope}=await import("@/lib/premium-card/http")
      const {manager}=await import("@/lib/premium-card/store")
      const {finishUpload}=await import("@/lib/premium-card/media")
      const brand = await ownerScope(scope.clientId)
      await manager(brand)
      const title = part.name.slice(0,120)
      const {id:fileId}=await finishUpload(brand,{uploadId:part.id,kind,title,size:part.size})
      recording = kind === "recording" ? {id:fileId,title} : undefined
      result = {text: "《" + title + "》已存入当前品牌的" + (recording ? "私有录音。" : "私有名片素材。可以继续指定要关联的员工名片。"),
        choices:[{label:title,id:fileId,field:recording?"recordingId":"fileId"}],
        links:[{label:"查看"+title,href:"/api/account/premium/"+encodeURIComponent(scope.clientId)+"/cards/files/"+encodeURIComponent(fileId)}]}
    } else if (purpose === "vocabulary") {
      const content = new TextDecoder("utf-8",{fatal:true}).decode(buffers[0])
      result = await catalogExecute(scope,"brand.vocabulary.import",{text:content},requestId)
      result.text = "《"+files[0].name+"》已导入当前品牌词库。\n"+result.text
    } else {
      const batch = purpose === "article" ? await batchFor(scope,instruction,digest(JSON.stringify(fileFingerprints))) : undefined
      const entries:NonNullable<CatalogReceipt["choices"]> = []
      for (const [i,file] of files.entries()) {
        const operationId = digest(requestId+"-"+i)
        if (purpose === "imageText") {
          const { POST } = await import("@/app/api/image-text/assets/route")
          const form = new FormData()
          form.set("clientId",scope.clientId)
          if(scope.teamId)form.set("teamId",scope.teamId)
          form.set("files",file)
          const res = await POST(new NextRequest("http://localhost/api/image-text/assets",{method:"POST",body:form}))
          const body = await res.json()
          if (!res.ok) throw new Error(body.error || "图文背景素材上传失败。")
          entries.push({id:body.assets[0].id,label:file.name,field:"backgroundAssetIds"})
        } else if (purpose === "article" && batch) {
          const uploaded = await catalogExecute(scope,"article.media.upload",{batchId:batch.id,files:[{name:file.name,mimeType:file.type,base64:buffers[i].toString("base64")}]},operationId)
          entries.push(...uploaded.choices || [])
        } else if (purpose === "publishing") {
          const kind = /\.(?:mp3|wav|m4a|ogg|flac)$/iu.test(file.name) || file.type.startsWith("audio/") ? "audio"
            : /\.(?:mp4|webm|mov)$/iu.test(file.name) ? "video" : /\.(?:png|jpe?g|webp|gif)$/iu.test(file.name) ? "image" : undefined
          if (!kind) throw new Error("发布素材支持图片、音频和视频。")
          const uploaded = await catalogExecute(scope,"publishing.local.asset.upload",{name:file.name,kind,base64:buffers[i].toString("base64")},operationId)
          entries.push(...uploaded.choices || [])
        }
      }
      const label = purpose === "article" ? "文章批次配图" : purpose === "imageText" ? "图文背景" : "个人发布素材库"
      result = {text:files.map(f=>"《"+f.name+"》").join("、")+"已加入"+label+(batch?"（"+(batch.items[0]?.title || batch.id)+"）":"")+"。",choices:entries}
    }
    await kv.set(storageKey,{instruction,purpose,signature,result,recording,portrait} satisfies FileReceipt,{ex:86400})
    return {id}
  } finally { await release() }
}

export async function handleBusinessAttachment(state:AssistantState,id:string,instruction:string) {
  if (!/^asset_[a-f0-9]{64}$/u.test(id)) throw new Error("文件回执编号无效。")
  const receipt = await kv.get<FileReceipt>(key(state.scope,id))
  if (!receipt) throw new Error("此文件回执不属于当前对话或已经过期，请重新选择文件。")
  if (receipt.instruction !== instruction) throw new Error("上传回执属于另一条指令，请重新发送原消息。")
  await authorize(state.scope,receipt.purpose)
  if (receipt.portrait) {
    const { offerPortrait } = await import("./knowledge-records")
    await offerPortrait(state, receipt.portrait.name, receipt.portrait.dataUrl)
    return
  }
  const catalog = state.catalog ||= {}
  catalog.choices = receipt.result.choices || []
  delete catalog.pending
  answer(state,receipt.result.text,{links:receipt.result.links})
  if (receipt.recording && /(?:生成|整理|做成|写|提取|转写).{0,8}(?:纪要|逐字稿)|转写(?:这份)?录音/u.test(instruction)) {
    const action = "office.meeting.create"
    const input = {recordingId:receipt.recording.id,title:receipt.recording.title.replace(/\.[a-z\d]{2,6}$/iu,"").slice(0,90)}
    const requestId=digest(id+"-meeting")
    const price = await catalogPreview(state.scope,action,input,requestId)
    answer(state,price.summary+"\n将使用 "+price.credits+" 品牌高级积分。请确认已取得录音处理同意，回复“确认执行”生成逐字稿和纪要。")
    catalog.pending = {action,input,requestId,price,replyId:state.messages.at(-1)!.id}
  }
}
