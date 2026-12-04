import { after } from "next/server"
import { assertNoQuery, publicJson, readPublicJson } from "@/lib/premium-public/http"
import { cardError, fileResponse, ownerScope, sameSite } from "@/lib/premium-card/http"
import { bytesFromRequest, cancelUpload, finishUpload, writePart } from "@/lib/premium-card/media"
import { processOffice, readOffice, startOffice } from "@/lib/premium-card/office"
import { fail, manageView, manager, removeFile, saveCard } from "@/lib/premium-card/store"
import { uploadChunk } from "@/lib/premium-card/types"
export const runtime="nodejs"
export const dynamic="force-dynamic"
export const maxDuration=300
type Context={params:Promise<{clientId:string;action?:string[]}>}
export async function DELETE(r:Request,{params}:Context) {
  try{
    assertNoQuery(r);sameSite(r)
    const {clientId,action=[]}=await params,scope=await ownerScope(clientId)
    await manager(scope)
    if(action.length!==2)fail(404,"入口不存在。")
    if(action[0]==="parts"){await cancelUpload(scope,action[1]);return publicJson({cancelled:true})}
    if(action[0]==="files"){await removeFile(scope,action[1]);return publicJson({removed:true})}
    fail(404,"入口不存在。")
  }catch(e){return cardError(e)}
}
export async function GET(r:Request,{params}:Context) {
  try {
    assertNoQuery(r)
    const {clientId,action=[]}=await params,scope=await ownerScope(clientId)
    if (!action.length) return publicJson(await manageView(scope))
    if (action.length===2 && action[0]==="jobs") return publicJson(await readOffice(scope,action[1]))
    if (action.length===2 && action[0]==="files") { await manager(scope);return await fileResponse(scope,action[1],r) }
    fail(404,"入口不存在。")
  } catch(e) {return cardError(e)}
}
export async function PUT(r:Request,{params}:Context) {
  try {
    assertNoQuery(r);sameSite(r)
    const {clientId,action=[]}=await params,scope=await ownerScope(clientId)
    if (!action.length) return publicJson(await saveCard(scope,await readPublicJson(r,60_000)))
    if (action.length===3 && action[0]==="parts") {
      await manager(scope)
      await writePart(scope,action[1],action[2],await bytesFromRequest(r,uploadChunk))
      return publicJson({received:true})
    }
    fail(404,"入口不存在。")
  } catch(e) {return cardError(e)}
}
export async function POST(r:Request,{params}:Context) {
  try {
    assertNoQuery(r);sameSite(r)
    const {clientId,action=[]}=await params,scope=await ownerScope(clientId)
    if (action.length===1 && action[0]==="files") {
      await manager(scope)
      return publicJson(await finishUpload(scope,await readPublicJson(r,3000)))
    }
    if ((action.length===1 || action.length===2) && action[0]==="jobs") {
      const job=action.length===1?await startOffice(scope,await readPublicJson(r,85_000)):await readOffice(scope,action[1])
      if (job.status==="reserved") after(()=>processOffice(scope,job.requestId))
      return publicJson(job,job.status==="reserved"?202:200)
    }
    fail(404,"入口不存在。")
  } catch(e) {return cardError(e)}
}
