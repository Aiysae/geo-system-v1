import { NextRequest,NextResponse } from "next/server"
import { z } from "zod"
import { OfficialError } from "../provider"
import { PlatformFailure } from "./protocol"

export function reply(data:unknown,status=200){
  return NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"}})
}
export function error(e:unknown){
  if(e instanceof OfficialError)return reply({error:e.message},e.status)
  if(e instanceof z.ZodError||e instanceof SyntaxError)return reply({error:"操作输入不完整或超出限制"},400)
  if(e instanceof PlatformFailure)return reply({error:e.message},e.category==="unknown"?502:409)
  return reply({error:"公众号授权或分发暂不可用，请稍后重试"},503)
}
export function sameOrigin(req:NextRequest,known:string|undefined){
  try{
    const origin=req.headers.get("origin")
    if(!origin)return false
    return origin===new URL(known||req.nextUrl.origin).origin
  }catch{return false}
}
/** Next can construct nextUrl from the internal listen port. The TLS proxy must
 * pass the canonical Host and overwrite X-Forwarded-Proto itself. */
export function onWechatOrigin(req:NextRequest,canonical:string){
  const expected=new URL(canonical)
  const host=req.headers.get("host")||req.nextUrl.host
  const scheme=req.headers.get("x-forwarded-proto")||req.nextUrl.protocol.slice(0,-1)
  return scheme==="https"&&host.toLowerCase()===expected.host
}
export async function readBody(req:Request,max:number){
  const l=Number(req.headers.get("content-length")||0)
  if(Number.isFinite(l)&&l>max)throw new OfficialError("请求超过大小限制",413)
  if(!req.body)return ""
  const reader=req.body.getReader()
  const blocks:Uint8Array[]=[]
  let size=0
  try{
    for(;;){
      const {done,value}=await reader.read()
      if(done)break
      size+=value.byteLength
      if(size>max){await reader.cancel();throw new OfficialError("请求超过大小限制",413)}
      blocks.push(value)
    }
  }finally{reader.releaseLock()}
  return Buffer.concat(blocks).toString("utf-8")
}
