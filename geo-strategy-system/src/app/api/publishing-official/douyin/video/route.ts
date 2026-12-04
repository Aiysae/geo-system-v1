import { NextRequest,NextResponse } from "next/server"
import { z } from "zod"
import { requireUserId } from "@/lib/with-credits"
import { resolveOperationAccess } from "@/lib/team-access"
import { canManageOfficial } from "@/lib/publishing-official/permissions"
import { OfficialError,deliveryKey,providerConfig,videoLimit } from "@/lib/publishing-official/provider"
import { existingStore,runtimeSupported } from "@/lib/publishing-official/store"
import { officialRolloutEnabled } from "@/lib/publishing-rollout"

export const runtime="nodejs"
export const dynamic="force-dynamic"
const respond=(data:unknown,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"}})
const id=z.string().uuid()
const client=z.string().trim().min(1).max(160)
const upperBound=videoLimit+32_768
let inflight=0

async function readForm(request:NextRequest) {
  if(Number(request.headers.get("content-length"))>upperBound)throw new OfficialError("视频超过 16 MB",413)
  if(!request.body)throw new OfficialError("缺少视频文件")
  const reader=request.body.getReader(),blocks:Uint8Array[]=[]
  let count=0
  try{
    for(;;){
      const {done,value}=await reader.read();if(done)break
      count+=value.byteLength
      if(count>upperBound){void reader.cancel().catch(()=>{});throw new OfficialError("视频超过 16 MB",413)}
      blocks.push(value)
    }
  }finally{reader.releaseLock()}
  try{return await new Response(new Uint8Array(Buffer.concat(blocks)),{headers:{"content-type":request.headers.get("content-type")!}}).formData()}
  catch{throw new OfficialError("视频请求格式无效",400)}
}

async function mutate(request:NextRequest,cancel:boolean) {
  const auth=await requireUserId();if(!auth.ok)return auth.response
  const cfg=providerConfig(),key=deliveryKey()
  const configured=process.env.PUBLIC_APP_URL||process.env.NEXT_PUBLIC_APP_URL||cfg?.redirect
  if(!configured||new URL(configured).origin!==request.headers.get("origin"))return respond({error:"请从当前工作台操作"},403)
  const q=request.nextUrl.searchParams
  const clientId=client.parse(q.get("clientId")),teamId=client.optional().parse(q.get("teamId")||undefined)
  const a=await resolveOperationAccess({userId:auth.userId,clientId,teamId,module:"feedback",action:"edit"})
  if(!a.ok||!canManageOfficial(a.access))return respond({error:"没有向该客户的抖音账号投稿的权限"},403)
  const s={owner:a.access.dataOwnerUserId,client:a.access.clientId,actor:a.access.actorUserId,team:a.access.teamId||""}
  const db=runtimeSupported()?existingStore(false):null
  if(cancel){
    const job=id.parse(q.get("jobId"))
    if(!db)return respond({error:"没有可取消的投稿"},409)
    db.cancelVideo(s,job)
    return respond({ok:true})
  }
  if(!cfg||!key||!db||!officialRolloutEnabled("douyin",s.client,s.owner))return respond({error:"未开放抖音发视频能力"},409)
  if(!request.headers.get("content-type")?.toLowerCase().startsWith("multipart/form-data;"))return respond({error:"需要上传 MP4 文件"},415)
  if(inflight>=3)return respond({error:"上传暂忙，请稍后重试"},429)
  inflight++
  try{
    const data=await readForm(request)
    const fields=["video","caption","visibility","account","requestKey","confirmed"]
    if([...data.keys()].length!==fields.length||fields.some(f=>data.getAll(f).length!==1)||data.get("confirmed")!=="yes")
      throw new OfficialError("请确认投稿账号、视频与可见范围")
    const video=data.get("video")
    if(!video||typeof video==="string")throw new OfficialError("请选择 MP4 视频")
    if(video.size>videoLimit)throw new OfficialError("视频超过 16 MB",413)
    const v=z.object({account:id,requestKey:id,caption:z.string().trim().min(1).max(2000),visibility:z.enum(["0","1","2"])}).parse(Object.fromEntries(fields.slice(1,-1).map(f=>[f,data.get(f)])))
    const result=db.enqueueVideo(s,cfg.app,key,{...v,visibility:Number(v.visibility) as 0|1|2,video:Buffer.from(await video.arrayBuffer())})
    return respond({ok:true,jobId:result.id},202)
  }finally{inflight--}
}
async function handle(request:NextRequest,cancel:boolean){
  try{return await mutate(request,cancel)}catch(e){
    if(e instanceof OfficialError)return respond({error:e.message},e.status)
    if(e instanceof z.ZodError)return respond({error:"投稿信息不完整或超出限制"},400)
    return respond({error:"抖音投稿暂不可用，请稍后重试"},503)
  }
}
export const POST=(request:NextRequest)=>handle(request,false)
export const DELETE=(request:NextRequest)=>handle(request,true)
