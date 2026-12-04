import "server-only"
import { execFile } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import JSZip from "jszip"
import { AgentApiError, readBoundedAgentBody } from "@/lib/agent/api"
import { paymentStorePool } from "@/lib/payment-store"
import { withPremiumBrandTransaction, type PremiumScope } from "@/lib/premium/store"
import { assertStorage, fail, field, idOk, putFile, scoped } from "./store"
import { maxFileSize, maxMeetingSeconds, resourceKinds, uploadChunk, type FileKind } from "./types"

const exec = promisify(execFile)
export const pptMime = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
function audioType(b: Buffer) {
  if (b.toString("ascii",0,4)==="RIFF" && b.toString("ascii",8,12)==="WAVE") return ["wav","audio/wav"]
  if (b.subarray(0,4).toString("hex")==="1a45dfa3") return ["matroska","audio/webm"]
  if (b.toString("ascii",0,4)==="OggS") return ["ogg","audio/ogg"]
  if (b.toString("ascii",4,8)==="ftyp") return ["mov","audio/mp4"]
  if (b.toString("ascii",0,4)==="fLaC") return ["flac","audio/flac"]
  if (b.toString("ascii",0,3)==="ID3" || (b[0]===255 && (b[1]&224)===224)) return ["mp3","audio/mpeg"]
  return fail(415, "请选择有效的 WAV、MP3、M4A、WebM、FLAC 或 Ogg 音频。")
}
export async function audioSource<T>(body: Buffer, fn: (path: string, demuxer: string, mime: string) => Promise<T>): Promise<T> {
  const [demuxer,mime] = audioType(body)
  const dir = await mkdtemp(join(tmpdir(),"geo-recording-"))
  try {
    const path = join(dir,"audio")
    await writeFile(path,body,{mode:0o600})
    return await fn(path,demuxer,mime)
  } finally { await rm(dir,{recursive:true,force:true}) }
}
async function decoder(bin: "ffmpeg"|"ffprobe", args: string[], maxBuffer = 256_000, timeout = 120_000) {
  try {
    const {stdout} = await exec(process.env[bin === "ffprobe" ? "PREMIUM_FFPROBE_PATH" : "PREMIUM_FFMPEG_PATH"] || bin,
      args, {encoding:"buffer",maxBuffer,timeout})
    return stdout
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code==="ENOENT") fail(503, "录音处理服务尚未配置。")
    fail(422,"录音格式或时长未能核实，请检查文件。")
  }
}
const openArgs = (path: string, demuxer: string) => ["-protocol_whitelist","file,pipe","-f",demuxer,"-i",path]
export async function duration(path: string, fmt: string): Promise<number> {
  const data = await decoder("ffprobe",["-v","error","-select_streams","a:0","-show_entries","stream=index:format=duration","-of","json",...openArgs(path,fmt)])
  const probe = JSON.parse(data.toString())
  if (!probe.streams?.length) fail(422, "文件中没有可用的音轨。")
  const tooLong=()=>fail(422,"单次会议处理上限为 120 分钟。请联系运营安排，本次尚未扣分。")
  if (Number(probe.format?.duration)>maxMeetingSeconds) tooLong()
  // Check decoded time too: browser WebM has no duration header; malformed files
  // may lie in their metadata. Never decode an unbounded compressed recording.
  const progress = await decoder("ffmpeg",["-nostdin","-v","error","-progress","pipe:1",...openArgs(path,fmt),
    "-t",String(maxMeetingSeconds+1),"-map","0:a:0","-f","null","-"])
  const last = [...progress.toString().matchAll(/^out_time_us=(\d+)$/gm)].at(-1)
  const seconds = Number(last?.[1])/1e6
  if (!(seconds>0 && Number.isFinite(seconds))) fail(422,"录音时长无效。")
  if (seconds>maxMeetingSeconds) tooLong()
  return seconds
}
export async function waveSegment(path: string, fmt: string, from: number, seconds: number) {
  // Emit canonical mono PCM WAV (no unknown streaming RIFF lengths).
  const pcm = await decoder("ffmpeg",["-nostdin","-v","error","-ss",String(from),...openArgs(path,fmt),"-t",String(seconds),
    "-map","0:a:0","-ac","1","-ar","16000","-f","s16le","pipe:1"],Math.ceil(seconds*32000)+64_000)
  if (!pcm.length) fail(422,"录音片段没有声音数据。")
  const h=Buffer.alloc(44); h.write("RIFF"); h.writeUInt32LE(36+pcm.length,4); h.write("WAVEfmt ",8); h.writeUInt32LE(16,16)
  h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);h.writeUInt32LE(16000,24);h.writeUInt32LE(32000,28)
  h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);h.write("data",36);h.writeUInt32LE(pcm.length,40)
  return Buffer.concat([h,pcm])
}
export async function shortSpeech(b: Buffer, limit: number) {
  if (b.length > 4_000_000) fail(413,"语音文件过大。")
  const wave = await audioSource(b,(path,fmt)=>waveSegment(path,fmt,0,limit+1))
  if (wave.length-44>32000*limit) fail(422,`请将语音控制在 ${limit} 秒以内。`)
  return wave
}
async function inspect(kind: FileKind, b: Buffer): Promise<{mime:string; seconds?:number}> {
  const sig=b.subarray(0,16), hex=sig.toString("hex"), head=sig.toString("ascii")
  if (kind==="recording") return audioSource(b,async(path,fmt,mime)=>({mime,seconds:await duration(path,fmt)}))
  if ((kind==="pdf" || kind==="quote") && head.startsWith("%PDF-") && b.subarray(-2048).includes("%%EOF")) return {mime:"application/pdf"}
  if (kind==="video" && ["ftyp"].includes(head.slice(4,8))) return {mime:"video/mp4"}
  if (kind==="video" && hex.startsWith("1a45dfa3")) return {mime:"video/webm"}
  if (kind==="ppt" && hex.startsWith("504b0304")) {
    try {
      const zip=await JSZip.loadAsync(b)
      if (zip.file("[Content_Types].xml") && zip.file("ppt/presentation.xml") && !zip.file("ppt/vbaProject.bin")) return {mime:pptMime}
    } catch { /* Reject unreadable packages. */ }
  }
  if (kind==="panorama" || kind==="poster") {
    if (hex.startsWith("ffd8ff")) return {mime:"image/jpeg"}
    if (hex.startsWith("89504e470d0a1a0a")) return {mime:"image/png"}
    if (head.startsWith("RIFF") && head.slice(8,12)==="WEBP") return {mime:"image/webp"}
  }
  return fail(415,"文件内容与资料类型不匹配。全景/海报支持 JPG、PNG、WebP，视频支持 MP4/WebM，报价单使用 PDF，演示文件使用 PPTX。")
}
export async function bytesFromRequest(request: Request, limit: number) {
  try {
    const b=await readBoundedAgentBody(request,limit)
    if (!b.length) fail(400,"请选择文件。")
    return Buffer.from(b)
  } catch(e) { if (e instanceof AgentApiError) fail(e.status,"文件超过单次传输上限。"); throw e }
}
export async function writePart(scope: PremiumScope, uploadId: string, part: string, body: Buffer) {
  if (!idOk(uploadId) || !/^\d{1,2}$/.test(part) || Number(part)>=Math.ceil(maxFileSize/uploadChunk) || !body.length ||
    body.length>Math.min(uploadChunk,maxFileSize-Number(part)*uploadChunk)) fail(400,"上传分片无效。")
  await withPremiumBrandTransaction(scope,async db=>{
    const s=scoped(scope)
    await db.query("DELETE FROM geo_employee_upload_part WHERE owner_user_id=$1 AND client_id=$2 AND created_at<now()-interval '1 day'",s)
    const {rows:[prior]}=await db.query("SELECT body=$5::bytea AS same FROM geo_employee_upload_part WHERE owner_user_id=$1 AND client_id=$2 AND upload_id=$3 AND n=$4",[...s,uploadId,Number(part),body])
    if (prior) { if (!prior.same) fail(409,"同一上传编号的文件内容已改变。");return }
    const {rows}=await db.query("SELECT upload_id,sum(octet_length(body))::int AS bytes FROM geo_employee_upload_part WHERE owner_user_id=$1 AND client_id=$2 GROUP BY upload_id",s)
    if ((!rows.some(r=>r.upload_id===uploadId)&&rows.length>=2) || rows.reduce((n,r)=>n+r.bytes,body.length)>2*maxFileSize) {
      fail(429,"当前品牌最多同时暂存 2 份上传、共 200 MB。请完成或取消已有上传后重试。")
    }
    if ((rows.find(r=>r.upload_id===uploadId)?.bytes||0)+body.length>maxFileSize) fail(413,"单文件最大 100 MB。")
    await assertStorage(db,scope,rows.reduce((n,r)=>n+r.bytes,body.length))
    await db.query("INSERT INTO geo_employee_upload_part(owner_user_id,client_id,upload_id,n,body) VALUES($1,$2,$3,$4,$5)",[...s,uploadId,Number(part),body])
  })
}
export async function cancelUpload(scope:PremiumScope,id:string) {
  if (!idOk(id)) fail(400,"上传编号无效。")
  await withPremiumBrandTransaction(scope,db=>db.query("DELETE FROM geo_employee_upload_part WHERE owner_user_id=$1 AND client_id=$2 AND upload_id=$3",[...scoped(scope),id]))
}
export async function finishUpload(scope: PremiumScope, data: Record<string,unknown>) {
  const { uploadId, size, kind }=data, title=field(data.title,120)
  if (!idOk(uploadId) || !Number.isInteger(size) || Number(size)<1 || Number(size)>maxFileSize
    || typeof kind!=="string" || ![...Object.keys(resourceKinds),"recording"].includes(kind)) fail(400,"请选择类型、文件和名称。单文件最大 100 MB。")
  const s=scoped(scope), db=paymentStorePool()
  const existing=async()=> (await db.query("SELECT id,kind,bytes,title FROM geo_employee_file WHERE owner_user_id=$1 AND client_id=$2 AND id=$3",[...s,uploadId])).rows[0]
  const match=(prior:{id:string;kind:string;bytes:number;title:string}) => {
    if (prior.kind!==kind || prior.bytes!==size || prior.title!==title) fail(409,"此上传编号已经用于另一份文件。")
    return {id:prior.id}
  }
  await db.query("DELETE FROM geo_employee_upload_part WHERE owner_user_id=$1 AND client_id=$2 AND created_at<now()-interval '1 day'",s)
  const prior=await existing()
  if (prior) return match(prior)
  const {rows}=await db.query<{n:number;body:Buffer}>("SELECT n,body FROM geo_employee_upload_part WHERE owner_user_id=$1 AND client_id=$2 AND upload_id=$3 ORDER BY n",[...s,uploadId])
  if (rows.length!==Math.ceil(Number(size)/uploadChunk) || rows.some((r,i)=>r.n!==i || r.body.length!==Math.min(uploadChunk,Number(size)-i*uploadChunk))) {
    const completed=await existing()
    if (completed) return match(completed)
    fail(409,"文件尚未传输完整，请重试。")
  }
  const body=Buffer.concat(rows.map(r=>r.body),Number(size)), verified=await inspect(kind as FileKind,body)
  await withPremiumBrandTransaction(scope,async tx=>{
    const old=(await tx.query("SELECT id,kind,bytes,title FROM geo_employee_file WHERE owner_user_id=$1 AND client_id=$2 AND id=$3",[...s,uploadId])).rows[0]
    if (old) { match(old); return }
    await putFile(tx,scope,{id:uploadId,kind:kind as FileKind,title,body,...verified})
    await tx.query("DELETE FROM geo_employee_upload_part WHERE owner_user_id=$1 AND client_id=$2 AND upload_id=$3",[...s,uploadId])
  })
  return {id:uploadId}
}
