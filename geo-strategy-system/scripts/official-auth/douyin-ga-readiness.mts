/** Read-only Web promotion for the exact website app; no real account grant required here. */
import { realpathSync,readFileSync,statSync,lstatSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { allProvider,canonical,dataRoot,inside,pinnedOfficialRuntime } from "./wechat-ga-readiness.mjs"
import type { DouyinConfig } from "../../src/lib/publishing-official/provider"

const require=createRequire(import.meta.url)
const {providerConfig,deliveryKey,videoScope}=require("../../src/lib/publishing-official/provider.ts") as typeof import("../../src/lib/publishing-official/provider")
function approval(env:NodeJS.ProcessEnv,cfg:DouyinConfig,project:string,origin:string,now:number){
  try{
    const v=env.GEO_DOUYIN_APPROVAL_RECORD_FILE||""
    if(!path.isAbsolute(v))return false
    const f=realpathSync(v),st=statSync(f)
    if(lstatSync(v).isSymbolicLink()||inside(project,f)||!st.isFile()||st.size>8192||(st.mode&0o077)!==0)return false
    const record=JSON.parse(readFileSync(f,"utf8")),checked=Date.parse(record.checkedAt)
    return record.schema===1&&record.provider==="douyin"&&record.appFingerprint===cfg.app&&
      record.status==="approved_for_website_app"&&record.origin===origin&&Array.isArray(record.scopes)&&
      record.scopes.includes("user_info")&&record.scopes.includes(videoScope)&&typeof record.evidence==="string"&&
      record.evidence.trim().length>=8&&Number.isFinite(checked)&&checked<=now&&now-checked<=30*86_400_000
  }catch{return false}
}
export function inspectDouyin(env:NodeJS.ProcessEnv=process.env,root=process.cwd(),now=Date.now()){
  const checks: {item:string;ok:boolean;detail:string}[]=[]
  const add=(item:string,ok:boolean,detail:string)=>checks.push({item,ok,detail})
  const cfg=providerConfig(env),project=realpathSync(root)
  let origin:null|string=null
  try{
    const publicOrigin=canonical(env.PUBLIC_APP_URL||env.NEXT_PUBLIC_APP_URL||"")
    if(cfg&&publicOrigin&&new URL(cfg.redirect).origin===publicOrigin)origin=publicOrigin
  }catch{/* reported below */}
  add("web-runtime",pinnedOfficialRuntime(env),"固定的 Node 24 和 SQLite")
  add("no-pilot",allProvider(env,"douyin"),"抖音正式开放规则必须为 all，试点名单不能通过")
  add("publish-opt-in",!!deliveryKey(env),"明确开启独立的写入开关并设置发布凭据加密密钥")
  add("auth-config",!!cfg&&!!origin,"正式 HTTPS 域、官网 OAuth 回跳及应用配置")
  add("platform-approval",!!cfg&&!!origin&&approval(env,cfg,project,origin,now),"需获授权的运营核对官网应用及视频能力；不需要真实账号做测试")
  add("durable-data",!!dataRoot(env,project),"发布树之外的私有持久化目录")
  return {state:checks.every(x=>x.ok)?"PROMOTABLE" as const:"NO_GO" as const,scope:"抖音网站应用：独立授权的 MP4 投稿",checks}
}
if(process.argv[1]&&pathToFileURL(realpathSync(process.argv[1])).href===import.meta.url){
  try{const x=inspectDouyin();console.log(JSON.stringify(x,null,2));if(x.state!=="PROMOTABLE")process.exitCode=2}
  catch{console.error("抖音正式 Web 放行核对无法执行；未启动发布。");process.exitCode=1}
}
