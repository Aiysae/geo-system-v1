import { NextRequest } from "next/server"
import { getUserById } from "@/lib/auth"
import { resolveOperationAccess } from "@/lib/team-access"
import { canManageOfficial } from "@/lib/publishing-official/permissions"
import { officialRolloutEnabled } from "@/lib/publishing-rollout"
import { callbackPath, deliveryKey, exchangeIdentity, OfficialError, providerConfig } from "@/lib/publishing-official/provider"
import { existingStore } from "@/lib/publishing-official/store"

export const runtime="nodejs"
export const dynamic="force-dynamic"
const headers={"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}
const finish=(notice:"review"|"closed")=>new Response(null,{status:303,headers:{...headers,Location:callbackPath+"?notice="+notice}})
export async function GET(req:NextRequest) {
  const q=req.nextUrl.searchParams
  if(!q.has("state")&&!q.has("code")){
    const review=q.get("notice")==="review"
    const msg=review?"请返回原工作台核对账号，点击「确认绑定」后才会保存。":"本次授权未完成。请返回原工作台查看状态或重新授权。"
    return new Response('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>势途 GEO · 官网授权</title><main><h1>返回工作台</h1><p>'+msg+'</p><p>可以关闭这个标签页。</p></main></html>',{headers:{...headers,"Content-Type":"text/html; charset=utf-8"}})
  }
  let id="",denied=false
  try{
    const cfg=providerConfig(),db=existingStore(false)
    if(!cfg||!db||q.getAll("state").length!==1||q.getAll("code").length>1)return finish("closed")
    const ticket=db.claim(q.get("state")||"",cfg.app);id=ticket.id
    denied=q.get("error")==="access_denied" && !q.get("code")
    if(!q.get("code")||q.has("error")||q.has("error_code"))throw new OfficialError("未获得官网授权，请重新发起")
    const permitted=async()=>{
      if(!officialRolloutEnabled("douyin",ticket.client,ticket.owner))return false
      if((await getUserById(ticket.actor))?.status!=="active")return false
      const a=await resolveOperationAccess({userId:ticket.actor,clientId:ticket.client,teamId:ticket.team||undefined,module:"feedback",action:"edit"})
      return a.ok && canManageOfficial(a.access) && a.access.dataOwnerUserId===ticket.owner
    }
    if(!await permitted())throw new OfficialError("该客户的授权入口或操作权限已变更")
    const key=ticket.video?deliveryKey():null
    if(ticket.video&&!key)throw new OfficialError("发视频授权入口已关闭")
    const {grant,...identity}=await exchangeIdentity(cfg,q.get("code")!,fetch,ticket.video)
    if(!await permitted()||ticket.video&&!deliveryKey())throw new OfficialError("该客户的授权入口或操作权限已变更")
    db.stage(id,identity,key&&grant?{key,grant}:undefined)
    return finish("review")
  }catch(e){
    try { if(id)existingStore(false)?.fail(id,e instanceof OfficialError?e.message:"官网授权未完成，请重试",denied) }catch{ /* A generic clean page remains safe if storage is unavailable. */ }
    return finish("closed")
  }
}
