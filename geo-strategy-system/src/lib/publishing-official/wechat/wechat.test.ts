import assert from "node:assert/strict"
import { createCipheriv,createHash,randomUUID } from "node:crypto"
import { mkdtempSync,readFileSync,readdirSync,rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { NextRequest } from "next/server"
import { digest } from "../provider"
import type {Workspace} from "../store"
import { authorizeWechat, parseEvent, WechatAPI, wechatConfig, type Content, type Grant, type WechatConfig } from "./protocol"
import { executeOne,componentToken } from "./runner"
import { WechatStore } from "./store"

const cfg:WechatConfig={appId:"wx0123456789abcdef",secret:"synthetic-component-secret",verifyToken:"synthetic-event-secret",key:Buffer.alloc(32,17),
  aes:Buffer.alloc(32,33),origin:"https://geo-fixture.invalid",app:digest("wechat:wx0123456789abcdef"),publish:true,categories:[7,11]}
const fakeRemote=(i:number)=>"wx"+i.toString(16).padStart(16,"0")
const b64="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jOfsAAAAASUVORK5CYII="
const content:Content={title:"仅测试稿件",body:"第一段 <安全内容>\n第二段",cover:{mime:"image/png",data:b64}}
function grant(i:number,time:number,scopes=[11,7]):Grant{
  const remote=fakeRemote(i)
  return {subject:digest(cfg.app+"|"+remote),remote,name:"同名号",refresh:"fixture-refresh-"+i,access:"fixture-access-"+i,observed:time,until:time+7_200_000,scopes}
}
const s:Workspace={owner:"owner",client:"client",actor:"operator",team:""}
function pending(db:WechatStore,g:Grant,target:string|null=null,scope=s){
  const ticket=db.start(scope,target);const a=db.claim(ticket.state);assert.equal(a.owner,scope.owner);db.stage(ticket.requestId,g);return ticket.requestId
}
function bind(db:WechatStore,g:Grant,scope=s){
  return db.confirm(scope,pending(db,g,null,scope))
}
async function temp(fn:(x:{db:WechatStore;dir:string;clock:()=>number;jump:(n:number)=>void})=>Promise<void>|void){
  const dir=mkdtempSync(join(tmpdir(),"geo-official-wechat-"));let time=1_800_000_000_000
  const clock=()=>time,db=new WechatStore(dir,cfg,clock)
  try{await fn({db,clock,jump:n=>{time+=n},dir})}finally{db.close();rmSync(dir,{recursive:true,force:true})}
}
function signedEvent(now:number,fields:string,component=cfg.appId){
  const data=Buffer.from("<xml><AppId>"+component+"</AppId><CreateTime>"+Math.floor(now/1000)+"</CreateTime>"+fields+"</xml>")
  const prefix=Buffer.alloc(20,42);prefix.writeUInt32BE(data.length,16)
  const pre=Buffer.concat([prefix,data,Buffer.from(component)]),pad=32-pre.length%32
  const c=createCipheriv("aes-256-cbc",cfg.aes,cfg.aes.subarray(0,16));c.setAutoPadding(false)
  const encrypted=Buffer.concat([c.update(Buffer.concat([pre,Buffer.alloc(pad,pad)])),c.final()]).toString("base64")
  const nonce="fixture-nonce",timestamp=String(Math.floor(now/1000))
  const msg_signature=createHash("sha1").update([nonce,timestamp,encrypted,cfg.verifyToken].sort().join("")).digest("hex")
  return {xml:"<xml><AppId>"+component+"</AppId><Encrypt><![CDATA["+encrypted+"]]></Encrypt></xml>",q:new URLSearchParams({nonce,timestamp,msg_signature})}
}
function upstream(clock:()=>number,run?:{lost?:boolean;denied?:boolean;badStatus?:boolean;wrongRefresh?:boolean}){
  const seen:Array<{path:string;forAccount:string;body:unknown}>=[]
  let checks=0
  const mock:typeof fetch=async(url,init)=>{
    const u=new URL(String(url));assert.equal(u.origin,"https://api.weixin.qq.com");assert.equal(init?.redirect,"error")
    const json=init?.body instanceof FormData?null:JSON.parse(String(init?.body))
    const key=u.searchParams.get("access_token")||""
    const n=String(key.match(/fixture-access-(\d+)/)?.[1]||"")
    const result=(body:unknown)=>Response.json(body)
    seen.push({path:u.pathname,forAccount:n,body:init?.body instanceof FormData?"multipart":json})
    if(u.pathname.endsWith("api_component_token")){assert.equal(json.component_verify_ticket,"synthetic-platform-ticket");return result({component_access_token:"fixture-component-access",expires_in:7200})}
    if(u.pathname.endsWith("api_create_preauthcode"))return result({pre_auth_code:"fixture-preauth-A",expires_in:600})
    if(u.pathname.endsWith("api_query_auth")){
      assert.equal(key,"fixture-component-access")
      const n=Number(String(json.authorization_code).split("-").at(-1))
      return result({authorization_info:{authorizer_appid:fakeRemote(n),authorizer_access_token:"fixture-access-"+n,expires_in:7200,authorizer_refresh_token:"fixture-refresh-"+n,func_info:[{funcscope_category:{id:7}},{funcscope_category:{id:11}}]}})
    }
    if(u.pathname.endsWith("api_get_authorizer_info"))return result({authorizer_info:{nick_name:"同名号",service_type_info:{id:2}},authorization_info:{authorizer_appid:json.authorizer_appid,func_info:[{funcscope_category:{id:7}},{funcscope_category:{id:11}}]}})
    if(u.pathname.endsWith("api_authorizer_token")){
      const i=String(json.authorizer_refresh_token).split("-").at(-1)!
      assert.equal(json.authorizer_appid,fakeRemote(Number(i)))
      return result({authorizer_appid:run?.wrongRefresh?fakeRemote(99):json.authorizer_appid,authorizer_access_token:"fixture-access-"+i,authorizer_refresh_token:"fixture-refresh-"+i,expires_in:7200})
    }
    assert.match(key,/^fixture-access-\d+$/)
    if(u.pathname.endsWith("material/add_material")){
      assert.equal(u.searchParams.get("type"),"image");assert.ok(init?.body instanceof FormData);assert.ok(init.body.get("media") instanceof Blob)
      return result({media_id:"cover-"+n})
    }
    if(u.pathname.endsWith("draft/add")){assert.equal(json.articles[0].thumb_media_id,"cover-"+n);assert.match(json.articles[0].content,/&lt;安全内容&gt;/);return result({media_id:"draft-"+n})}
    if(u.pathname.endsWith("freepublish/submit")){
      assert.equal(json.media_id,"draft-"+n)
      if(run?.lost)throw new Error("fixture disconnected AFTER receipt")
      if(run?.denied)return result({errcode:48001,errmsg:"synthetic"})
      return new Response('{"errcode":0,"publish_id":9007199254740999,"msg_data_id":"trace"}')
    }
    assert.equal(u.pathname,"/cgi-bin/freepublish/get");assert.equal(json.publish_id,"9007199254740999")
    if(run?.badStatus)return result({publish_id:json.publish_id,publish_status:4,article_id:"not-a-receipt"})
    return checks++===0?result({publish_id:json.publish_id,publish_status:1}):result({publish_id:json.publish_id,publish_status:0,article_id:"published-"+n})
  }
  return {api:new WechatAPI(cfg,mock,clock),mock,seen}
}
const permitted={enabled:()=>true,permitted:async()=>true}
const prepareTicket=(db:WechatStore,now:number)=>db.event({type:"ticket",at:now,ticket:"synthetic-platform-ticket"})

test("configuration is closed by default; official account-only URL preserves one-use state",()=>{
  assert.equal(wechatConfig({NODE_ENV:"test"}),null)
  const url=new URL(authorizeWechat(cfg,"fixture-preauth","x".repeat(43),fakeRemote(2)))
  assert.equal(url.origin,"https://mp.weixin.qq.com");assert.equal(url.searchParams.get("auth_type"),"1");assert.equal(url.searchParams.get("biz_appid"),fakeRemote(2))
  assert.equal(new URL(url.searchParams.get("redirect_uri")!).searchParams.get("state"),"x".repeat(43))
  assert.ok(!url.href.includes(cfg.secret))
})
test("signed encrypted ticket accepted, stale and unrelated events are denied, newer grant not overwritten",()=>temp(({clock,db,jump})=>{
  const inEvent=signedEvent(clock(),"<InfoType>component_verify_ticket</InfoType><ComponentVerifyTicket><![CDATA[synthetic-platform-ticket]]></ComponentVerifyTicket>")
  db.event(parseEvent(cfg,inEvent.q,inEvent.xml,clock()))
  assert.equal(db.ticket(),"synthetic-platform-ticket")
  assert.throws(()=>parseEvent(cfg,inEvent.q,inEvent.xml,clock()+1_000_000))
  assert.throws(()=>parseEvent(cfg,new URLSearchParams({timestamp:String(clock()/1000),nonce:"f",msg_signature:"a".repeat(40)}),inEvent.xml,clock()))
  const other=signedEvent(clock(),"<InfoType>component_verify_ticket</InfoType><ComponentVerifyTicket>synthetic-platform-ticket</ComponentVerifyTicket>",fakeRemote(99))
  assert.throws(()=>parseEvent(cfg,other.q,other.xml,clock()))
  jump(1_000);const id=bind(db,grant(2,clock()));const revoked=clock()
  db.event({type:"revoke",remote:fakeRemote(2),at:revoked})
  assert.equal(db.view(s,true).accounts[0].capability,"reauth")
  jump(1_000);db.confirm(s,pending(db,grant(2,clock()),id));db.event({type:"revoke",remote:fakeRemote(2),at:revoked})
  assert.equal(db.view(s,true).accounts[0].capability,"publish")
}))
test("three same-name accounts; wrong reauth, cross-client, repeated callback and unapproved capabilities fail closed",()=>temp(({clock,db,dir})=>{
  const a=bind(db,grant(1,clock())),b=bind(db,grant(2,clock(),[11])),c=bind(db,grant(3,clock()))
  assert.equal(new Set([a,b,c]).size,3);assert.equal(db.view(s,true).accounts.length,3)
  for(const who of [{...s,client:"another"},{...s,owner:"different"}]){
    assert.equal(db.view(who,true).accounts.length,0)
    assert.throws(()=>db.enqueue(who,{account:b,key:randomUUID(),mode:"draft",content}))
  }
  const ticket=db.start(s,a);db.claim(ticket.state)
  assert.throws(()=>db.claim(ticket.state));assert.throws(()=>db.stage(ticket.requestId,grant(2,clock())))
  assert.throws(()=>db.enqueue(s,{account:b,key:randomUUID(),mode:"publish",content}))
  const fresh=pending(db,grant(1,clock()),a);assert.throws(()=>db.confirm({...s,actor:"other"},fresh))
  assert.equal(db.confirm(s,fresh),a)
  for(const f of readdirSync(dir)){
    const bytes=readFileSync(join(dir,f))
    assert.ok(!bytes.includes(Buffer.from("fixture-refresh-1"))&&!bytes.includes(Buffer.from(fakeRemote(1))))
  }
}))
test("scheduled B survives closing clients and restarting store, then one submit to B and polls real receipt shape",()=>temp(async({db,dir,clock,jump})=>{
  bind(db,grant(1,clock()));const b=bind(db,grant(2,clock()));bind(db,grant(3,clock()))
  const at=clock()+90_000,key=randomUUID()
  const v={account:b,mode:"publish" as const,at,key,content},id=db.enqueue(s,v)
  assert.equal(db.enqueue(s,v),id);assert.equal(db.enqueue(s,{...v,key:randomUUID()}),id)
  const {api,seen}=upstream(clock)
  assert.equal(await executeOne(db,api,permitted),false)
  jump(90_000)
  const restarted=new WechatStore(dir,cfg,clock)
  try{
    for(let i=0;i<3;i++)assert.equal(await executeOne(restarted,api,permitted),true)
    const received=restarted.view(s,true).jobs[0];assert.equal(received.status,"submitted");assert.equal(received.receipt,null)
    jump(15_000);await executeOne(restarted,api,permitted);assert.equal(restarted.view(s,true).jobs[0].status,"submitted")
    jump(30_000);await executeOne(restarted,api,permitted)
    const published=restarted.view(s,true).jobs[0]
    assert.equal(published.status,"published");assert.equal(published.receipt,"published-2");assert.equal(published.account,b)
    assert.equal(seen.filter(x=>x.path.endsWith("/submit")).length,1)
    assert.deepEqual([...new Set(seen.map(x=>x.forAccount))],["2"])
    console.log("A/B/C：仅 B 到点执行；已提交≠已发布；重启后正式回执 published-2 只归 B。")
  }finally{restarted.close()}
}))
test("draft or rejected publication never masquerades as published",()=>temp(async({db,clock,jump})=>{
  const a=bind(db,grant(1,clock(),[11])),b=bind(db,grant(2,clock()))
  const one=db.enqueue(s,{account:a,key:randomUUID(),mode:"draft",content})
  const two=db.enqueue(s,{account:b,key:randomUUID(),mode:"publish",content})
  const {api,seen}=upstream(clock,{badStatus:true})
  for(let i=0;i<5;i++)await executeOne(db,api,permitted)
  jump(15_000);await executeOne(db,api,permitted)
  const jobs=db.view(s,true).jobs
  assert.equal(jobs.find(x=>x.id===one)?.status,"draft");assert.equal(jobs.find(x=>x.id===one)?.receipt,"draft-1")
  assert.equal(jobs.find(x=>x.id===two)?.status,"failed")
  assert.equal(seen.filter(x=>x.path.endsWith("/submit")&&x.forAccount==="1").length,0)
}))
test("connection loss or crash during submit stops only that write; never reposts an uncertain request",()=>temp(async({db,clock,jump})=>{
  const b=bind(db,grant(2,clock()))
  const v={account:b,key:randomUUID(),mode:"publish" as const,content}
  const id=db.enqueue(s,v)
  const a=upstream(clock,{lost:true})
  for(let i=0;i<3;i++)await executeOne(db,a.api,permitted)
  assert.equal(db.view(s,true).jobs.find(x=>x.id===id)?.status,"needs_review")
  assert.equal(db.enqueue(s,{...v,key:randomUUID()}),id)
  const other=db.enqueue(s,{...v,key:randomUUID(),content:{...content,title:"隔离中断测试"}})
  await executeOne(db,a.api,permitted);await executeOne(db,a.api,permitted)
  const j=db.claimJob(()=>true)!;assert.equal(j.id,other);assert.equal(j.phase,"submit");assert.equal(db.authorizeSend(j,db.grant(j)!.rev),true)
  jump(90_001);assert.equal(await executeOne(db,a.api,permitted),false)
  assert.equal(db.view(s,true).jobs.find(x=>x.id===other)?.status,"needs_review")
  assert.equal(a.seen.filter(x=>x.path.endsWith("/submit")).length,1)
}))
test("B revocation blocks only B, original B reauth resumes, unlinked historical jobs do not revive",()=>temp(async({db,clock,jump})=>{
  const A=bind(db,grant(1,clock())),B=bind(db,grant(2,clock())),C=bind(db,grant(3,clock()))
  const job=(id:string)=>db.enqueue(s,{account:id,key:randomUUID(),mode:"draft",content})
  const a=job(A),b=job(B),c=job(C)
  db.event({type:"revoke",remote:fakeRemote(2),at:clock()})
  const {api,seen}=upstream(clock)
  for(let i=0;i<4;i++)await executeOne(db,api,permitted)
  let states=Object.fromEntries(db.view(s,true).jobs.map(x=>[x.id,x.status]))
  assert.deepEqual([states[a],states[b],states[c]],["draft","waiting_auth","draft"])
  assert.ok(seen.every(x=>x.forAccount!=="2"))
  jump(1000);assert.equal(db.confirm(s,pending(db,grant(2,clock()),B)),B)
  await executeOne(db,api,permitted);await executeOne(db,api,permitted)
  states=Object.fromEntries(db.view(s,true).jobs.map(x=>[x.id,x.status]));assert.equal(states[b],"draft")
  const d=db.enqueue(s,{account:B,key:randomUUID(),mode:"publish",content});db.remove(s,B)
  jump(1000);db.confirm(s,pending(db,grant(2,clock()),B))
  assert.equal(db.view(s,true).jobs.find(x=>x.id===d)?.status,"cancelled")
}))
test("expiring authorization refreshes the same account; rollout or actor permission changes do not write",()=>temp(async({db,clock,jump})=>{
  prepareTicket(db,clock())
  const {api,seen}=upstream(clock);assert.equal(await componentToken(db,api),"fixture-component-access")
  const good=grant(2,clock());good.until=clock()+55_000;const id=bind(db,good)
  const j=db.enqueue(s,{account:id,key:randomUUID(),mode:"draft",content})
  assert.equal(await executeOne(db,api,{...permitted,enabled:()=>false}),false)
  assert.equal(seen.length,1)
  assert.equal(await executeOne(db,api,permitted),true)
  assert.equal(seen.filter(v=>v.path.endsWith("api_authorizer_token")).length,1)
  assert.equal(seen.at(-1)?.forAccount,"2")
  jump(1)
  await executeOne(db,api,{...permitted,permitted:async()=>false})
  assert.equal(db.view(s,true).jobs.find(x=>x.id===j)?.status,"failed")
  assert.ok(!seen.some(v=>v.path.endsWith("/draft/add")))
}))

test("actual scoped Next route handlers on isolated GEO storage: verified webhook → native URL → A/B/C → only B publishes",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"geo-auth-route-"))
  Object.assign(process.env,{KV_BACKEND:"file",LOCAL_KV_FILE:join(dir,"kv.json"),PAYMENT_STORE_BACKEND:"kv",GEO_OFFICIAL_AUTH_DATA_DIR:dir,PUBLIC_APP_URL:cfg.origin,
    GEO_WECHAT_CALLBACK_ORIGIN:cfg.origin,GEO_WECHAT_COMPONENT_APPID:cfg.appId,GEO_WECHAT_COMPONENT_SECRET:cfg.secret,GEO_WECHAT_WEBHOOK_TOKEN:cfg.verifyToken,
    GEO_WECHAT_ENCODING_AES_KEY:cfg.aes.toString("base64").slice(0,-1),GEO_OFFICIAL_DELIVERY_KEY_HEX:cfg.key.toString("hex"),GEO_WECHAT_APPROVED_CATEGORIES:"7,11",GEO_OFFICIAL_WECHAT_WRITES:"1",
    GEO_OFFICIAL_ROLLOUT:'{"wechat":{"mode":"all"}}'})
  const oldFetch=globalThis.fetch
  const { api,mock,seen }=upstream(Date.now)
  try{
    globalThis.fetch=mock
    const root=await import("../../../app/api/publishing-official/wechat/route")
    const cb=await import("../../../app/api/publishing-official/wechat/callback/route")
    const webhook=await import("../../../app/api/publishing-official/wechat/events/route")
    const {createUser}=await import("../../auth")
    const {createWorkspaceClient}=await import("../../workspace-store")
    const {runWithAgentActor}=await import("../../agent/actor-context")
    const owner=await createUser({email:"publisher@fixture.invalid",name:"模拟操作员",password:"fixture-pass-1"})
    const other=await createUser({email:"outsider@fixture.invalid",name:"非所属",password:"fixture-pass-2"})
    await createWorkspaceClient(owner.id,{id:"client",name:"模拟客户"})
    const as=<T>(f:()=>T,who=owner.id)=>runWithAgentActor({userId:who,tokenId:"fixture",traceId:"fixture"},f)
    const route=cfg.origin+"/api/publishing-official/wechat"
    const post=(v:Record<string,unknown>,who=owner.id)=>as(()=>root.POST(new NextRequest(route,{method:"POST",headers:{origin:cfg.origin,"content-type":"application/json"},body:JSON.stringify({clientId:"client",...v})})),who)
    const read=(who=owner.id)=>as(()=>root.GET(new NextRequest(route+"?clientId=client")),who)
    const x=signedEvent(Date.now(),"<InfoType>component_verify_ticket</InfoType><ComponentVerifyTicket><![CDATA[synthetic-platform-ticket]]></ComponentVerifyTicket>")
    assert.equal((await webhook.POST(new NextRequest(route+"/events?"+x.q,{method:"POST",body:x.xml}))).status,200)
    assert.equal((await read(other.id)).status,403)
    const ids:string[]=[]
    for(const k of [1,2,3]){
      const t=await post({action:"start"});assert.equal(t.status,200)
      const v=await t.json(),u=new URL(new URL(v.url).searchParams.get("redirect_uri")!);u.searchParams.set("auth_code","fixture-code-"+k)
      const redirect=await cb.GET(new NextRequest(u));assert.equal(redirect.headers.get("location"),"/api/publishing-official/wechat/callback?notice=review")
      assert.equal((await post({action:"confirm",id:v.requestId},other.id)).status,403)
      const done=await post({action:"confirm",id:v.requestId});assert.equal(done.status,200);ids.push((await done.json()).id)
    }
    assert.equal((await (await read()).json()).accounts.length,3)
    assert.equal((await post({action:"enqueue",id:ids[1],key:randomUUID(),mode:"publish",content,confirmed:true},other.id)).status,403)
    // Let sharp generate an independent valid image; no user upload is involved.
    const sharp=(await import("sharp")).default
    const image=await sharp({create:{width:3,height:3,channels:3,background:"#426982"}}).png().toBuffer()
    const accepted=await post({action:"enqueue",id:ids[1],key:randomUUID(),mode:"publish",content:{...content,cover:{mime:"image/png",data:image.toString("base64")}},confirmed:true})
    assert.equal(accepted.status,202)
    const {getWechatStore}=await import("./store"),{canOperate}=await import("./service")
    const db=getWechatStore(wechatConfig()!)!
    for(let n=0;n<3;n++)assert.equal(await executeOne(db,api,{enabled:()=>true,permitted:canOperate}),true)
    db.db.prepare("UPDATE wc_jobs SET next=? WHERE phase='status'").run(Date.now())
    await executeOne(db,api,permitted)
    db.db.prepare("UPDATE wc_jobs SET next=? WHERE phase='status'").run(Date.now())
    await executeOne(db,api,permitted)
    const job=(await (await read()).json()).jobs[0]
    assert.deepEqual([job.account,job.status,job.receipt],[ids[1],"published","published-2"])
    assert.equal(seen.filter(v=>v.path.endsWith("/submit")).length,1)
    assert.deepEqual(seen.filter(v=>v.path.endsWith("/submit")).map(v=>v.forAccount),["2"])
    console.log("集成：签名通知 200，官网回跳不带 GEO Cookie，三次绑定；跨客户 403；B 实际入队 202 → submitted → published-2。上游为隔离模拟。")
  }finally{globalThis.fetch=oldFetch;rmSync(dir,{recursive:true,force:true})}
})
