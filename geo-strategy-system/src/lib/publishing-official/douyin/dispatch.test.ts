import assert from "node:assert/strict"
import test from "node:test"
import { randomUUID } from "node:crypto"
import { mkdtempSync,readFileSync,rmSync,statSync } from "node:fs"
import path from "node:path"
import {tmpdir} from "node:os"
import {authorizeUrl,deliveryKey,exchangeIdentity,subjectFor,type VideoGrant} from "../provider"
import {IdentityStore,type Workspace} from "../store"
import {DouyinVideoApi,submitNextVideo} from "./dispatch"

const cfg={key:"fixture-only-key",secret:"fixture-only-secret",redirect:"https://app.fixture.invalid/api/publishing-official/callback",app:"fixture-app"}
const s={owner:"owner",client:"client",actor:"owner",team:""}
const key=Buffer.alloc(32,39), start=1_800_000_000_000
const video=Buffer.concat([Buffer.from([0,0,0,16]),Buffer.from("ftypisom"),Buffer.alloc(4)])
const idFor=(subject:string)=>({subject:subjectFor(cfg.app,subject),name:"同名",hint:subject})
const grant=(subject:string,now:number):VideoGrant=>({openId:subject,access:"private-token-"+subject,refresh:"private-refresh-"+subject,
  accessUntil:now+1000_000,refreshUntil:now+2_000_000})
const response=(data:Record<string,unknown>,extra:Record<string,unknown>={})=>Response.json({data:{error_code:0,...data},extra:{error_code:0,...extra}})
const granted={allowed:()=>true,permitted:async()=>true}
type Fake=(req:Request)=>Promise<Response>|Response
function isolated(fn:(f:{
  dir:string; get:()=>IdentityStore; restart:()=>IdentityStore; now:()=>number; advance:(n:number)=>void;
  bind:(identity:string,mode?:boolean)=>string; api:(http:Fake)=>DouyinVideoApi
})=>Promise<void>|void){
  return async()=>{
    const dir=mkdtempSync(path.join(tmpdir(),"douyin-publishing-")), clock={at:start}, now=()=>clock.at
    let db=new IdentityStore(dir,now)
    const restart=()=>{db.close();return db=new IdentityStore(dir,now)}
    const bind=(remote:string,mode=true)=>{
      const ticket=db.start(s,cfg.app,null,mode);db.claim(ticket.state,cfg.app)
      db.stage(ticket.requestId,idFor(remote),mode?{key,grant:grant(remote,now())}:undefined)
      db.confirm(s,ticket.requestId,cfg.app,mode?key:null)
      return String(db.list(s,true,cfg.app).accounts.find(a=>a.hint===remote)?.id)
    }
    const api=(http:Fake)=>new DouyinVideoApi(cfg,async(input,init)=>http(new Request(input,init)),now)
    try{await fn({dir,get:()=>db,restart,now,advance:n=>{clock.at+=n},bind,api})}finally{db.close();rmSync(dir,{recursive:true,force:true})}
  }
}
const input=(account:string,requestKey=randomUUID())=>({account,requestKey,caption:"加密投稿文案",visibility:1 as const,video})

test("抖音单独申请 video.create.bind，身份权限和发视频凭据严格分开",async()=>{
  assert.equal(deliveryKey({NODE_ENV:"test",GEO_OFFICIAL_DELIVERY_KEY_HEX:"f0".repeat(32)}),null)
  assert.equal(new URL(authorizeUrl(cfg,"state")).searchParams.get("scope"),"user_info")
  assert.equal(new URL(authorizeUrl(cfg,"state",true)).searchParams.get("scope"),"user_info,video.create.bind")
  async function token(http:Request,scope:string){
    assert.equal(new URL(http.url).origin,"https://open.douyin.com")
    if(http.url.endsWith("/access_token/"))return response({scope,open_id:"A",access_token:"private-token-A",refresh_token:"private-refresh-A",expires_in:"3600",refresh_expires_in:7200})
    assert.deepEqual(await http.json(),{open_id:"A",access_token:"private-token-A"})
    return response({open_id:"A",nickname:"同名"})
  }
  const stub=(scope:string):typeof fetch => async(i,o)=>token(new Request(i,o),scope)
  const identity=await exchangeIdentity(cfg,"private-code",stub("user_info,video.create.bind"))
  assert.equal(identity.grant,undefined)
  await assert.rejects(exchangeIdentity(cfg,"private-code",stub("user_info"),true),/未授予发视频权限/)
  assert.equal((await exchangeIdentity(cfg,"private-code",stub("user_info,video.create.bind"),true)).grant?.openId,"A")
})
test("错号、未确认、过期及跨工作区不能成为可写凭据",isolated(({get,bind,now,advance})=>{
  const db=get(),a=bind("A",false),v=db.start(s,cfg.app,a,true)
  assert.equal(db.claim(v.state,cfg.app).video,true)
  assert.throws(()=>db.claim(v.state,cfg.app))
  assert.throws(()=>db.stage(v.requestId,idFor("B"),{key,grant:grant("B",now())}),/不是原账号/)
  db.stage(v.requestId,idFor("A"),{key,grant:grant("A",now())})
  assert.throws(()=>db.confirm({...s,actor:"other"},v.requestId,cfg.app,key))
  assert.throws(()=>db.enqueueVideo(s,cfg.app,key,input(a)),/授权已失效/)
  advance(601_000)
  assert.throws(()=>db.confirm(s,v.requestId,cfg.app,key))
  assert.equal(db.list(s,true,cfg.app).pending.length,0)
  assert.equal(db.list(s,true,cfg.app).accounts[0].capability,"identity")
}))
test("密钥与素材静态加密、A/B/C 独立，仅 B 上传一次并获得提交回执",isolated(async({dir,get,restart,bind,api})=>{
  const [a,b,c]=["A","B","C"].map(x=>bind(x)), d=get()
  const body=input(b),first=d.enqueueVideo(s,cfg.app,key,body)
  assert.deepEqual(d.enqueueVideo(s,cfg.app,key,body),first)
  assert.throws(()=>d.enqueueVideo(s,cfg.app,key,{...body,account:a}),/内容已变化/)
  assert.throws(()=>d.enqueueVideo({...s,client:"other"},cfg.app,key,input(c)),/不属于/)
  assert.equal(d.videoStatus({...s,owner:"other"}).length,0)
  const disk=path.join(dir,"identities.sqlite")
  assert.equal(statSync(disk).mode&0o077,0)
  const contents=Buffer.concat([readFileSync(disk),readFileSync(disk+"-wal")])
  for(const text of ["private-token-A","private-refresh-B","加密投稿文案","ftypisom"])assert.ok(!contents.includes(Buffer.from(text)))
  const reopened=restart(),events:string[]=[]
  const provider=api(async r=>{
    const u=new URL(r.url)
    assert.equal(u.origin,"https://open.douyin.com");assert.equal(u.searchParams.get("open_id"),"B")
    assert.equal(r.headers.get("access-token"),"private-token-B");assert.equal(r.redirect,"error")
    events.push(u.pathname)
    if(u.pathname.endsWith("/upload_video/")){
      const f=(await r.formData()).get("video") as Blob
      assert.deepEqual(Buffer.from(await f.arrayBuffer()),video)
      return response({video:{video_id:"file-B"}})
    }
    assert.deepEqual(await r.json(),{video_id:"file-B",text:body.caption,private_status:1})
    return response({item_id:"accepted-B"})
  })
  assert.equal(await submitNextVideo(reopened,key,provider,granted),true)
  assert.equal(await submitNextVideo(reopened,key,provider,granted),false)
  assert.deepEqual(events,["/api/douyin/v1/video/upload_video/","/api/douyin/v1/video/create_video/"])
  assert.deepEqual(reopened.videoStatus(s).map(x=>[x.id,x.account,x.status,x.receipt]),[[first.id,b,"submitted","accepted-B"]])
  assert.deepEqual(reopened.db.prepare("SELECT caption,video FROM dy_jobs").all().map(r=>[r.caption,r.video]),[[null,null]])
}))
test("上传与创建之间撤权：可以取消，不向平台创建视频",isolated(async({get,bind,api})=>{
  const d=get(),account=bind("A"),job=d.enqueueVideo(s,cfg.app,key,input(account))
  const provider=api(r=>{
    assert.ok(r.url.includes("/upload_video/"))
    d.cancelVideo(s,job.id)
    return response({video:{video_id:"file-A"}})
  })
  await submitNextVideo(d,key,provider,granted)
  assert.equal(d.videoStatus(s)[0].error,"cancelled")
  assert.throws(()=>d.cancelVideo({...s,owner:"other"},job.id))
}))
test("提交超时后进入待核对，重启不重发",isolated(async({get,restart,bind,api})=>{
  const d=get(),account=bind("A"),request=input(account),job=d.enqueueVideo(s,cfg.app,key,request)
  let creates=0
  const provider=api(r=>{if(r.url.includes("/upload_video/"))return response({video:{video_id:"file-A"}});creates++;throw Error("response lost")})
  await submitNextVideo(d,key,provider,granted)
  const reopened=restart()
  assert.equal(reopened.videoStatus(s)[0].status,"needs_review")
  assert.equal(reopened.videoStatus(s)[0].receipt,null)
  assert.throws(()=>reopened.cancelVideo(s,job.id))
  assert.deepEqual(reopened.enqueueVideo(s,cfg.app,key,request),job)
  assert.equal(await submitNextVideo(reopened,key,provider,granted),false)
  assert.equal(creates,1)
}))
test("提交租约中断只可转待核对；不会被其他进程捡起重发",isolated(({get,restart,bind,advance})=>{
  const d=get(),account=bind("A")
  d.enqueueVideo(s,cfg.app,key,input(account))
  const claim=d.claimVideo(cfg.app,key)!
  assert.ok(d.beginSubmission(claim,key,d.videoGrant(claim,key)!.revision))
  const reopened=restart()
  advance(241_000)
  assert.equal(reopened.claimVideo(cfg.app,key),undefined)
  assert.equal(reopened.videoStatus(s)[0].status,"needs_review")
}))
test("账号权限每次投稿前重查；过期官方凭据只向原账号刷新",isolated(async({get,bind,advance,api})=>{
  const d=get(),account=bind("A")
  advance(1_001_000)
  d.enqueueVideo(s,cfg.app,key,input(account))
  let refreshed=0
  const provider=api(async r=>{
    if(r.url.endsWith("/refresh_token/")){
      const body=new URLSearchParams(await r.text())
      assert.equal(body.get("refresh_token"),"private-refresh-A");refreshed++
      return response({open_id:"A",access_token:"renewed-A",refresh_token:"private-refresh-A",scope:"user_info,video.create.bind",expires_in:3600,refresh_expires_in:7200})
    }
    assert.equal(r.headers.get("access-token"),"renewed-A")
    return r.url.includes("/upload_video/")? response({video:{video_id:"file-A"}}):response({item_id:"accepted-A"})
  })
  assert.equal(await submitNextVideo(d,key,provider,granted),true);assert.equal(refreshed,1)
  assert.equal(d.videoStatus(s)[0].status,"submitted")
  d.enqueueVideo(s,cfg.app,key,input(account))
  await submitNextVideo(d,key,api(()=>{assert.fail("revoked workspace operation may not touch the provider")}),
    {...granted,permitted:async(w:Workspace)=>w.actor==="another"})
  assert.ok(d.videoStatus(s).some(x=>x.error==="access_changed"))
}))
test("平台拒绝与平台传输未知分开；解绑删除原授权且阻断未开始的稿件",isolated(async({get,bind,api})=>{
  const d=get(),a=bind("A")
  d.enqueueVideo(s,cfg.app,key,input(a))
  await submitNextVideo(d,key,api(r=>r.url.includes("/upload_video/")?response({video:{video_id:"file"}}):response({error_code:2190007})),granted)
  assert.equal(d.videoStatus(s)[0].error,"rejected")
  assert.throws(()=>d.enqueueVideo(s,cfg.app,key,{...input(a),video:Buffer.from("not an MP4")}),/MP4/)
  d.enqueueVideo(s,cfg.app,key,input(a));d.remove(s,a)
  assert.equal(d.db.prepare("SELECT count(*) AS n FROM dy_grants").get()?.n,0)
  assert.ok(d.videoStatus(s).some(x=>x.error==="account_removed"))
  assert.equal(d.claimVideo(cfg.app,key),undefined)
}))
