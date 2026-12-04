// All DBs are disposable; the mock only recognizes the two fixed Douyin URLs and never forwards HTTP.
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { authorizeUrl, digest, exchangeIdentity, providerConfig } from "./provider"
import { IdentityStore, TTL } from "./store"

const config={ key:"test-app", secret:"test-secret", redirect:"https://fixture.invalid/api/publishing-official/callback",app:digest("douyin:test-app") }
const scope={owner:"owner",client:"co",actor:"operator",team:""}
const ident=(k:string)=>({subject:digest(k),hint:digest(k).slice(-8),name:"同名号"})
function temp<T>(fn:(s:IdentityStore,dir:string,tick:()=>void)=>T){
  const dir=mkdtempSync(join(tmpdir(),"official-store-"));let clock=0
  const s=new IdentityStore(dir,()=>clock)
  try{return fn(s,dir,()=>{clock+=TTL+1})}finally{s.close();rmSync(dir,{recursive:true,force:true})}
}
function providerMock(callback?:(path:string)=>void):typeof fetch {
  return async(url,init)=>{
    assert.equal(init?.method,"POST");assert.equal(init?.redirect,"error")
    const u=new URL(String(url));assert.equal(u.origin,"https://open.douyin.com")
    callback?.(u.pathname)
    if(u.pathname==="/oauth/access_token/"){
      assert.ok(init?.body instanceof URLSearchParams)
      assert.equal(init.body.get("client_secret"),config.secret)
      const code=init.body.get("code")
      return Response.json({data:{error_code:0,open_id:code,scope:code==="denied"?"":"user_info",access_token:"test-access-private",refresh_token:"test-refresh-private"}})
    }
    assert.equal(u.pathname,"/oauth/userinfo/")
    const {open_id,access_token}=JSON.parse(String(init?.body))
    assert.equal(access_token,"test-access-private")
    return Response.json({err_no:0,data:{error_code:"0",client_key:config.key,nickname:"同名号",open_id:open_id==="mismatch"?"wrong":open_id}})
  }
}
test("fixed HTTPS application callback and fixed identity-only scope; no secrets in the authorize URL",()=>{
  const env={NODE_ENV:"test" as const,GEO_DOUYIN_CLIENT_KEY:config.key,GEO_DOUYIN_CLIENT_SECRET:config.secret,GEO_DOUYIN_REDIRECT_URI:config.redirect}
  assert.equal(providerConfig({NODE_ENV:"test"}),null)
  assert.deepEqual(providerConfig(env),config)
  for(const bad of ["http://fixture.invalid/api/publishing-official/callback",config.redirect+"?x",config.redirect+"#x",config.redirect+"/",config.redirect.replace("fixture.invalid","u@fixture.invalid")])
    assert.equal(providerConfig({...env,GEO_DOUYIN_REDIRECT_URI:bad}),null)
  assert.equal(providerConfig({...env,PUBLIC_APP_URL:"https://other.invalid"}),null)
  const u=new URL(authorizeUrl(config,"test-state"));assert.equal(u.origin+u.pathname,"https://open.douyin.com/platform/oauth/connect/")
  assert.equal(u.searchParams.get("scope"),"user_info");assert.equal(u.searchParams.get("redirect_uri"),config.redirect);assert.ok(!u.href.includes(config.secret))
})
test("server exchange verifies both subject and scope; returns no code/access/refresh token",async()=>{
  const good=await exchangeIdentity(config,"TEST_OPEN_ID",providerMock())
  assert.deepEqual(Object.keys(good).sort(),["hint","name","subject"]);assert.ok(!JSON.stringify(good).includes("TEST_OPEN_ID"))
  await assert.rejects(exchangeIdentity(config,"denied",providerMock()))
  await assert.rejects(exchangeIdentity(config,"mismatch",providerMock()))
  await assert.rejects(exchangeIdentity(config,"err",async()=>Response.json({data:{error_code:99}})))
})
test("single-use state, expiration, parallel callbacks and dismiss while exchanging",()=>temp((s,_dir,tick)=>{
  const a=s.start(scope,"app",null),b=s.start(scope,"app",null)
  assert.notEqual(a.state,b.state)
  assert.throws(()=>s.claim(a.state,"different app"))
  assert.equal(s.claim(b.state,"app").id,b.requestId);assert.equal(s.claim(a.state,"app").id,a.requestId)
  assert.throws(()=>s.claim(b.state,"app"));s.dismiss(scope,b.requestId)
  assert.throws(()=>s.stage(b.requestId,ident("B")))
  tick();assert.throws(()=>s.stage(a.requestId,ident("A")));assert.deepEqual(s.list(scope,true).pending,[])
}))
test("3 same-name IDs persist across restart; wrong account, cross-client, cross-actor and stale reauth are rejected",()=>temp((s,dir)=>{
  function pending(k:string,target:string|null=null){
    const t=s.start(scope,"app",target);s.claim(t.state,"app");s.stage(t.requestId,ident(k));return t.requestId
  }
  for(const k of ["A","B","C"]){const id=pending(k);assert.throws(()=>s.confirm({...scope,actor:"other"},id,"app"));s.confirm(scope,id,"app")}
  const second=new IdentityStore(dir,()=>0);const list=second.list(scope,true).accounts;second.close();assert.equal(list.length,3);assert.equal(new Set(list.map(a=>a.hint)).size,3)
  assert.deepEqual(s.list({...scope,client:"another"},true).accounts,[])
  const A=String(list.find(x=>x.hint===ident("A").hint)!.id)
  assert.throws(()=>pending("B",A));assert.throws(()=>pending("A"))
  const r=pending("A",A),r2=pending("A",A);s.confirm(scope,r2,"app");assert.throws(()=>s.confirm(scope,r,"app"))
  assert.throws(()=>s.remove({...scope,owner:"bad-owner"},A))
  const r3=pending("A",A);s.remove(scope,A);assert.throws(()=>s.confirm(scope,r3,"app"));assert.equal(s.list(scope,true).accounts.length,2)
}))
test("concurrent duplicate discovery never double-confirms; pending view and dismissal scoped to initiator",()=>temp((s,_dir)=>{
  const ids=[1,2].map(()=>s.start(scope,"app",null));for(const t of ids){s.claim(t.state,"app");s.stage(t.requestId,ident("A"))}
  assert.equal(s.list(scope,false).pending.length,0);assert.equal(s.list({...scope,actor:"other"},true).pending.length,0)
  assert.throws(()=>s.dismiss({...scope,actor:"other"},ids[0].requestId))
  s.confirm(scope,ids[0].requestId,"app");assert.throws(()=>s.confirm(scope,ids[1].requestId,"app"))
}))
test("public callback + protected workbench HTTP handlers: real ACL, 3 independent binding confirmations, cross-tenant denied and rollout pause",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"official-http-"));const base="https://fixture.invalid"
  const originalFetch=globalThis.fetch
  Object.assign(process.env,{KV_BACKEND:"file",LOCAL_KV_FILE:join(dir,"kv.json"),ADMIN_EMAILS:"operator@fixture.invalid",PAYMENT_STORE:"kv",WORKSPACE_STORE:"file",WORKSPACE_FILE:join(dir,"ws.json"),TEAM_STORE:"file",TEAM_FILE:join(dir,"teams.json"),
    DATABASE_URL:"",GEO_OFFICIAL_AUTH_DATA_DIR:dir,PUBLIC_APP_URL:base,GEO_OFFICIAL_ROLLOUT:'{"douyin":{"mode":"all"}}',GEO_DOUYIN_CLIENT_KEY:config.key,GEO_DOUYIN_CLIENT_SECRET:config.secret,GEO_DOUYIN_REDIRECT_URI:config.redirect})
  try {
    const {NextRequest}=await import("next/server")
    const api=await import("../../app/api/publishing-official/route")
    const cb=await import("../../app/api/publishing-official/callback/route")
    const {createUser}=await import("../auth")
    const {runWithAgentActor}=await import("../agent/actor-context")
    const {createWorkspaceClient}=await import("../workspace-store")
    const user=await createUser({email:"operator@fixture.invalid",name:"模拟操作人",password:"fixture1-pass"})
    const outsider=await createUser({email:"outside@fixture.invalid",name:"其他模拟人",password:"fixture2-pass"})
    const c="test-co";await createWorkspaceClient(user.id,{id:c,name:"模拟客户"})
    const as=<T>(userId:string,fn:()=>T)=>runWithAgentActor({userId,tokenId:"test",traceId:"test"},fn)
    const url=base+"/api/publishing-official", read=(actor=user.id)=>as(actor,()=>api.GET(new NextRequest(url+"?clientId="+c)))
    const post=(action:string,id?:string,actor=user.id,origin=base)=>as(actor,()=>api.POST(new NextRequest(url,{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify({action,id,clientId:c})})))
    let calls=0;globalThis.fetch=providerMock(()=>calls++)
    assert.equal((await read(outsider.id)).status,403);assert.equal((await post("start",undefined,user.id,"https://unrelated.invalid")).status,403)
    const first=await (await read()).json();assert.equal(first.enabled,true);assert.equal(first.canManage,true);assert.deepEqual(first.accounts,[])
    const ticket=async()=>{const r=await post("start");assert.equal(r.status,200);return r.json()}
    const callback=(t:{url:string},code:string)=>cb.GET(new NextRequest(config.redirect+"?"+new URLSearchParams({code,state:new URL(t.url).searchParams.get("state")!})))
    for(const k of ["A","B","C"]){
      const t=await ticket();const r=await callback(t,k);assert.equal(r.status,303);assert.equal(r.headers.get("location"),"/api/publishing-official/callback?notice=review")
      const pending=(await (await read()).json()).pending;assert.equal(pending.length,1)
      assert.equal((await post("confirm",pending[0].id,outsider.id)).status,403)
      assert.equal((await post("confirm",pending[0].id)).status,200);assert.equal((await callback(t,k)).headers.get("location"),"/api/publishing-official/callback?notice=closed")
    }
    const now=await (await read()).json();assert.equal(now.accounts.length,3);assert.ok(now.accounts.every((a:{capability:string})=>a.capability==="identity"));assert.equal(calls,6)
    const teamStore=await import("../team-store")
    const team=await teamStore.createTeam({name:"临时授权测试团队",ownerUserId:user.id})
    await teamStore.saveTeamMember({teamId:team.id,userId:outsider.id,role:"member",permissionKeys:["feedback.view","feedback.edit"],operatorUserId:user.id})
    await teamStore.saveTeamClientShare({teamId:team.id,clientOwnerUserId:user.id,clientId:c,clientName:"模拟客户",scope:"selected",memberUserIds:[outsider.id],operatorUserId:user.id})
    const accessControl=await import("../team-access")
    assert.equal((await accessControl.resolveOperationAccess({userId:outsider.id,clientId:c,module:"feedback",action:"view"})).ok,true)
    const editorView=await (await read(outsider.id)).json()
    assert.ok(Array.isArray(editorView.accounts),JSON.stringify(editorView));assert.equal(editorView.accounts.length,3);assert.equal(editorView.canManage,false);assert.deepEqual(editorView.pending,[])
    assert.equal((await post("remove",now.accounts[0].id,outsider.id)).status,403)
    await teamStore.saveTeamMember({teamId:team.id,userId:outsider.id,role:"member",permissionKeys:["feedback.view","feedback.edit","client.manage"],operatorUserId:user.id})
    const managerTicket=await (await post("start",undefined,outsider.id)).json()
    await teamStore.saveTeamMember({teamId:team.id,userId:outsider.id,role:"member",permissionKeys:["feedback.view","feedback.edit"],operatorUserId:user.id})
    assert.equal((await callback(managerTicket,"D")).headers.get("location"),"/api/publishing-official/callback?notice=closed");assert.equal(calls,6)
    const t=await ticket();process.env.GEO_OFFICIAL_ROLLOUT="{}";await callback(t,"D");assert.equal(calls,6)
    assert.equal((await post("start")).status,409);const paused=await (await read()).json();assert.equal(paused.enabled,false);assert.equal(paused.accounts.length,3);assert.equal(paused.attempts[0].status,"failed")
    assert.equal((await post("remove",now.accounts[0].id)).status,200)
    const hidden=new URL(config.redirect+"?notice=review");const page=await cb.GET(new NextRequest(hidden));assert.equal(page.headers.get("referrer-policy"),"no-referrer")
    for(const f of readdirSync(join(dir,"official-auth"))){const bytes=readFileSync(join(dir,"official-auth",f));for(const key of ["test-access-private","test-refresh-private",config.secret])assert.ok(!bytes.includes(Buffer.from(key)))}
  }finally{globalThis.fetch=originalFetch;rmSync(dir,{recursive:true,force:true})}
})
test("measurement preserves failed attempts, cancellations and timeouts without identities",()=>temp((s,_dir,tick)=>{
  const done=s.start(scope,"app",null);s.claim(done.state,"app");s.stage(done.requestId,ident("A"));s.confirm(scope,done.requestId,"app")
  const fail=s.start(scope,"app",null);s.claim(fail.state,"app");s.fail(fail.requestId,"网络错误");s.dismiss(scope,fail.requestId)
  const deny=s.start(scope,"app",null);s.claim(deny.state,"app");s.fail(deny.requestId,"拒绝",true);s.dismiss(scope,deny.requestId)
  const cancel=s.start(scope,"app",null);s.dismiss(scope,cancel.requestId)
  const timeout=s.start(scope,"app",null);tick();s.list(scope,true)
  const old=s.db.prepare("SELECT * FROM official_attempts ORDER BY rowid").all()
  assert.deepEqual(old.map(x=>x.outcome),["confirmed","failed","denied","cancelled","started"])
  assert.equal(old[4].id,timeout.requestId);assert.ok(Number(old[4].expires_ms)<=s.clock())
  assert.deepEqual(Object.keys(old[0]).sort(),["id","provider","app","kind","started_ms","expires_ms","outcome"].sort())
  for(let i=0;i<13000;i++)tick()
  s.list(scope,true);assert.equal(s.db.prepare("SELECT count(*) AS n FROM official_attempts").get()?.n,0)
}))
