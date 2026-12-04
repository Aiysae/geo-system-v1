import { NextRequest } from "next/server"
import { wechatConfig,WechatAPI,wcCallback } from "@/lib/publishing-official/wechat/protocol"
import { getWechatStore } from "@/lib/publishing-official/wechat/store"
import { componentToken } from "@/lib/publishing-official/wechat/runner"
import { canOperate,wcAllowed } from "@/lib/publishing-official/wechat/service"

import { onWechatOrigin } from "@/lib/publishing-official/wechat/http"

export const runtime="nodejs"
export const dynamic="force-dynamic"
const headers={"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}
const finish=(notice:string)=>new Response(null,{status:303,headers:{...headers,Location:wcCallback+"?notice="+notice}})
export async function GET(req:NextRequest){
  const q=req.nextUrl.searchParams
  if(!q.has("state")&&!q.has("auth_code")){
    const message=q.get("notice")==="review"?"请返回势途工作台，核对公众号并确认绑定。":"本次未完成授权，请返回势途工作台重新发起。"
    return new Response('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>势途 GEO · 公众号授权</title><main><h1>返回工作台</h1><p>'+message+'</p></main></html>',
      {headers:{...headers,"Content-Type":"text/html; charset=utf-8"}})
  }
  let db:null|ReturnType<typeof getWechatStore>=null,id=""
  try{
    const cfg=wechatConfig()
    if(!cfg||q.getAll("state").length!==1||q.getAll("auth_code").length!==1||!onWechatOrigin(req,cfg.origin))return finish("closed")
    db=getWechatStore(cfg,false)
    if(!db)return finish("closed")
    const t=db.claim(q.get("state")||"");id=t.id
    const allowed=()=>wcAllowed(t.owner,t.client)&&canOperate(t)
    if(!await allowed())throw Error("not permitted")
    const api=new WechatAPI(cfg)
    const g=await api.exchange(await componentToken(db,api),q.get("auth_code")!)
    if(!await allowed())throw Error("not permitted")
    db.stage(id,g)
    return finish("review")
  }catch{
    try{if(id)db?.fail(id)}catch{/* clean redirect is independent of database health */}
    return finish("closed")
  }
}
