import { type DouyinConfig, type VideoGrant, parseVideoGrant, validIdentifier } from "../provider"
import type { IdentityStore, VideoJob, Workspace } from "../store"

const host="https://open.douyin.com"
const reauthCodes = new Set([10008,10010,2190008,28001003,28001008,28001012,28001015])
const unavailableCodes = new Set([28001014,28001016,28001018,28001019])
const notAcceptedCodes = new Set([2114005,2114006,2114007,2190005,2190007,2100005,28001007,28003017])
type Reason="reauth"|"unavailable"|"rejected"|"unknown"
class PlatformVideoError extends Error {
  constructor(readonly reason:Reason) { super("Douyin request did not complete: "+reason) }
}
const unknown=()=>new PlatformVideoError("unknown")
const statusCode=(v:unknown)=>typeof v==="number"&&Number.isSafeInteger(v)?v:typeof v==="string"&&/^\d{1,10}$/.test(v)?Number(v):null
export class DouyinVideoApi {
  constructor(readonly app: DouyinConfig, private readonly http:typeof fetch=fetch, private readonly now=Date.now) {}
  private async post(path:string,body:URLSearchParams|FormData|string,headers:Record<string,string>,grant?:VideoGrant){
    const url=new URL(path,host)
    if(grant){url.searchParams.set("open_id",grant.openId);headers["access-token"]=grant.access}
    let status:number,raw
    try{
      const res=await this.http(url,{method:"POST",body,headers,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(path.includes("upload_video")?90_000:15_000)})
      status=res.status
      if(!res.ok)throw unknown()
      const length=Number(res.headers.get("content-length")||0)
      if(length>65_536||!res.body)throw unknown()
      const reader=res.body.getReader(), chunks:Uint8Array[]=[]
      let n=0
      try{
        while(true){
          const {done,value}=await reader.read();if(done)break
          n+=value.length;if(n>65_536){await reader.cancel();throw unknown()}
          chunks.push(value)
        }
      }finally{reader.releaseLock()}
      raw=JSON.parse(Buffer.concat(chunks).toString("utf8"))
    }catch{throw unknown()}
    const data=raw?.data
    const values=[data?.error_code,...[raw?.extra?.error_code,raw?.extra?.sub_error_code,raw?.err_no].filter(x=>x!==undefined)].map(statusCode)
    if(status!==200||!data||values.some(x=>x===null))throw unknown()
    const codes=values.filter(x=>x!==0) as number[]
    if(codes.length){
      // Only documented definitive rejections may become blocked rather than needing review.
      if(codes.every(x=>reauthCodes.has(x)))throw new PlatformVideoError("reauth")
      if(codes.every(x=>unavailableCodes.has(x)))throw new PlatformVideoError("unavailable")
      if(codes.every(x=>notAcceptedCodes.has(x)))throw new PlatformVideoError("rejected")
      throw unknown()
    }
    return data
  }
  async refresh(grant:VideoGrant){
    const now=this.now()
    if(grant.refreshUntil<=now)throw new PlatformVideoError("reauth")
    const p=new URLSearchParams({client_key:this.app.key,grant_type:"refresh_token",refresh_token:grant.refresh})
    const data=await this.post("/oauth/refresh_token/",p,{"content-type":"application/x-www-form-urlencoded"})
    const next=parseVideoGrant(data,now)
    if(!next||next.openId!==grant.openId||data.client_key!==undefined&&data.client_key!==this.app.key)throw new PlatformVideoError("reauth")
    // /oauth/refresh_token/ does not renew the refresh credential's lifetime.
    return {...next,refreshUntil:Math.min(next.refreshUntil,grant.refreshUntil)}
  }
  async upload(grant:VideoGrant, video:Buffer){
    const body=new FormData()
    body.set("video",new Blob([new Uint8Array(video)],{type:"video/mp4"}),"video.mp4")
    const data=await this.post("/api/douyin/v1/video/upload_video/",body,{},grant)
    if(!validIdentifier(data.video?.video_id))throw unknown()
    return data.video.video_id
  }
  async create(grant:VideoGrant,id:string,caption:string,visibility:VideoJob["visibility"]){
    const data=await this.post("/api/douyin/v1/video/create_video/",JSON.stringify({video_id:id,text:caption,private_status:visibility}),{"content-type":"application/json"},grant)
    if(!validIdentifier(data.item_id))throw unknown()
    return data.item_id
  }
}

export async function submitNextVideo(store:IdentityStore,key:Buffer,api:DouyinVideoApi,policy:{
  allowed:(owner:string,client:string)=>boolean; permitted:(s:Workspace)=>Promise<boolean>
}) {
  const j=store.claimVideo(api.app.app,key)
  if(!j)return false
  const permitted=async()=>policy.allowed(j.owner,j.client)&&await policy.permitted(j)
  let revision:number|undefined, submitting=false
  try{
    if(!await permitted()){store.finishVideo(j,"blocked","access_changed");return true}
    let entry=store.videoGrant(j,key)
    if(!entry){store.finishVideo(j,"blocked","reauth");return true}
    revision=entry.revision
    let refreshed=false
    const refresh=async(current:NonNullable<typeof entry>)=>{
      if(!await permitted()||store.videoGrant(j,key)?.revision!==current.revision)throw new PlatformVideoError("unavailable")
      const next=await api.refresh(current.grant)
      if(!store.refreshVideoGrant(j,key,current.revision,next))throw new PlatformVideoError("unavailable")
      const fresh=store.videoGrant(j,key)
      if(!fresh)throw new PlatformVideoError("unavailable")
      revision=fresh.revision
      refreshed=true
      return fresh
    }
    if(entry.grant.accessUntil<=store.clock()+120_000&&entry.grant.refreshUntil>store.clock())entry=await refresh(entry)
    if(entry.grant.accessUntil<=store.clock())throw new PlatformVideoError("reauth")
    const upload=async(current:NonNullable<typeof entry>)=>{
      if(!await permitted()||store.videoGrant(j,key)?.revision!==current.revision)throw new PlatformVideoError("unavailable")
      return api.upload(current.grant,j.video)
    }
    let videoId
    try{videoId=await upload(entry)}catch(e){
      if(!(e instanceof PlatformVideoError)||e.reason!=="reauth"||refreshed)throw e
      entry=await refresh(entry)
      videoId=await upload(entry)
    }
    if(!await permitted()||!store.beginSubmission(j,key,entry.revision)){
      store.finishVideo(j,"blocked","access_changed");return true
    }
    submitting=true
    // After this boundary a remote submission may have happened. Never replay the create call.
    const receipt=await api.create(entry.grant,videoId,j.caption,j.visibility)
    store.finishVideo(j,"submitted",null,receipt)
  }catch(e){
    const reason=e instanceof PlatformVideoError?e.reason:"unknown"
    if(reason==="reauth"&&revision!==undefined)store.invalidateVideoGrant(j,key,revision)
    store.finishVideo(j,submitting&&reason==="unknown"?"needs_review":"blocked",
      reason==="unknown"?(submitting?"unknown_submission":"upload_not_completed"):reason)
  }
  return true
}
