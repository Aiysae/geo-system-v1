import "server-only"
import { createHash } from "node:crypto"
import { paymentStorePool } from "@/lib/payment-store"
import { getPremiumOperationByRequest, PremiumStoreError, reservePremiumOperationInTransaction,
  releasePremiumOperationInTransaction, settlePremiumOperationInTransaction, withPremiumBrandTransaction } from "@/lib/premium/store"
import { generatePublicReply, preparePublicModelInput, verifiedQuotes, type AnswerQuote, type GeneratePublicReply } from "@/lib/premium-public/model"
import { hitRateLimit } from "@/lib/rate-limit"
import { shortSpeech } from "./media"
import { synthesize, transcribe } from "./providers"
import { assertStorage, fail, field, newId, requireCard, requestOk, StorageFullError, type OpenCard } from "./store"
import type { CardReply, ResourceKind } from "./types"

type Evidence={quotes:AnswerQuote[];fileIds:string[]}
type Turn={cardId:string;question?:string;voice:boolean}
type Providers={answer:GeneratePublicReply;transcribe:typeof transcribe;synthesize:typeof synthesize}
const defaults:Providers={answer:generatePublicReply,transcribe,synthesize}
const pending:CardReply={status:"pending",text:"正在处理这次提问，请稍后查看原答复。",files:[],audio:false}
const handoff=(card:OpenCard):CardReply=>({status:"handoff",text:"这项咨询请留给"+card.view.name+"跟进。",files:[],audio:false})
const kinds: [ResourceKind,RegExp][]=[["quote",/报价|价目|价格表/],["ppt",/ppt|演示文稿|演示材料/i],["video",/视频|短片/],
  ["pdf",/pdf|手册|说明书/i],["panorama",/全景|场景|\bVR\b/i],["poster",/海报|产品卡|产品图/]]
function recommend(card:OpenCard,question:string) {
  const requested=kinds.filter(([,r])=>r.test(question)).map(([k])=>k)
  return card.view.files.filter(f=>requested.includes(f.kind)||question.includes(f.title)).slice(0,4).map(f=>f.id)
}
function visible(card:OpenCard, e:Evidence, audio:boolean):CardReply {
  if (!Array.isArray(e?.quotes) || !Array.isArray(e.fileIds)) return handoff(card)
  const lines:string[]=[]
  for (const q of e.quotes) {
    const source=card.allowed.get(q.assetId)
    if (!source || source.version!==q.version || !q.text || !source.text.includes(q.text)) return handoff(card)
    lines.push(q.text)
  }
  const files=card.view.files.filter(f=>e.fileIds.includes(f.id))
  if (files.length!==e.fileIds.length || !(files.length||lines.length)) return handoff(card)
  if (files.length) lines.push("为您找到："+files.map(f=>f.title).join("、")+"。")
  return {status:"answered",text:lines.join("\n\n"),files,audio}
}
async function turnOp(card:OpenCard,actorKey:string,requestId:string) {
  const op=requestOk(requestId) && await getPremiumOperationByRequest({scope:card.scope,actorKey,requestId})
  if (!op || !["public_text_answer","employee_voice_answer"].includes(op.action)) fail(404,"当前访客没有这条提问记录。")
  return op
}
export async function cardReceipt(cardId:string,actorKey:string,requestId:string):Promise<CardReply> {
  const card=await requireCard(cardId), op=await turnOp(card,actorKey,requestId)
  if (op.status==="reserved") return pending
  if (op.status==="released" || op.result?.cardId!==cardId) return handoff(card)
  return visible(card,op.result.evidence as Evidence,op.action==="employee_voice_answer")
}
export async function replyAudio(cardId:string,actorKey:string,requestId:string) {
  const card=await requireCard(cardId), op=await turnOp(card,actorKey,requestId)
  if (op.status!=="settled" || op.action!=="employee_voice_answer" || op.result?.cardId!==cardId
    || visible(card,op.result.evidence as Evidence,true).status!=="answered") fail(404,"该语音答复已失效或不存在。")
  const {rows:[audio]}=await paymentStorePool().query("SELECT speech FROM geo_employee_run WHERE id=$1 AND input->>'cardId'=$2",[op.id,cardId])
  if (!audio?.speech) fail(404,"语音答复不存在。")
  return audio.speech as Buffer
}
export async function askCard(cardId:string,actorKey:string,requestId:string,input:{text:string}|{audio:Buffer},provider:Providers=defaults) {
  const card=await requireCard(cardId), scope=card.scope
  if (!requestOk(requestId)) fail(400,"提问编号无效。")
  const text="text" in input ? field(input.text,500) : "", voice="audio" in input
  const digest=createHash("sha256").update(cardId).update(voice?input.audio:text).digest("hex")
  const prev=await getPremiumOperationByRequest({scope,actorKey,requestId})
  if (prev && prev.inputDigest!==digest) fail(409,"该提问编号已用于其他内容。")
  if (prev && prev.status!=="reserved") return cardReceipt(cardId,actorKey,requestId)
  if (!prev) {
    const limit=await hitRateLimit("premium-card-visitor",actorKey,5,60)
    if (!limit.ok) fail(429,"提问较频繁，请稍后再试。")
    const audio=voice?await shortSpeech(input.audio,30):null
    try { await withPremiumBrandTransaction(scope,async db=>{
      const {operation,created}=await reservePremiumOperationInTransaction(db,{scope,actorKey,requestId,
        action:voice?"employee_voice_answer":"public_text_answer",inputDigest:digest})
      if (created) {
        if(audio)await assertStorage(db,scope,audio.length)
        await db.query("INSERT INTO geo_employee_run(id,input,speech) VALUES($1,$2,$3)",[operation.id,{cardId,voice,question:text},audio])
      }
    }) } catch(e) {
      if(e instanceof StorageFullError)return handoff(card)
      if (e instanceof PremiumStoreError && ["INSUFFICIENT","PUBLIC_DAILY_LIMIT","PUBLIC_CONCURRENCY_LIMIT"].includes(e.code)) return handoff(card)
      throw e
    }
  }
  return continueCard(cardId,actorKey,requestId,provider)
}
export async function continueCard(cardId:string,actorKey:string,requestId:string,provider:Providers=defaults) {
  const card=await requireCard(cardId),scope=card.scope,op=await turnOp(card,actorKey,requestId)
  if (op.status!=="reserved") return cardReceipt(cardId,actorKey,requestId)
  const token=newId(),db=paymentStorePool(),ref={scope,operationId:op.id,actorKey},usage={ownerUserId:scope.ownerUserId,operationId:op.id}
  const {rows:[run]}=await db.query<{input:Turn;stage:{question?:string;evidence?:Evidence};speech:Buffer|null}>(`UPDATE geo_employee_run SET lease=$2,
    lease_until=now()+interval '7 minutes' WHERE id=$1 AND input->>'cardId'=$3 AND (lease_until IS NULL OR lease_until<now()) AND
    EXISTS(SELECT 1 FROM geo_premium_operations WHERE id=$1 AND status='reserved') RETURNING input,stage,speech`,[op.id,token,cardId])
  if (!run) return cardReceipt(cardId,actorKey,requestId)
  const {stage}=run
  async function checkpoint() {
    if (!(await db.query("UPDATE geo_employee_run SET stage=$3,lease_until=now()+interval '7 minutes' WHERE id=$1 AND lease=$2",[op.id,token,stage])).rowCount) throw Error("expired turn")
  }
  let spoken:Buffer|null=null, verified:OpenCard
  try {
    if (!stage.question) {
      stage.question=run.input.voice?(await provider.transcribe(run.speech!,usage)).slice(0,500):run.input.question
      if (!stage.question?.trim()) throw Error("empty question")
      await checkpoint()
    }
    const current=await requireCard(cardId), question=stage.question
    if (!stage.evidence) {
      const fileIds=recommend(current,question)
      const options=fileIds.length || /^(?:转|找|联系)?人工(?:客服)?[。！!？?\s]*$/.test(question) ? [] : current.retrieve(question)
      const input=preparePublicModelInput(question,options)
      const quotes=input.sources.length?verifiedQuotes(await provider.answer(input,usage),input,options):[]
      stage.evidence={fileIds,quotes}; await checkpoint()
    }
    const reply=visible(await requireCard(cardId),stage.evidence,run.input.voice)
    if (reply.status!=="answered") throw Error("handoff")
    if (run.input.voice) {
      try { spoken=await provider.synthesize(reply.text,usage) } catch { spoken=await provider.synthesize(reply.text,usage) }
      if (!spoken?.length) throw Error("empty speech")
    }
    verified=await requireCard(cardId)
    if (visible(verified,stage.evidence,run.input.voice).status!=="answered") throw Error("withdrawn")
  } catch {
    await withPremiumBrandTransaction(scope,async tx=>{
      if ((await tx.query("UPDATE geo_employee_run SET lease=NULL,lease_until=NULL,speech=NULL,stage='{}',phase='已转人工' WHERE id=$1 AND lease=$2",[op.id,token])).rowCount)
        await releasePremiumOperationInTransaction(tx,ref)
    })
    return cardReceipt(cardId,actorKey,requestId)
  }
  try { await withPremiumBrandTransaction(scope,async tx=>{
    // A manager can withdraw a share while the answer waits for the billing lock.
    // Fence that last window too, including edits made through the knowledge workspace.
    const s=[scope.ownerUserId,scope.clientId], core=await tx.query("SELECT version FROM geo_workspace_clients WHERE user_id=$1 AND id=$2 AND deleted_at IS NULL FOR SHARE",s)
    const kb=stage.evidence!.quotes.length?await tx.query("SELECT version FROM geo_workspace_sections WHERE user_id=$1 AND client_id=$2 AND section='knowledgeBase' FOR SHARE",s):null
    const profile=await tx.query("SELECT revision FROM geo_employee_card WHERE owner_user_id=$1 AND client_id=$2 AND id=$3 AND profile->>'enabled'='true' FOR SHARE",[...s,cardId])
    if (!core.rowCount || core.rows[0].version!==verified.versions.core || profile.rows[0]?.revision!==verified.revision ||
      (kb && (kb.rows[0]?.version??0)!==verified.versions.knowledgeBase)) {
      if ((await tx.query("UPDATE geo_employee_run SET lease=NULL,lease_until=NULL,speech=NULL,stage='{}',phase='公开授权已变更' WHERE id=$1 AND lease=$2",[op.id,token])).rowCount)
        await releasePremiumOperationInTransaction(tx,ref)
      return
    }
    if(spoken)await assertStorage(tx,scope,Math.max(0,spoken.length-(run.speech?.length||0)))
    if (!(await tx.query("UPDATE geo_employee_run SET speech=$3,lease=NULL,lease_until=NULL,stage='{}',phase='已完成' WHERE id=$1 AND lease=$2",[op.id,token,spoken])).rowCount) return
    await settlePremiumOperationInTransaction(tx,{...ref,result:{cardId,evidence:stage.evidence!}})
  }) } catch(e) {
    if(!(e instanceof StorageFullError))throw e
    await withPremiumBrandTransaction(scope,async tx=>{
      if((await tx.query("UPDATE geo_employee_run SET speech=NULL,stage='{}',lease=NULL,lease_until=NULL,phase='空间不足，已退回预占' WHERE id=$1 AND lease=$2",[op.id,token])).rowCount)
        await releasePremiumOperationInTransaction(tx,ref)
    })
  }
  return cardReceipt(cardId,actorKey,requestId)
}
