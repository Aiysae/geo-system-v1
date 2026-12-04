import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { requireUserId } from "@/lib/with-credits"
import { resolveOperationAccess, type OperationAccessContext } from "@/lib/team-access"
import { canManageOfficial } from "@/lib/publishing-official/permissions"
import { officialRolloutEnabled } from "@/lib/publishing-rollout"
import { OfficialError, authorizeUrl, deliveryKey, providerConfig } from "@/lib/publishing-official/provider"
import { existingStore, runtimeSupported, type Workspace } from "@/lib/publishing-official/store"

export const runtime="nodejs"
export const dynamic="force-dynamic"
const json=(value: unknown, status=200)=>NextResponse.json(value,{status,headers:{"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"}})
const id = z.string().trim().min(1).max(160)
const scope = z.object({clientId:id,teamId:id.optional()})
const mutation = scope.extend({action:z.enum(["start","confirm","dismiss","remove"]),id:z.string().uuid().optional(),video:z.literal(true).optional()}).strict()

function workspace(a:OperationAccessContext):Workspace{return {owner:a.dataOwnerUserId,client:a.clientId,actor:a.actorUserId,team:a.teamId||""}}
function failure(e: unknown) {
  if(e instanceof OfficialError)return json({error:e.message},e.status)
  if(e instanceof z.ZodError || e instanceof SyntaxError)return json({error:"请求内容无效"},400)
  return json({error:"官网账号服务暂时不可用，请稍后重试"},503)
}
function originAllowed(req:NextRequest) {
  const origin=req.headers.get("origin")
  if(!origin)return false
  const configured=process.env.PUBLIC_APP_URL||process.env.NEXT_PUBLIC_APP_URL||providerConfig()?.redirect
  try {
    return configured ? origin===new URL(configured).origin :
      new URL(origin).origin===origin && new URL(origin).host===(req.headers.get("host")||req.nextUrl.host) && new URL(origin).protocol===req.nextUrl.protocol
  } catch {return false}
}
export async function GET(req:NextRequest){
  try{
    const user=await requireUserId(); if(!user.ok)return user.response
    const input=scope.parse({clientId:req.nextUrl.searchParams.get("clientId"),teamId:req.nextUrl.searchParams.get("teamId")||undefined})
    const args={...input,userId:user.userId,module:"feedback" as const}
    const view=await resolveOperationAccess({...args,action:"view"})
    if(!view.ok)return json({error:"没有该客户账号的查看权限"},403)
    const edit=await resolveOperationAccess({...args,action:"edit"})
    const s=workspace(view.access)
    const canManage=edit.ok && edit.access.dataOwnerUserId===s.owner && canManageOfficial(edit.access)
    const cfg=providerConfig()
    const enabled=!!cfg && officialRolloutEnabled("douyin",s.client,s.owner) && runtimeSupported()
    const db=existingStore(false)
    const writes=enabled&&!!deliveryKey()
    return json({enabled,writes,canManage,provider:"douyin",...(db?.list(s,canManage,writes?cfg?.app:undefined) || {accounts:[],pending:[],attempts:[]}),
      jobs:db?.videoStatus(s)||[]})
  }catch(e){return failure(e)}
}
export async function POST(req:NextRequest){
  try{
    const user=await requireUserId(); if(!user.ok)return user.response
    if(!originAllowed(req))return json({error:"请从当前工作台操作"},403)
    if(!req.headers.get("content-type")?.startsWith("application/json"))return json({error:"需要 JSON 请求"},415)
    if(Number(req.headers.get("content-length")||0)>4096)return json({error:"请求过长"},413)
    const raw=await req.text();if(raw.length>4096)return json({error:"请求过长"},413)
    const input=mutation.parse(JSON.parse(raw))
    if(input.video&&input.action!=="start")return json({error:"发视频权限只能从官网发起"},400)
    const access=await resolveOperationAccess({userId:user.userId,clientId:input.clientId,teamId:input.teamId,module:"feedback",action:"edit"})
    if(!access.ok || !canManageOfficial(access.access))return json({error:"没有管理该客户账号的权限"},403)
    const s=workspace(access.access),cfg=providerConfig()
    if(input.action==="start" || input.action==="confirm"){
      if(!cfg||!officialRolloutEnabled("douyin",s.client,s.owner)||!runtimeSupported())return json({error:"此客户尚未开放官网授权"},409)
      const db=existingStore(true)!
      if(input.action==="start"){
        if(input.video&&!deliveryKey())return json({error:"未开放抖音发视频能力"},409)
        const ticket=db.start(s,cfg.app,input.id||null,input.video)
        return json({url:authorizeUrl(cfg,ticket.state,input.video),requestId:ticket.requestId,expiresAt:ticket.expiresAt})
      }
      if(!input.id)return json({error:"需指定要确认的授权"},400)
      db.confirm(s,input.id,cfg.app,deliveryKey())
    }else{
      const db=existingStore(false)
      if(!input.id||!db)return json({error:"此记录不存在或已失效"},404)
      if(input.action==="dismiss")db.dismiss(s,input.id);else db.remove(s,input.id)
    }
    return json({ok:true})
  }catch(e){return failure(e)}
}
