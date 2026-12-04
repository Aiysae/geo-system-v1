import { getUserById } from "@/lib/auth"
import { resolveOperationAccess } from "@/lib/team-access"
import { officialRolloutEnabled } from "@/lib/publishing-rollout"
import { canManageOfficial } from "../permissions"
import { deliveryKey,providerConfig } from "../provider"
import { existingStore,runtimeSupported,type Workspace } from "../store"
import { DouyinVideoApi,submitNextVideo } from "./dispatch"

const state=globalThis as typeof globalThis&{__geoDouyinWorker?:ReturnType<typeof setInterval>}
export function douyinAllowed(owner:string,client:string){
  return officialRolloutEnabled("douyin",client,owner)
}
async function permitted(s:Workspace){
  if((await getUserById(s.actor))?.status!=="active")return false
  const a=await resolveOperationAccess({userId:s.actor,clientId:s.client,teamId:s.team||undefined,module:"feedback",action:"edit"})
  return a.ok&&a.access.dataOwnerUserId===s.owner&&a.access.clientId===s.client&&canManageOfficial(a.access)
}
export function startDouyinWorker(){
  if(state.__geoDouyinWorker||!deliveryKey()||!providerConfig()||!runtimeSupported())return false
  let busy=false
  const tick=async()=>{
    if(busy)return
    busy=true
    try{
      const cfg=providerConfig(),key=deliveryKey()
      if(cfg&&key){
        const db=existingStore(false)
        if(db)await submitNextVideo(db,key,new DouyinVideoApi(cfg),{allowed:douyinAllowed,permitted})
      }
    }catch{console.error("[douyin-delivery] local queue cycle could not complete")}
    finally{busy=false}
  }
  state.__geoDouyinWorker=setInterval(()=>{void tick()},1500)
  state.__geoDouyinWorker.unref()
  void tick()
  return true
}
