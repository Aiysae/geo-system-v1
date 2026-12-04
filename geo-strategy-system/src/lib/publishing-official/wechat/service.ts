import { getUserById } from "@/lib/auth"
import { resolveOperationAccess } from "@/lib/team-access"
import { officialRolloutEnabled } from "@/lib/publishing-rollout"
import { canManageOfficial } from "../permissions"
import { runtimeSupported, type Workspace } from "../store"
import { wechatConfig, WechatAPI } from "./protocol"
import { executeOne } from "./runner"
import { getWechatStore } from "./store"

export async function canOperate(s:Workspace){
  if((await getUserById(s.actor))?.status!=="active")return false
  const a=await resolveOperationAccess({userId:s.actor,clientId:s.client,teamId:s.team||undefined,module:"feedback",action:"edit"})
  return a.ok&&a.access.dataOwnerUserId===s.owner&&a.access.clientId===s.client&&canManageOfficial(a.access)
}
export const wcAllowed=(owner:string,client:string)=>officialRolloutEnabled("wechat",client,owner)
const state=globalThis as typeof globalThis&{__geoWechatWorker?:ReturnType<typeof setInterval>}
export function startWechatWorker(){
  const cfg=wechatConfig()
  if(!cfg?.publish||!runtimeSupported()||state.__geoWechatWorker)return false
  let busy=false
  const tick=async()=>{
    if(busy)return
    busy=true
    try{
      const store=getWechatStore(cfg,false)
      if(store)await executeOne(store,new WechatAPI(cfg),{enabled:(c,o)=>wcAllowed(o,c),permitted:canOperate})
    }catch{console.error("[wechat-delivery] local queue cycle could not complete")}
    finally{busy=false}
  }
  state.__geoWechatWorker=setInterval(()=>{void tick()},1500)
  state.__geoWechatWorker.unref()
  void tick()
  return true
}
