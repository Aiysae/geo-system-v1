/** Read-only web promotion guard. No fetch, no secrets in output, no rollout or account mutation. */
import { createDecipheriv } from "node:crypto"
import { constants,existsSync,readFileSync,realpathSync,statSync,accessSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { pathToFileURL } from "node:url"
import type { WechatConfig } from "../../src/lib/publishing-official/wechat/protocol"

const require=createRequire(import.meta.url)
const {runtimeSupported}=require("../../src/lib/publishing-official/store.ts") as typeof import("../../src/lib/publishing-official/store")
const {isPlatformToken,wechatConfig}=require("../../src/lib/publishing-official/wechat/protocol.ts") as typeof import("../../src/lib/publishing-official/wechat/protocol")
const {selectWebRuntime}=require("./web-runtime.cjs") as {selectWebRuntime:(e:NodeJS.ProcessEnv)=>{ok:boolean;pinned?:boolean;path?:string;node?:string}}
type Check={item:string;ok:boolean;detail:string}
export type Gate={state:"PROMOTABLE"|"NO_GO";scope:"微信公众号图文（本门槛仅适用于公众号）";checks:Check[]}
const pendingScope:Gate["scope"]="微信公众号图文（本门槛仅适用于公众号）"
export const canonical=(v:string)=>{
  const u=new URL(v)
  return u.protocol==="https:"&&!u.username&&!u.password&&!u.port&&u.href===u.origin+"/"&&
    !["localhost","127.0.0.1","0.0.0.0","::1","[::1]"].includes(u.hostname)&&!u.hostname.endsWith(".invalid")&&!u.hostname.endsWith(".test")?u.origin:null
}
export const inside=(base:string,child:string)=>{const rel=path.relative(base,child);return !rel||(!path.isAbsolute(rel)&&rel!==".."&&!rel.startsWith(".."+path.sep))}
export function allProvider(env:NodeJS.ProcessEnv,provider:"wechat"|"douyin"){
  try{
    const v=JSON.parse(env.GEO_OFFICIAL_ROLLOUT||"{}")
    return !!v&&Object.hasOwn(v,provider)&&v[provider]?.mode==="all"&&Object.keys(v[provider]).length===1
  }catch{return false}
}
function approved(env:NodeJS.ProcessEnv,cfg:WechatConfig,root:string,now:number){
  try{
    const ref=env.GEO_WECHAT_APPROVAL_RECORD_FILE||""
    if(!path.isAbsolute(ref))return false
    const f=realpathSync(ref),st=statSync(f)
    if(inside(root,f)||!st.isFile()||st.size>8192||(st.mode&0o022)!==0)return false
    const v=JSON.parse(readFileSync(f,"utf-8")),checked=Date.parse(v.checkedAt)
    // An operator records the observed official status. The file isn't itself an upstream certificate.
    return v.schema===1&&v.provider==="wechat"&&v.appId===cfg.appId&&v.status==="full_network_approved"&&
      v.origin===cfg.origin&&Array.isArray(v.categories)&&cfg.categories.every(i=>v.categories.includes(i))&&
      typeof v.evidence==="string"&&v.evidence.trim().length>=8&&Number.isFinite(checked)&&checked<=now&&now-checked<=30*86_400_000
  }catch{return false}
}
export function dataRoot(env:NodeJS.ProcessEnv,appDir:string){
  const value=env.GEO_OFFICIAL_AUTH_DATA_DIR||env.LOCAL_PUBLISHER_DATA_DIR
  if(!value||!path.isAbsolute(value))return null
  try{
    const d=realpathSync(value);if(inside(appDir,d)||!statSync(d).isDirectory())return null
    const sub=realpathSync(path.join(d,"official-auth")),s=statSync(sub)
    if(sub!==path.join(d,"official-auth")||!s.isDirectory()||(s.mode&0o077)!==0)return null
    accessSync(sub,constants.R_OK|constants.W_OK|constants.X_OK)
    return sub
  }catch{return null}
}
function freshTicket(dir:string,cfg:WechatConfig,now:number){
  try{
    const file=path.join(dir,"wechat-delivery.sqlite")
    if(!existsSync(file)||realpathSync(file)!==file||!statSync(file).isFile()||(statSync(file).mode&0o077)!==0)return false
    const ctor=(process as unknown as {getBuiltinModule?:(n:string)=>{DatabaseSync?:new(f:string,o:{readOnly:boolean})=>{
      exec(s:string):void;prepare(s:string):{get(...p:string[]):{at:number,blob:string}|undefined};close():void
    }}}).getBuiltinModule?.("node:sqlite")?.DatabaseSync
    if(!ctor)return false
    const db=new ctor(file,{readOnly:true})
    try{
      db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=1500")
      const row=db.prepare("SELECT at,blob FROM wc_secrets WHERE app=? AND name='ticket'").get(cfg.app)
      if(!row||row.at>now||row.at<=now-11*3600_000)return false
      const blob=Buffer.from(row.blob,"base64")
      const decoder=createDecipheriv("aes-256-gcm",cfg.key,blob.subarray(0,12))
      decoder.setAAD(Buffer.from(cfg.app+"|ticket"));decoder.setAuthTag(blob.subarray(-16))
      return isPlatformToken(JSON.parse(Buffer.concat([decoder.update(blob.subarray(12,-16)),decoder.final()]).toString()))
    }finally{db.close()}
  }catch{return false}
}
export function pinnedOfficialRuntime(env:NodeJS.ProcessEnv){
  const n=selectWebRuntime(env)
  try{return !!n.ok&&!!n.pinned&&!!n.path&&realpathSync(process.execPath)===realpathSync(n.path)&&/^24\./.test(process.versions.node)&&runtimeSupported()}
  catch{return false}
}
export function inspectProduction(env:NodeJS.ProcessEnv=process.env,root=process.cwd(),now=Date.now()):Gate{
  const checks:Check[]=[]
  const add=(item:string,ok:boolean,detail:string)=>checks.push({item,ok,detail})
  const project=realpathSync(root)
  const sameRuntime=pinnedOfficialRuntime(env)
  add("web-runtime",sameRuntime,"与 PM2 固定使用的 Node 24 必须一致，且具备 node:sqlite")
  add("no-pilot",allProvider(env,"wechat"),"公众号开放规则必须明确为所有符合条件的客户，试点名单不能通过")
  add("publish-opt-in",env.GEO_OFFICIAL_WECHAT_WRITES==="1","写入必须由生产发布人员明确开启")
  const cfg=wechatConfig(env)
  let domain=false
  if(cfg)try{domain=canonical(cfg.origin)===cfg.origin&&canonical(env.PUBLIC_APP_URL||env.NEXT_PUBLIC_APP_URL||"")===cfg.origin}catch{/* report false */}
  add("auth-config",!!cfg&&domain,"核对凭据格式、正式 HTTPS 域和回跳域；不输出配置值")
  add("publish-categories",!!cfg&&cfg.categories.includes(7)&&(cfg.categories.includes(11)||cfg.categories.includes(100)),"生产范围同时包含草稿和正式发布所需权限")
  add("platform-approval",!!cfg&&domain&&approved(env,cfg,project,now),"由获授权的运营或运维依据微信后台记录本应用全网发布及权限；不是测试号验收")
  const durable=dataRoot(env,project)
  add("durable-data",!!durable,"SQLite 专用存放目录在发布树之外，进程受控可访问，且不共享给其他系统用户")
  add("verified-ticket",!!cfg&&!!durable&&sameRuntime&&freshTicket(durable,cfg,now),"从受保护的生产数据目录只读核对：已接收可解密的微信平台票据")
  return {state:checks.every(x=>x.ok)?"PROMOTABLE":"NO_GO",scope:pendingScope,checks}
}
if(process.argv[1]&&pathToFileURL(realpathSync(process.argv[1])).href===import.meta.url){
  try{const x=inspectProduction();console.log(JSON.stringify(x,null,2));if(x.state!=="PROMOTABLE")process.exitCode=2}
  catch{console.error("正式 Web 放行核对无法执行；未启动发布。");process.exitCode=1}
}
