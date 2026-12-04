import { NextRequest } from "next/server"
import { z } from "zod"
import sharp from "sharp"
import { requireUserId } from "@/lib/with-credits"
import { resolveOperationAccess, type OperationAccessContext } from "@/lib/team-access"
import { canManageOfficial } from "@/lib/publishing-official/permissions"
import { OfficialError } from "@/lib/publishing-official/provider"
import { runtimeSupported } from "@/lib/publishing-official/store"
import { WechatAPI,wechatConfig } from "@/lib/publishing-official/wechat/protocol"
import { getWechatStore } from "@/lib/publishing-official/wechat/store"
import { componentToken } from "@/lib/publishing-official/wechat/runner"
import { authorizeWechat } from "@/lib/publishing-official/wechat/protocol"
import { wcAllowed } from "@/lib/publishing-official/wechat/service"
import { error,readBody,reply,sameOrigin } from "@/lib/publishing-official/wechat/http"

export const runtime="nodejs"
export const dynamic="force-dynamic"
const id=z.string().uuid()
const scope=z.object({clientId:z.string().trim().min(1).max(160),teamId:z.string().trim().min(1).max(160).optional()})
const content=z.object({
  title:z.string().trim().min(1).max(32),body:z.string().trim().min(1).max(12_000),
  cover:z.object({mime:z.enum(["image/png","image/jpeg"]),data:z.string().min(8).max(1_398_104).regex(/^[A-Za-z0-9+/]+={0,2}$/)}).strict(),
}).strict()
const input=z.discriminatedUnion("action",[
  scope.extend({action:z.literal("start"),id:id.optional()}).strict(),
  scope.extend({action:z.enum(["confirm","dismiss","remove","cancelJob"]),id}).strict(),
  scope.extend({action:z.literal("enqueue"),id,key:id,at:z.number().int().safe().optional(),mode:z.enum(["draft","publish"]),content,confirmed:z.literal(true)}).strict(),
])
function workspace(a:OperationAccessContext){return {owner:a.dataOwnerUserId,client:a.clientId,actor:a.actorUserId,team:a.teamId||""}}
export async function GET(req:NextRequest){
  try{
    const auth=await requireUserId();if(!auth.ok)return auth.response
    const params=scope.parse({clientId:req.nextUrl.searchParams.get("clientId"),teamId:req.nextUrl.searchParams.get("teamId")||undefined})
    const args={...params,userId:auth.userId,module:"feedback" as const}
    const a=await resolveOperationAccess({...args,action:"view"})
    if(!a.ok)return reply({error:"无权查看此客户的公众号"},403)
    const s=workspace(a.access),edit=await resolveOperationAccess({...args,action:"edit"})
    const canManage=edit.ok&&edit.access.dataOwnerUserId===s.owner&&canManageOfficial(edit.access)
    const cfg=wechatConfig()
    const store=cfg&&runtimeSupported()?getWechatStore(cfg,false):null
    const enabled=!!cfg&&!!store&&wcAllowed(s.owner,s.client)
    return reply({enabled,canManage,writes:enabled&&cfg?.publish===true,...(store?.view(s,canManage)||{accounts:[],jobs:[],attempts:[]})})
  }catch(e){return error(e)}
}
export async function POST(req:NextRequest){
  try{
    const auth=await requireUserId();if(!auth.ok)return auth.response
    const cfg=wechatConfig()
    if(!sameOrigin(req,cfg?.origin||process.env.PUBLIC_APP_URL||process.env.NEXT_PUBLIC_APP_URL))return reply({error:"请从当前工作台操作"},403)
    if(!req.headers.get("content-type")?.startsWith("application/json"))return reply({error:"请求格式无效"},415)
    const v=input.parse(JSON.parse(await readBody(req,1_480_000)))
    const a=await resolveOperationAccess({userId:auth.userId,clientId:v.clientId,teamId:v.teamId,module:"feedback",action:"edit"})
    if(!a.ok||!canManageOfficial(a.access))return reply({error:"无权操作该客户的公众号"},403)
    const s=workspace(a.access)
    if(!cfg||!runtimeSupported())return reply({error:"微信公众号官方接入尚未配置"},409)
    const store=getWechatStore(cfg,false)
    if(!store)return reply({error:"尚未完成公众号开放平台配置"},409)
    if(v.action==="remove")store.remove(s,v.id)
    else if(v.action==="dismiss")store.cancelIntent(s,v.id)
    else if(v.action==="cancelJob")store.cancelJob(s,v.id)
    else{
      if(!wcAllowed(s.owner,s.client))return reply({error:"此客户未开放微信公众号能力"},409)
      if(v.action==="start"){
        const api=new WechatAPI(cfg),target=v.id?store.authTarget(s,v.id):undefined
        const pre=await api.preauth(await componentToken(store,api))
        const t=store.start(s,v.id||null,pre.ttl)
        return reply({url:authorizeWechat(cfg,pre.code,t.state,target),requestId:t.requestId,expiresAt:t.expiresAt})
      }
      if(v.action==="confirm")return reply({ok:true,id:store.confirm(s,v.id)})
      if(v.action==="enqueue"){
        if(!cfg.publish)return reply({error:"此环境未开放平台写入"},409)
        const decoded=Buffer.from(v.content.cover.data,"base64")
        if(decoded.length>1_048_576||decoded.toString("base64")!==v.content.cover.data)throw new OfficialError("封面须为 1 MB 内的有效图片")
        try{
          const photo=sharp(decoded,{limitInputPixels:16_000_000,failOn:"error"})
          const meta=await photo.metadata()
          if((v.content.cover.mime==="image/png"?"png":"jpeg")!==meta.format||!meta.width||!meta.height)throw Error()
          // Re-encode to remove metadata and prevent content sniffing ambiguity.
          const clean=await (meta.format==="png"?photo.png():photo.jpeg({quality:87})).toBuffer()
          if(clean.length>1_048_576)throw Error()
          v.content.cover.data=clean.toString("base64")
        }catch{throw new OfficialError("封面须为 1 MB 内的有效 PNG 或 JPEG")}
        return reply({ok:true,jobId:store.enqueue(s,{account:v.id,key:v.key,mode:v.mode,at:v.at,content:v.content})},202)
      }
    }
    return reply({ok:true})
  }catch(e){return error(e)}
}
