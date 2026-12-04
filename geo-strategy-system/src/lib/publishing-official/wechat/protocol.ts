import { createDecipheriv, createHash, timingSafeEqual } from "node:crypto"
import { digest, OfficialError } from "../provider"

export const wcCallback="/api/publishing-official/wechat/callback"
export const wcEvents="/api/publishing-official/wechat/events"
export const appIdOk=(v:unknown):v is string=>typeof v==="string"&&/^wx[a-f0-9]{16}$/i.test(v)
const stringId=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9._@=+/-]{1,256}$/.test(v)
export type WechatConfig={appId:string,secret:string,verifyToken:string,aes:Buffer,key:Buffer,origin:string,app:string,publish:boolean,categories:number[]}
export type Grant={subject:string;name:string;remote:string;refresh:string;access:string;until:number;scopes:number[];observed:number}
export type Cover={mime:"image/png"|"image/jpeg";data:string}
export type Content={title:string;body:string;cover:Cover}
export type Mode="draft"|"publish"
type Input=Record<string,unknown>
export function wechatConfig(env: NodeJS.ProcessEnv=process.env):WechatConfig|null {
  const appId=env.GEO_WECHAT_COMPONENT_APPID
  const secret=env.GEO_WECHAT_COMPONENT_SECRET
  const verifyToken=env.GEO_WECHAT_WEBHOOK_TOKEN
  const encoding=env.GEO_WECHAT_ENCODING_AES_KEY
  const keyHex=env.GEO_OFFICIAL_DELIVERY_KEY_HEX
  const raw=env.GEO_WECHAT_CALLBACK_ORIGIN
  if(!appIdOk(appId)||!secret||!verifyToken||!encoding||!keyHex||!raw||!/^[a-f0-9]{64}$/i.test(keyHex)||!/^[A-Za-z0-9+/]{43}$/.test(encoding))return null
  try{
    const u=new URL(raw), expected=env.PUBLIC_APP_URL||env.NEXT_PUBLIC_APP_URL
    if(u.protocol!=="https:"||u.username||u.password||u.href!==u.origin+"/"||(expected&&new URL(expected).origin!==u.origin))return null
    const categories=(env.GEO_WECHAT_APPROVED_CATEGORIES||"").split(",").filter(Boolean).map(Number)
    if(!categories.length||new Set(categories).size!==categories.length||categories.some(i=>![7,11,100].includes(i)))return null
    return {appId,secret,verifyToken,aes:Buffer.from(encoding+"=","base64"),key:Buffer.from(keyHex,"hex"),origin:u.origin,app:digest("wechat:"+appId),publish:env.GEO_OFFICIAL_WECHAT_WRITES==="1",categories}
  }catch{return null}
}
export function scopeAllows(cfg:WechatConfig,s:readonly number[],mode:Mode){
  const granted=(i:number)=>cfg.categories.includes(i)&&s.includes(i)
  return (granted(11)||granted(100))&&(mode==="draft"||granted(7))
}
export function authorizeWechat(cfg:WechatConfig,pre:string,ticket:string,account?:string) {
  if(!stringId(pre)||!/^[A-Za-z0-9_-]{43}$/.test(ticket)||(account!==undefined&&!appIdOk(account)))throw new OfficialError("预授权未完成",409)
  const u=new URL("https://mp.weixin.qq.com/cgi-bin/componentloginpage")
  const ret=new URL(wcCallback,cfg.origin);ret.searchParams.set("state",ticket)
  u.search=new URLSearchParams({component_appid:cfg.appId,pre_auth_code:pre,redirect_uri:ret.href,auth_type:"1",category_id_list:cfg.categories.join("|"),...(account?{biz_appid:account}:{})}).toString()
  return u.href
}
export function exactObject(raw:unknown):Input{
  if(!raw||typeof raw!=="object"||Array.isArray(raw))throw new Error("not object")
  return raw as Input
}
export class PlatformFailure extends Error {
  constructor(readonly category:"denied"|"reauth"|"unknown",readonly code?:number) {
    super(category==="reauth"?"平台授权已失效或必需权限已撤回":category==="denied"?("平台拒绝请求"+(code===undefined?"":"（"+code+"）")):"平台未返回可确认的结果")
  }
}
export const isPlatformToken=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_+./=-]{1,1024}$/.test(v)
function token(v:unknown){if(!isPlatformToken(v))throw new PlatformFailure("unknown");return v}
function validDuration(v:unknown){if(typeof v!=="number"||!Number.isSafeInteger(v)||v<30||v>86400)throw new PlatformFailure("unknown");return v}
function remoteId(v:unknown){
  if(typeof v==="number"&&Number.isSafeInteger(v)&&v>0)return String(v)
  if(stringId(v))return v
  throw new PlatformFailure("unknown")
}
// A publish_id may be encoded as a 64-bit JSON number while the next endpoint takes a string.
function responseObject(source:string){
  const matches=[...source.matchAll(/"publish_id"\s*:\s*(\d+)(?=\s*[,}])/g)]
  if(matches.length>1)throw new PlatformFailure("unknown")
  return exactObject(JSON.parse(source.replace(/("publish_id"\s*:\s*)(\d+)(?=\s*[,}])/g,'$1"$2"')))
}
function grantedScopes(v:unknown){
  if(!Array.isArray(v))throw new PlatformFailure("unknown")
  return [...new Set(v.map(i=>i?.funcscope_category?.id).filter((n):n is number=>typeof n==="number"&&Number.isSafeInteger(n)))]
}
export class WechatAPI{
  constructor(readonly cfg:WechatConfig,readonly http:typeof fetch=fetch,readonly clock:()=>number=Date.now){}
  private async post(path:string,body:Input|FormData,access?:string,media=false) {
    const u=new URL(path,"https://api.weixin.qq.com")
    if(access)u.searchParams.set("access_token",token(access))
    if(media)u.searchParams.set("type","image")
    const json=!(body instanceof FormData)
    let out:Input
    try{
      const response=await this.http(u,{method:"POST",body:json?JSON.stringify(body):body as FormData,
        headers:json?{"content-type":"application/json"}:undefined,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(15_000)})
      if(!response.ok)throw new PlatformFailure("unknown")
      const text=await response.text()
      if(text.length>1_000_000)throw new PlatformFailure("unknown")
      out=responseObject(text)
    }catch{throw new PlatformFailure("unknown")}
    if(out.errcode!==undefined&&out.errcode!==0){
      if(typeof out.errcode!=="number"||!Number.isSafeInteger(out.errcode)||out.errcode<=0)throw new PlatformFailure("unknown")
      if([40001,40014,42001,48001,61004,61005,61007,61023].includes(out.errcode))throw new PlatformFailure("reauth",out.errcode)
      // An internal fault or unrecognized code is not proof the write did not happen.
      if(![40007,40008,40009,40013,40035,41005,45001,45002,45003,45004,45005,45006,45009,45011,45015,45047,48004,53500,53501,53502,53503].includes(out.errcode))throw new PlatformFailure("unknown",out.errcode)
      throw new PlatformFailure("denied",out.errcode)
    }
    return out
  }
  async component(ticket:string){
    const a=await this.post("/cgi-bin/component/api_component_token",{component_appid:this.cfg.appId,component_appsecret:this.cfg.secret,component_verify_ticket:token(ticket)})
    return {access:token(a.component_access_token),until:this.clock()+1000*validDuration(a.expires_in)}
  }
  async preauth(access:string){
    const a=await this.post("/cgi-bin/component/api_create_preauthcode",{component_appid:this.cfg.appId},access)
    return {code:remoteId(a.pre_auth_code),ttl:1000*validDuration(a.expires_in)}
  }
  async exchange(access:string,code:string):Promise<Grant>{
    const started=this.clock()
    const a=await this.post("/cgi-bin/component/api_query_auth",{component_appid:this.cfg.appId,authorization_code:token(code)},access)
    const info=exactObject(a.authorization_info)
    if(!appIdOk(info.authorizer_appid))throw new PlatformFailure("unknown")
    const remote=info.authorizer_appid
    const profile=await this.post("/cgi-bin/component/api_get_authorizer_info",{component_appid:this.cfg.appId,authorizer_appid:remote},access)
    const account=exactObject(profile.authorizer_info)
    const reported=exactObject(profile.authorization_info)
    if(reported.authorizer_appid!==remote||account.MiniProgramInfo||account.miniprograminfo||account.weapp_info||account.channels_info||account.store_info||
      ![0,1,2].includes(Number((account.service_type_info as Input|undefined)?.id))||typeof account.nick_name!=="string"||!account.nick_name.trim())throw new PlatformFailure("unknown")
    const confirmed=new Set(grantedScopes(reported.func_info))
    const scopes=grantedScopes(info.func_info).filter(i=>confirmed.has(i)&&this.cfg.categories.includes(i))
    const ref=token(info.authorizer_refresh_token)
    return {subject:digest(this.cfg.app+"|"+remote),name:account.nick_name.trim().slice(0,100),remote,refresh:ref,access:token(info.authorizer_access_token),until:started+1000*validDuration(info.expires_in),scopes,observed:started}
  }
  async refresh(component:string,g:Grant){
    const a=await this.post("/cgi-bin/component/api_authorizer_token",{component_appid:this.cfg.appId,authorizer_appid:g.remote,authorizer_refresh_token:g.refresh},component)
    if(a.authorizer_appid!==undefined&&a.authorizer_appid!==g.remote)throw new PlatformFailure("unknown")
    return {...g,access:token(a.authorizer_access_token),refresh:token(a.authorizer_refresh_token),until:this.clock()+1000*validDuration(a.expires_in)}
  }
  async upload(access:string,cover:Cover){
    const body=new FormData()
    body.set("media",new Blob([Uint8Array.from(Buffer.from(cover.data,"base64"))],{type:cover.mime}),cover.mime==="image/png"?"cover.png":"cover.jpg")
    return remoteId((await this.post("/cgi-bin/material/add_material",body,access,true)).media_id)
  }
  async draft(access:string,v:Content,coverId:string){
    const safe=v.body.split(/(?:\r?\n)+/).filter(a=>a.trim()).map(a=>"<p>"+a.replace(/[&<>]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;"}[c]!))+"</p>").join("")
    return remoteId((await this.post("/cgi-bin/draft/add",{articles:[{article_type:"news",title:v.title,content:safe,thumb_media_id:coverId,need_open_comment:0}]},access)).media_id)
  }
  async submit(access:string,media:string){
    const v=await this.post("/cgi-bin/freepublish/submit",{media_id:media},access)
    if(v.errcode!==0)throw new PlatformFailure("unknown")
    return remoteId(v.publish_id)
  }
  async status(access:string,id:string){
    const v=await this.post("/cgi-bin/freepublish/get",{publish_id:id},access)
    if(v.publish_id!==undefined&&remoteId(v.publish_id)!==id)throw new PlatformFailure("unknown")
    if(v.publish_status===0)return {state:"published" as const,receipt:remoteId(v.article_id)}
    if(v.publish_status===1)return {state:"review" as const}
    if(typeof v.publish_status==="number"&&[2,3,4,5,6].includes(v.publish_status))return {state:"failed" as const,reason:"平台未确认发布（状态 "+v.publish_status+"）"}
    throw new PlatformFailure("unknown")
  }
}
function field(doc:string,name:string,optional=false){
  const matches=[...doc.matchAll(new RegExp("<"+name+">\\s*(?:<!\\[CDATA\\[([^]*?)\\]\\]>|([^<]*?))\\s*</"+name+">","g"))]
  if(matches.length===0&&optional)return ""
  if(matches.length!==1)throw new Error("malformed event")
  return (matches[0][1]??matches[0][2]).trim()
}
export type WechatEvent={type:"ticket";at:number;ticket:string}|{type:"revoke"|"scope-change";at:number;remote:string}|{type:"ignore";at:number}
export function parseEvent(cfg:WechatConfig,q:URLSearchParams,xml:string,now=Date.now()):WechatEvent{
  const sig=q.get("msg_signature")||"", ts=q.get("timestamp")||"", nonce=q.get("nonce")||""
  if(xml.length>24_000||/<!DOCTYPE|<!ENTITY/i.test(xml)||!/^<[?]xml[^>]*[?]>\s*<xml[\s>]|^<xml[\s>]/i.test(xml.trim())||
    !/^[a-f0-9]{40}$/i.test(sig)||!/^\d{10}$/.test(ts)||!/^[\w-]{1,64}$/.test(nonce)||
    ["msg_signature","timestamp","nonce"].some(k=>q.getAll(k).length!==1)||Math.abs(now-Number(ts)*1000)>900_000)throw new Error("invalid event")
  const encrypted=field(xml,"Encrypt")
  if(!/^[A-Za-z0-9+/]+={0,2}$/.test(encrypted)||encrypted.length%4!==0)throw new Error("invalid event")
  const actual=createHash("sha1").update([cfg.verifyToken,ts,nonce,encrypted].sort().join("")).digest()
  if(!timingSafeEqual(actual,Buffer.from(sig,"hex")))throw new Error("invalid event")
  const decipher=createDecipheriv("aes-256-cbc",cfg.aes,cfg.aes.subarray(0,16))
  decipher.setAutoPadding(false)
  const b=Buffer.concat([decipher.update(Buffer.from(encrypted,"base64")),decipher.final()])
  const pad=b[b.length-1]
  if(!pad||pad>32||b.length<20+pad||!b.subarray(b.length-pad).every(n=>n===pad))throw new Error("invalid event")
  const length=b.readUInt32BE(16),end=20+length
  if(end>b.length-pad||b.subarray(end,b.length-pad).toString()!==cfg.appId)throw new Error("invalid event")
  const doc=b.subarray(20,end).toString()
  if(/<!DOCTYPE|<!ENTITY/i.test(doc)||field(doc,"AppId")!==cfg.appId)throw new Error("invalid event")
  const at=Number(field(doc,"CreateTime"))*1000
  if(!Number.isSafeInteger(at)||at<=0||Math.abs(Number(ts)*1000-at)>900_000)throw new Error("invalid event")
  const type=field(doc,"InfoType")
  if(type==="component_verify_ticket")return {type:"ticket",at,ticket:token(field(doc,"ComponentVerifyTicket"))}
  if(type==="unauthorized"||type==="updateauthorized"){
    const remote=field(doc,"AuthorizerAppid")
    if(!appIdOk(remote))throw new Error("invalid event")
    return {type:type==="unauthorized"?"revoke":"scope-change",at,remote}
  }
  return {type:"ignore",at}
}
