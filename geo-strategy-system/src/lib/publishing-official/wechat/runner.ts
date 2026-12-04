import { OfficialError } from "../provider"
import { PlatformFailure, WechatAPI } from "./protocol"
import { type Job, WechatStore } from "./store"

export async function componentToken(store:WechatStore,api:WechatAPI){
  const cached=store.component()
  if(cached&&cached.until>store.clock()+60_000)return cached.access
  const unlock=store.lock("component")
  if(!unlock)throw new OfficialError("平台授权服务正在更新，请稍后重试",503)
  try{
    const refreshed=store.component()
    if(refreshed&&refreshed.until>store.clock()+60_000)return refreshed.access
    const ticket=store.ticket()
    if(!ticket)throw new OfficialError("尚未收到来自微信开放平台的有效授权凭据",409)
    const result=await api.component(ticket)
    store.saveComponent(result)
    return result.access
  }finally{unlock()}
}
export async function executeOne(store:WechatStore,api:WechatAPI,opt:{
  enabled:(client:string,owner:string)=>boolean; permitted:(job:Job)=>Promise<boolean>;
}){
  const j=store.claimJob(opt.enabled)
  if(!j)return false
  let rev:number|undefined
  let sent=false
  let credentialOK=false
  const done=(status:string,message:string)=>store.finish(j,{status,message})
  const allowed=async()=>opt.enabled(j.client,j.owner)&&await opt.permitted(j)
  try{
    if(!await allowed()){done("failed","操作者权限已变更；未继续执行");return true}
    const verified=store.grant(j)
    if(!verified){done("waiting_auth","该账号需要重新授权，其他账号照常运行");return true}
    rev=verified.rev
    let g=verified.value
    if(g.until<store.clock()+60_000){
      // One active job per binding; the renewal write is further guarded by the binding revision.
      const component=await componentToken(store,api)
      g=await api.refresh(component,g)
      if(!store.freshGrant(j,rev,g)){done("waiting_auth","授权已被更新或撤回，请核对原账号");return true}
    }
    credentialOK=true
    if(!await allowed()){done("failed","操作者权限已变更；未继续执行");return true}
    const t=store.clock()
    // Before arming the write fence, validate everything we can locally.
    const c=j.phase==="upload"||j.phase==="draft"?store.content(j):null
    if((j.phase==="draft"&&!j.cover_id)||(j.phase==="submit"&&!j.draft_id)||(j.phase==="status"&&!j.publish_id)){
      done("needs_review","缺少必要的原平台编号；已停止，未补发");return true
    }
    if(!store.authorizeSend(j,rev)){
      const newGrant=store.grant(j)
      if(newGrant&&newGrant.rev!==rev)store.finish(j,{status:j.phase==="status"?"submitted":"queued",next:store.clock()+1500,message:"授权已更新，正在重新核对原账号"})
      else done("waiting_auth","实际授权已变更或任务租约已过期，未继续提交")
      return true
    }
    sent=true
    if(j.phase==="upload"){
      const coverId=await api.upload(g.access,c!.cover)
      store.finish(j,{status:"queued",phase:"draft",cover_id:coverId,checks:0,next:t,message:"封面已保存，即将创建草稿"})
    }else if(j.phase==="draft"){
      const draftId=await api.draft(g.access,c!,j.cover_id!)
      const terminal=j.mode==="draft"
      store.finish(j,{status:terminal?"draft":"queued",phase:"submit",draft_id:draftId,receipt:terminal?draftId:null,checks:0,next:t,
        message:terminal?"平台已返回草稿编号":"草稿已存，准备提交正式发布"})
    }else if(j.phase==="submit"){
      const id=await api.submit(g.access,j.draft_id!)
      store.finish(j,{status:"submitted",phase:"status",publish_id:id,checks:0,next:t+15_000,message:"平台已受理；尚未确认发布"})
    }else{
      const result=await api.status(g.access,j.publish_id!)
      if(result.state==="published")store.finish(j,{status:"published",receipt:result.receipt,message:"微信公众平台确认已发布"})
      else if(result.state==="failed")done("failed",result.reason)
      else if(j.checks>=35)done("needs_review","平台尚未给出终态，请核对原提交；不会重发")
      else store.finish(j,{status:"submitted",checks:j.checks+1,next:t+(j.checks<4?30_000:180_000),message:"已提交，等待平台结果"})
    }
  }catch(e){
    if(e instanceof PlatformFailure&&e.category==="reauth"&&rev!==undefined){
      // A component-token failure precedes renewal and must not invalidate all account grants.
      const renewable=credentialOK&&sent&&j.checks===0&&[40001,40014,42001].includes(e.code||0)
      if(renewable) {
        const g=store.grant(j)
        if(g&&g.rev===rev&&store.freshGrant(j,rev,{...g.value,until:0})){
          store.finish(j,{status:j.phase==="status"?"submitted":"queued",checks:1,next:store.clock()+1500,message:"平台明确拒绝旧令牌，刷新原账号后再试"})
          return true
        }
      }
      if(credentialOK||e.code===61023||e.code===61004||e.code===61007){
        store.invalidate(j,rev);done("waiting_auth",e.message)
      }else{
        store.forgetComponent()
        if(j.checks>=8)done("needs_review","未能确认平台授权服务可用；未继续提交")
        else store.finish(j,{status:j.phase==="status"?"submitted":"queued",checks:j.checks+1,next:store.clock()+60_000,message:"等待平台授权服务恢复"})
      }
    }else if(e instanceof PlatformFailure&&e.category==="denied"&&sent&&j.phase!=="status"){
      done("failed",e.message+"；未自动重试")
    }else if(j.phase==="status"&&j.checks<35){
      store.finish(j,{status:"submitted",checks:j.checks+1,next:store.clock()+60_000,message:"已提交，正在核对原结果；不会重发"})
    }else if(!sent&&j.checks<8){
      store.finish(j,{status:"queued",checks:j.checks+1,next:store.clock()+60_000,message:"尚未向平台提交；等待服务恢复"})
    }else done("needs_review","未能确认这一阶段的平台结果；已暂停，不能自动重发")
  }
  return true
}
