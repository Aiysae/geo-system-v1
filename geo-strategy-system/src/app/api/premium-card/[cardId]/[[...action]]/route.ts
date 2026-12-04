import type { NextRequest } from "next/server"
import { getClientIp, hitRateLimit } from "@/lib/rate-limit"
import { isSecureRequest } from "@/lib/request-security"
import { createVisitor, visitorActor, visitorCookie, visitorLifetime, assertNoQuery, readPublicJson, publicJson } from "@/lib/premium-public/http"
import { recordPremiumLead, recordPremiumVisit } from "@/lib/premium-site/leads"
import { askCard, cardReceipt, continueCard, replyAudio } from "@/lib/premium-card/answers"
import { cardError, fileResponse, safeHeaders, sameSite } from "@/lib/premium-card/http"
import { bytesFromRequest } from "@/lib/premium-card/media"
import { fail, field, requireCard } from "@/lib/premium-card/store"
export const runtime="nodejs"
export const dynamic="force-dynamic"
export const maxDuration=300
type Context={params:Promise<{cardId:string;action?:string[]}>}
const cookieId=(id:string)=>"card:"+id
function actor(r:NextRequest,id:string) {
  return visitorActor(cookieId(id),r.cookies.get(visitorCookie)?.value) || fail(401,"请从员工名片重新进入。")
}
async function limit(r:Request,id:string,tag:string,max:number) {
  if (!(await hitRateLimit("premium-card-"+tag,id+":"+getClientIp(r),max,60)).ok) fail(429,"提交较频繁，请稍后再试。")
}
export async function GET(r:NextRequest,{params}:Context) {
  try {
    assertNoQuery(r)
    const {cardId,action=[]}=await params,card=await requireCard(cardId)
    if (!action.length) {
      const res=publicJson(card.view)
      let key=visitorActor(cookieId(cardId),r.cookies.get(visitorCookie)?.value)
      if (!key) {
        await limit(r,cardId,"sessions",20)
        const token=createVisitor(cookieId(cardId)); key=visitorActor(cookieId(cardId),token)!
        res.cookies.set(visitorCookie,token,{path:"/api/premium-card/"+cardId,httpOnly:true,secure:isSecureRequest(r),sameSite:"strict",maxAge:visitorLifetime})
      }
      await recordPremiumVisit({scope:card.scope,source:"card",sourceId:cardId,visitorKey:key,event:"view"})
      return res
    }
    if (action[0]==="files" && action.length===2) {
      if (!card.view.files.some(f=>f.id===action[1])) fail(404,"该资料未公开。")
      const key=visitorActor(cookieId(cardId),r.cookies.get(visitorCookie)?.value)
      if (key && !r.headers.get("range")) await recordPremiumVisit({scope:card.scope,source:"card",sourceId:cardId,visitorKey:key,event:"material"})
      return await fileResponse(card.scope,action[1],r)
    }
    const key=actor(r,cardId)
    if (action[0]==="receipts" && action.length===2) {const reply=await cardReceipt(cardId,key,action[1]);return publicJson(reply,reply.status==="pending"?202:200)}
    if (action[0]==="receipts" && action.length===3 && action[2]==="audio") return new Response(new Uint8Array(await replyAudio(cardId,key,action[1])),{headers:{...safeHeaders,"Content-Type":"audio/wav"}})
    fail(404,"入口不存在。")
  } catch(e) {return cardError(e)}
}
export async function POST(r:NextRequest,{params}:Context) {
  try {
    assertNoQuery(r);sameSite(r)
    const {cardId,action=[]}=await params,key=actor(r,cardId),card=await requireCard(cardId)
    if (action.length===1 && action[0]==="message") {
      await limit(r,cardId,"messages",12)
      const body=await readPublicJson(r,5800)
      if (Object.keys(body).some(k=>!["contact","message"].includes(k))) fail(400,"留言字段无效。")
      await recordPremiumLead({scope:card.scope,source:"card",sourceId:cardId,visitorKey:key,contact:field(body.contact,150),message:field(body.message,800),entry:card.view.name})
      return publicJson({saved:true})
    }
    if (action.length!==2) fail(404,"入口不存在。")
    await limit(r,cardId,"requests",60)
    let reply
    if (action[0]==="resume") reply=await continueCard(cardId,key,action[1])
    else if (action[0]==="voice") reply=await askCard(cardId,key,action[1],{audio:await bytesFromRequest(r,4_000_000)})
    else if (action[0]==="text") {
      const b=await readPublicJson(r,4500)
      if (Object.keys(b).some(k=>k!=="question")) fail(400,"提问字段无效。")
      reply=await askCard(cardId,key,action[1],{text:field(b.question,500)})
    } else fail(404,"入口不存在。")
    if (reply.status==="answered") await recordPremiumVisit({scope:card.scope,source:"card",sourceId:cardId,visitorKey:key,event:"inquiry"})
    return publicJson(reply,reply.status==="pending"?202:200)
  } catch(e){return cardError(e)}
}
