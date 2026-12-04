import "server-only"
import { getCurrentUser } from "@/lib/auth"
import { getClientAccountLink } from "@/lib/client-accounts"
import { paymentStorePool } from "@/lib/payment-store"
import { publicFailure, publicJson } from "@/lib/premium-public/http"
import { PremiumStoreError, type PremiumScope } from "@/lib/premium/store"
import { fail, getFile, scoped } from "./store"
import type { FileInfo } from "./types"

export async function ownerScope(clientId:string):Promise<PremiumScope> {
  const user=await getCurrentUser()
  if (!user) fail(401,"请先登录。")
  if (user.managedByUserId || await getClientAccountLink(user.id)) fail(403,"此功能仅供签约品牌主账号使用。")
  return {ownerUserId:user.id,clientId}
}
export function cardError(e:unknown) {
  return e instanceof PremiumStoreError?publicJson({error:e.message},e.status):publicFailure(e)
}
export function sameSite(r:Request) { if (r.headers.get("sec-fetch-site")==="cross-site") fail(403,"请从当前页面提交。") }
export const safeHeaders={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"}
function filename(f:FileInfo) {
  const ext = f.kind==="recap"?"txt":f.kind==="ppt"?"pptx":f.mime==="audio/mpeg"?"mp3":f.mime==="audio/mp4"?"m4a":f.mime.split("/")[1]
  return f.title.toLowerCase().endsWith("."+ext)?f.title:f.title+"."+ext
}
export async function fileResponse(scope:PremiumScope,id:string,request:Request) {
  const f=await getFile(scope,id),size=f.bytes, range=request.headers.get("range")
  let start=0,end=size-1
  const headers=new Headers({...safeHeaders,"Accept-Ranges":"bytes","Content-Type":f.mime,"Content-Disposition":
    `${f.kind==="ppt"?"attachment":"inline"}; filename*=UTF-8''${encodeURIComponent(filename(f)).replace(/'/g,"%27")}`,"Content-Security-Policy":"frame-ancestors 'self'"})
  if (range) {
    const m=/^bytes=(\d*)-(\d*)$/.exec(range)
    if (m && (m[1]||m[2])) {start=m[1]?Number(m[1]):Math.max(0,size-Number(m[2])); end=m[1]&&m[2]?Math.min(Number(m[2]),size-1):size-1}
    if (!m || !(m[1]||m[2]) || !Number.isSafeInteger(start) || !(start<=end && start<size)) {
      headers.set("Content-Range","bytes */"+size);return new Response(null,{status:416,headers})
    }
    headers.set("Content-Range",`bytes ${start}-${end}/${size}`)
  }
  headers.set("Content-Length",String(end-start+1))
  const {rows:[row]}=await paymentStorePool().query("SELECT substring(body from $4::int for $5::int) AS body FROM geo_employee_file WHERE owner_user_id=$1 AND client_id=$2 AND id=$3",
    [...scoped(scope),id,start+1,end-start+1])
  return new Response(new Uint8Array(row.body),{headers,status:range?206:200})
}
