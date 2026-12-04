import "server-only"
import { createHash } from "node:crypto"
import { paymentStorePool } from "@/lib/payment-store"
import { getPremiumOperationByRequest, releasePremiumOperationInTransaction, reservePremiumOperationInTransaction,
  settlePremiumOperationInTransaction, withPremiumBrandTransaction, type PremiumScope } from "@/lib/premium/store"
import { audioSource, pptMime, waveSegment } from "./media"
import { officeProvider, structure, summary, type OfficeProvider } from "./providers"
import { buildPresentation } from "./presentation"
import { fail, field, getFile, idOk, manager, newId, putFile, requestOk, StorageFullError } from "./store"
import { maxMeetingSeconds, type Recap, type Slide } from "./types"

type OfficeInput={kind:"presentation";title:string;brief:string}|{kind:"meeting";title:string;recordingId:string}
type Stage={slides?:Slide[];segments?:{text:string;recap:Recap|null}[];recap?:Recap}
const actor=(scope:PremiumScope)=>"office:"+createHash("sha256").update(scope.ownerUserId).digest("hex")
export async function startOffice(scope:PremiumScope,body:Record<string,unknown>) {
  await manager(scope)
  if (!requestOk(body.requestId) || !["meeting","presentation"].includes(String(body.kind))) fail(400,"任务类型或请求编号无效。")
  if (body.confirmCredits!==100) fail(400,"请先确认本份交付物的价格为 100 分。")
  const title=field(body.title,90), requestId=body.requestId
  let input:OfficeInput
  if (body.kind==="meeting") {
    if (!idOk(body.recordingId)) fail(400,"请先上传录音。")
    const f=await getFile(scope,body.recordingId)
    if (f.kind!=="recording" || !f.seconds) fail(400,"请选择已核实时长的品牌私有录音。")
    if (f.seconds>maxMeetingSeconds) fail(422,"单次会议处理上限为 120 分钟。请联系运营安排，本次尚未扣分。")
    input={kind:"meeting",title,recordingId:f.id}
  } else input={kind:"presentation",title,brief:field(body.brief,20000)}
  return withPremiumBrandTransaction(scope,async db=>{
    const {operation,created}=await reservePremiumOperationInTransaction(db,{scope,actorKey:actor(scope),requestId,
      action:input.kind==="presentation"?"employee_presentation":"employee_meeting",
      inputDigest:createHash("sha256").update(JSON.stringify(input)).digest("hex")})
    if (created) await db.query("INSERT INTO geo_employee_run(id,input) VALUES($1,$2)",[operation.id,input])
    return {requestId,status:operation.status}
  })
}
export async function readOffice(scope:PremiumScope,requestId:string) {
  await manager(scope)
  if (!requestOk(requestId)) fail(404,"任务不存在。")
  const op=await getPremiumOperationByRequest({scope,actorKey:actor(scope),requestId})
  if (!op || !["employee_meeting","employee_presentation"].includes(op.action)) fail(404,"任务不存在。")
  const {rows:[r]}=await paymentStorePool().query("SELECT phase,artifact_id FROM geo_employee_run WHERE id=$1",[op.id])
  return {id:op.id,requestId,status:op.status,phase:r.phase as string,fileId:r.artifact_id as string|null}
}
class LeaseChanged extends Error {}
function checkLease(rowCount:number|null) { if (!rowCount) throw new LeaseChanged("lease changed") }
export async function processOffice(scope:PremiumScope, requestId:string, provider:OfficeProvider=officeProvider) {
  const op=await getPremiumOperationByRequest({scope,actorKey:actor(scope),requestId})
  if (!op || op.status!=="reserved" || !["employee_meeting","employee_presentation"].includes(op.action)) return
  const token=newId(), db=paymentStorePool(), ref={scope,operationId:op.id,actorKey:actor(scope)}
  const {rows:[claimed]}=await db.query<{input:OfficeInput;stage:Stage}>(`UPDATE geo_employee_run SET lease=$2,lease_until=now()+interval '6 minutes',
    phase='处理中' WHERE id=$1 AND (lease_until IS NULL OR lease_until<now()) AND artifact_id IS NULL AND
    EXISTS(SELECT 1 FROM geo_premium_operations WHERE id=$1 AND status='reserved') RETURNING input,stage`,[op.id,token])
  if (!claimed) return
  const {input,stage}=claimed, usage={ownerUserId:scope.ownerUserId,operationId:op.id}
  // Any expired worker is fenced off from checkpoints, refunds and settlement.
  async function checkpoint(phase:string) {
    checkLease((await db.query(`UPDATE geo_employee_run SET stage=$3,phase=$4,lease_until=now()+interval '6 minutes'
      WHERE id=$1 AND lease=$2`,[op!.id,token,stage,phase])).rowCount)
  }
  let file:{kind:"ppt"|"recap";mime:string;body:Buffer;title:string}
  try {
    if (input.kind==="presentation") {
      if (!stage.slides) {
        stage.slides=structure.parse({slides:await provider.slides(input.title,input.brief,usage)}).slides
        await checkpoint("页内容已保存，正在排版")
      }
      file={kind:"ppt",mime:pptMime,title:input.title,body:await buildPresentation(input.title,stage.slides)}
    } else {
      const rec=await getFile(scope,input.recordingId,true)
      if (!rec.body || !rec.seconds || rec.kind!=="recording") fail(422,"原录音不可读。")
      const chunk=600, count=Math.ceil(rec.seconds/chunk), segments=stage.segments??=[]
      await audioSource(rec.body,async(path,fmt)=>{
        for (let i=0;i<count;i++) {
          if (!segments[i]) {
            const wave=await waveSegment(path,fmt,i*chunk,Math.min(chunk,rec.seconds!-i*chunk))
            let text:string
            try { text=await provider.transcribe(wave,usage) } catch { text=await provider.transcribe(wave,usage) }
            segments[i]={text,recap:null}; await checkpoint(`已转写 ${i+1}/${count} 段`)
          }
          if (count>1 && segments[i].text && !segments[i].recap) {
            segments[i].recap=summary.parse(await provider.summarize(input.title,segments[i].text,usage)); await checkpoint(`已整理 ${i+1}/${count} 段`)
          }
        }
      })
      if (!segments.some(s=>s.text.trim())) fail(422,"录音中未识别到可复盘的发言。")
      if (!stage.recap) {
        const digest=count===1?segments[0].text:segments.flatMap(s=>s.recap?[JSON.stringify(s.recap)]:[]).join("\n")
        stage.recap=summary.parse(await provider.summarize(input.title,digest,usage)); await checkpoint("复盘已整理")
      }
      const r=stage.recap, list=(s:string[])=>s.length?s.map(x=>"• "+x).join("\n"):"未明确"
      const transcript=segments.map((s,i)=>`[${Math.floor(i*chunk/60)} 分钟起]\n${s.text||"此段未识别到发言"}`).join("\n\n")
      file={kind:"recap",mime:"text/plain; charset=utf-8",title:input.title+" · 会议复盘",
        body:Buffer.from(`${input.title}\n\n会议摘要\n${r.summary}\n\n明确决定\n${list(r.decisions)}\n\n后续待办\n${list(r.actions)}\n\n逐字稿\n${transcript}\n`)}
    }
  } catch(e) {
    if (e instanceof LeaseChanged) return
    // No deliverable or settlement attempted. Keep the original private audio.
    await withPremiumBrandTransaction(scope,async tx=>{
      const updated=await tx.query("UPDATE geo_employee_run SET lease=NULL,lease_until=NULL,phase='处理未完成，预占已退还' WHERE id=$1 AND lease=$2",[op.id,token])
      if (updated.rowCount) await releasePremiumOperationInTransaction(tx,ref)
    })
    return
  }
  // A commit acknowledgement can be lost: do not release on this path.
  try { await withPremiumBrandTransaction(scope,async tx=>{
    const active=await tx.query("SELECT id FROM geo_employee_run WHERE id=$1 AND lease=$2 FOR UPDATE",[op.id,token])
    if (!active.rowCount) return
    const id=newId()
    await putFile(tx,scope,{...file,id})
    await tx.query("UPDATE geo_employee_run SET phase='已完成',artifact_id=$2,lease=NULL,lease_until=NULL WHERE id=$1",[op.id,id])
    await settlePremiumOperationInTransaction(tx,{...ref,result:{fileId:id,title:file.title,kind:input.kind}})
  }) } catch(e) {
    if(!(e instanceof StorageFullError))throw e
    await withPremiumBrandTransaction(scope,async tx=>{
      if((await tx.query("UPDATE geo_employee_run SET phase='空间不足，预占已退还',lease=NULL,lease_until=NULL WHERE id=$1 AND lease=$2",[op.id,token])).rowCount)
        await releasePremiumOperationInTransaction(tx,ref)
    })
  }
}
