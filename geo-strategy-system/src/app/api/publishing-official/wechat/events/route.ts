import { NextRequest } from "next/server"
import { wechatConfig,parseEvent } from "@/lib/publishing-official/wechat/protocol"
import { getWechatStore } from "@/lib/publishing-official/wechat/store"
import { runtimeSupported } from "@/lib/publishing-official/store"
import { onWechatOrigin,readBody } from "@/lib/publishing-official/wechat/http"

export const runtime="nodejs"
export const dynamic="force-dynamic"
export async function POST(req:NextRequest){
  const headers={"Cache-Control":"no-store","Referrer-Policy":"no-referrer","Content-Type":"text/plain; charset=utf-8"}
  const cfg=wechatConfig()
  if(!cfg||!runtimeSupported()||!onWechatOrigin(req,cfg.origin))return new Response("not configured",{headers,status:404})
  let event
  try{event=parseEvent(cfg,req.nextUrl.searchParams,await readBody(req,24_000))}
  catch{return new Response("invalid event",{headers,status:400})}
  try{getWechatStore(cfg,true)!.event(event);return new Response("success",{headers})}
  catch{return new Response("try again",{headers,status:503})}
}
