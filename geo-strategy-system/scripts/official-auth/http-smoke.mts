// Normal cookie-based HTTP requests against a prebuilt, isolated Next app. No provider is contacted.
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { createHash,randomBytes,randomUUID } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import net from "node:net"
import https from "node:https"
import http from "node:http"
import { request } from "playwright"
const stage=path.resolve(process.argv[2] || "")
const build=path.join(stage,".next","BUILD_ID")
assert.ok(fs.existsSync(build) && !fs.readdirSync(stage).some(n=>n===".env" || /^\.env\.(?!.*example)/.test(n)), "Supply an isolated, built staging directory without environment files")
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"geo-auth-http-")), pass=randomBytes(18).toString("hex")+"A!"
const data=(s:string)=>path.join(dir,s)
const server=net.createServer();await new Promise<void>(ok=>server.listen(0,"127.0.0.1",ok))
const addr=server.address();if(!addr || typeof addr==="string")throw Error("No port")
const port=addr.port;await new Promise<void>((ok)=>server.close(()=>ok()))
const videoFixture=process.argv.includes("--offline-video")
const upstreamFixture=videoFixture||process.argv.includes("--offline-identities")
const appOrigin="http://127.0.0.1:"+port
let base=appOrigin;let tlsProxy: ReturnType<typeof https.createServer> | undefined
if(upstreamFixture){
  const tls=spawnSync("openssl",["req","-x509","-days","1","-nodes","-newkey","rsa:2048","-subj","/CN=127.0.0.1","-keyout",data("loop.key"),"-out",data("loop.crt")],{stdio:"ignore"})
  assert.equal(tls.status,0,"OpenSSL unavailable for local HTTPS fixture")
  tlsProxy=https.createServer({key:fs.readFileSync(data("loop.key")),cert:fs.readFileSync(data("loop.crt"))},(req,res)=>{
    const hop=http.request({host:"127.0.0.1",port,path:req.url,method:req.method,headers:{...req.headers,"x-forwarded-proto":"https"}},r=>{res.writeHead(r.statusCode||500,r.headers);r.pipe(res)})
    hop.on("error",()=>{res.writeHead(502);res.end()});req.pipe(hop)
  })
  await new Promise<void>(ok=>tlsProxy!.listen(0,"127.0.0.1",ok));const adr=tlsProxy.address();assert.ok(adr && typeof adr==="object")
  base="https://127.0.0.1:"+adr.port
}
const identity1="owner@fixture.invalid",identity2="visitor@fixture.invalid",clientId="fixture-scope"
const env: NodeJS.ProcessEnv={PATH:process.env.PATH, HOME:process.env.HOME, TMPDIR:process.env.TMPDIR,
  NODE_ENV:"production",NEXT_TELEMETRY_DISABLED:"1", PUBLIC_APP_URL:base, PREMIUM_APP_HOSTS:"127.0.0.1",
  AUTH_SECRET:randomBytes(48).toString("base64url"),KV_BACKEND:"file",LOCAL_KV_FILE:data("kv.json"),ADMIN_EMAILS:identity1,
  DATABASE_URL:"",REDIS_URL:"",TASK_QUEUE_BACKEND:"local",GEO_LOCAL_PUBLISHING:"0",GEO_OFFICIAL_ROLLOUT:"",
  PAYMENT_STORE:"file",PAYMENT_FILE:data("payments.json"),WORKSPACE_STORE:"file",WORKSPACE_FILE:data("ws.json"),WORKSPACE_FILE_PATH:data("ws.json"),TEAM_STORE:"file",TEAM_FILE:data("teams.json"),
  LOCAL_PUBLISHER_DATA_DIR:data("legacy"),GEO_OFFICIAL_AUTH_DATA_DIR:data("official")}
for(const key of ["PENETRATION_HISTORY_FILE","SYSTEM_OUTPUT_FILE","CLIENT_FEEDBACK_AUTOMATION_FILE","CONTENT_PRODUCTION_FILE","PENETRATION_AUTOMATION_FILE","PUBLISHING_PLAN_FILE","AGENT_FILE","DATA_DIR"])env[key]=data(key)
let child: ReturnType<typeof spawn> | null=null
const sessions:Awaited<ReturnType<typeof request.newContext>>[]=[]
try{
  const seed=data("seed.cjs")
  fs.writeFileSync(seed,`(async()=>{const {createUser}=require(process.cwd()+"/src/lib/auth.ts"),{createWorkspaceClient}=require(process.cwd()+"/src/lib/workspace-store.ts");let i=0;for(const email of process.env.SMOKE_IDENTITIES.split(",")){const account=await createUser({email,name:"HTTP QA",password:process.env.SMOKE_PASSWORD,emailVerifiedAt:new Date().toISOString()});if(i++===0)await createWorkspaceClient(account.id,{id:"fixture-scope",name:"HTTP QA workspace"})}})().catch(e=>{console.error(e.message);process.exitCode=1});`,{mode:0o600})
  const seeded=spawnSync(process.execPath,["--conditions=react-server","--import","tsx",seed],{cwd:stage,env:{...env,SMOKE_PASSWORD:pass,SMOKE_IDENTITIES:[identity1,identity2].join(",")},encoding:"utf8",timeout:45000})
  if(seeded.status!==0)throw Error("Fixture seed failed: "+seeded.stderr.slice(-500))
  if(upstreamFixture){
    // The production app has no test hooks: only this child process receives an offline upstream.
    const mock=data("offline-upstream.cjs")
    fs.writeFileSync(mock,`
      const fs=require('node:fs'),assert=require('node:assert/strict'),dns=require('node:dns'),originalLookup=dns.lookup
      dns.lookup=function(host,...args){if(!['127.0.0.1','localhost','::1'].includes(host))throw Error('External DNS disabled in QA');return originalLookup.call(this,host,...args)}
      const originalFetch=globalThis.fetch
      globalThis.fetch=async(input,options)=>{
        const req=new Request(input,options),url=new URL(req.url)
        if(url.hostname==='127.0.0.1'||url.hostname==='localhost')return originalFetch(input,options)
        if(url.origin!=='https://open.douyin.com'||req.method!=='POST')throw Error('Non-fixture traffic disabled')
        const good=(data)=>Response.json({data:{...data,error_code:0},err_no:0})
        if(url.pathname==='/oauth/access_token/'){
          const q=new URLSearchParams(await req.text()),code=q.get('code')
          if(code==='video-fixture-B'&&q.get('client_key')==='qa-key')return good({open_id:'fixture-B',access_token:'video-access-B-fixture',refresh_token:'video-refresh-B-fixture',
            scope:'user_info,video.create.bind',expires_in:'7200',refresh_expires_in:'14400'})
          if(['fixture-A','fixture-B','fixture-C'].includes(code)&&q.get('client_key')==='qa-key'&&q.get('client_secret')==='qa-only-not-a-credential')return good({open_id:code,access_token:'qa/'+code,scope:'user_info'})
        }
        if(url.pathname==='/oauth/userinfo/'){
          const v=await req.json();if(['fixture-A','fixture-B','fixture-C'].includes(v.open_id)&&(v.access_token==='qa/'+v.open_id||v.open_id==='fixture-B'&&v.access_token==='video-access-B-fixture'))return good({open_id:v.open_id,nickname:'同名测试账号',client_key:'qa-key'})
        }
        if(process.env.FIXTURE_DOUYIN_WIRE && url.pathname.startsWith('/api/douyin/v1/video/')){
          assert.equal(url.searchParams.get('open_id'),'fixture-B')
          assert.equal(req.headers.get('access-token'),'video-access-B-fixture')
          fs.appendFileSync(process.env.FIXTURE_DOUYIN_WIRE,url.pathname+'|B\\n')
          if(url.pathname.endsWith('/upload_video/')){
            const f=(await req.formData()).get('video');assert.ok(f instanceof Blob);assert.equal(f.size,16)
            return good({video:{video_id:'uploaded-video-B'}})
          }
          if(url.pathname.endsWith('/create_video/')){
            assert.deepEqual(await req.json(),{video_id:'uploaded-video-B',text:'只提交到 B 的离线内容',private_status:1})
            return good({item_id:'submitted-item-B'})
          }
        }
        return Response.json({data:{error_code:17}},{status:400})
      }
    `,{mode:0o600})
    Object.assign(env,{NODE_OPTIONS:'--require='+JSON.stringify(mock),GEO_DOUYIN_CLIENT_KEY:'qa-key',GEO_DOUYIN_CLIENT_SECRET:'qa-only-not-a-credential',GEO_DOUYIN_REDIRECT_URI:base+'/api/publishing-official/callback',GEO_OFFICIAL_ROLLOUT:'{"douyin":{"mode":"all"}}'})
    if(videoFixture)Object.assign(env,{GEO_OFFICIAL_DOUYIN_WRITES:"1",GEO_OFFICIAL_DELIVERY_KEY_HEX:randomBytes(32).toString("hex"),FIXTURE_DOUYIN_WIRE:data("wire.txt")})
  }
  const buildId=fs.readFileSync(build,"utf8").trim()
  child=spawn(process.execPath,[path.join(stage,"node_modules/next/dist/bin/next"),"start","--hostname","127.0.0.1","--port",String(port)],{cwd:stage,env,stdio:["ignore","pipe","pipe"]})
  let tail="";for(const stream of [child.stdout,child.stderr])stream?.on("data",s=>{tail=(tail+String(s)).slice(-1000)})
  const page="/api/publishing-official/callback"
  let ready=false;for(let i=0;i<120;i++){
    try{const r=await fetch(appOrigin+page,{redirect:"manual",signal:AbortSignal.timeout(4000)});if(r.status===200){ready=true;break}}catch{}
    if(child.exitCode!==null)break;await new Promise(ok=>setTimeout(ok,200))
  }
  assert.ok(ready,"Isolated server did not become ready: "+tail)
  console.log("Loopback production HTTP listening:",base,"build",buildId)
  const anon=await request.newContext({baseURL:base,ignoreHTTPSErrors:upstreamFixture,timeout:12000});sessions.push(anon)
  const callback=await anon.get(page,{maxRedirects:0});assert.equal(callback.status(),200);assert.match(await callback.text(),/返回工作台/);const privacy=callback.headers()["referrer-policy"];console.log("Callback referrer policy:",privacy)
  const redir=await anon.get(page+"?state=invalid&code=fixture",{maxRedirects:0})
  assert.equal(redir.status(),303);assert.equal(redir.headers().location,page+"?notice=closed")
  const api="/api/publishing-official", read=api+"?clientId="+clientId
  const unsigned=await anon.get(read,{maxRedirects:0});assert.equal(unsigned.status(),401)
  console.log("Anonymous: callback HTML 200; invalid callback 303 to clean result; protected state 401")
  for(const [i,email] of [identity1,identity2].entries()){
    const c=await request.newContext({baseURL:base,ignoreHTTPSErrors:upstreamFixture,extraHTTPHeaders:{origin:base},timeout:12000});sessions.push(c)
    const login=await c.post("/api/auth/sign-in",{data:{email,password:pass}})
    assert.equal(login.status(),200,"Fixture interactive sign-in failed")
    const response=await c.get(read);assert.equal(response.status(),i===0?200:403)
    if(i===0){const body=await response.json();assert.deepEqual([body.enabled,body.canManage,body.provider],[upstreamFixture,true,"douyin"]);assert.deepEqual(body.accounts,[])}
    if(i===0 && upstreamFixture){
      const action=(kind:string,id?:string,video?:true)=>c.post(api,{data:{clientId,action:kind,id,video}})
      const inspect=async()=>await (await c.get(read)).json()
      const stageIdentity=async(code:string,id?:string,video?:true)=>{
        const start=await action("start",id,video);assert.equal(start.status(),200)
        const link=await start.json(),u=new URL(link.url);assert.equal(u.origin,"https://open.douyin.com")
        assert.equal(u.searchParams.get("scope"),video?"user_info,video.create.bind":"user_info")
        // Do not navigate to the upstream URL: its single-use state is returned via our loopback callback.
        const q=new URLSearchParams({state:u.searchParams.get("state")!,code})
        const cb=await anon.get(page+"?"+q,{maxRedirects:0});assert.equal(cb.status(),303)
        return {id:link.requestId,location:cb.headers().location}
      }
      for(const [ix,key] of ["A","B","C"].entries()){
        const pending=await stageIdentity("fixture-"+key);assert.equal(pending.location,page+"?notice=review")
        const listed=await inspect();assert.equal(listed.accounts.length,ix);assert.equal(listed.pending[0].id,pending.id)
        const ok=await action("confirm",pending.id);assert.equal(ok.status(),200)
      }
      const bound=(await inspect()).accounts;assert.equal(bound.length,3);assert.equal(new Set(bound.map((a:{hint:string})=>a.hint)).size,3)
      const dup=await stageIdentity("fixture-A");assert.equal(dup.location,page+"?notice=closed")
      const hash=(v:string)=>createHash("sha256").update(v).digest("hex")
      const idFor=(code:string)=>bound.find((a:{hint:string})=>a.hint===hash(JSON.stringify([hash("douyin:qa-key"),code])).slice(-8).toUpperCase()).id
      const b=idFor("fixture-B")
      const bad=await stageIdentity("fixture-A",b);assert.equal(bad.location,page+"?notice=closed")
      assert.deepEqual((await inspect()).accounts,bound)
      console.log("Owner: regular cookie sign-in; three distinct same-name fixture identities confirmed on real Next HTTP; duplicate rejected; wrong reauthorization did not overwrite; independent callback held no workbench cookie")
      if(videoFixture){
        const x=await stageIdentity("video-fixture-B",b,true)
        assert.equal(x.location,page+"?notice=review")
        assert.equal((await inspect()).accounts.filter((a:{capability:string})=>a.capability==="video").length,0)
        assert.equal((await action("confirm",x.id)).status(),200)
        assert.deepEqual((await inspect()).accounts.filter((a:{capability:string})=>a.capability==="video").map((a:{id:string})=>a.id),[b])
        const target=api+"/douyin/video?clientId="+clientId,key=randomUUID()
        const payload=(account:string,confirmed="yes")=>({account,requestKey:key,caption:"只提交到 B 的离线内容",visibility:"1",confirmed,
          video:{name:"synthetic.mp4",mimeType:"video/mp4",buffer:Buffer.concat([Buffer.from([0,0,0,16]),Buffer.from("ftypisom"),Buffer.alloc(4)])}})
        assert.equal((await anon.post(target,{multipart:payload(b)})).status(),401)
        assert.equal((await c.post(target,{headers:{origin:"https://not-the-workbench.invalid"},multipart:payload(b)})).status(),403)
        assert.equal((await c.post(target,{multipart:payload(b,"no")})).status(),400)
        assert.equal((await c.post(target,{multipart:payload(idFor("fixture-A"))})).status(),409)
        const accepted=await c.post(target,{multipart:payload(b)});assert.equal(accepted.status(),202,await accepted.text())
        const duplicate=await c.post(target,{multipart:payload(b)});assert.equal(duplicate.status(),202)
        const job=(await accepted.json()).jobId;assert.equal((await duplicate.json()).jobId,job)
        let found
        for(let n=0;n<35;n++){
          found=(await inspect()).jobs.find((x:{id:string})=>x.id===job)
          if(["submitted","blocked","needs_review"].includes(found?.status))break
          await new Promise(r=>setTimeout(r,350))
        }
        assert.equal(found?.status,"submitted",JSON.stringify(found));assert.equal(found.account,b);assert.equal(found.receipt,"submitted-item-B")
        const wire=fs.readFileSync(data("wire.txt"),"utf8").trim().split("\n")
        assert.deepEqual(wire,["/api/douyin/v1/video/upload_video/|B","/api/douyin/v1/video/create_video/|B"])
        console.log("Douyin HTTP: auth/add A-B-C; separate video consent grants B only; unauthorized 401, cross-origin 403, no consent 400, identity-only A 409; idempotent multipart 202; one upload + one create only for B; submitted-item-B.")
      }
    }else{
      const start=await c.post(api,{data:{clientId,action:"start"}});assert.equal(start.status(),i===0?409:403)
      assert.equal("url" in await start.json(),false)
      console.log(i===0 ? "Owner: password sign-in 200, state 200 {enabled:false,canManage:true,accounts:[]}, start 409; legacy executor off" : "Other user: password sign-in 200; cross-customer read 403 and start 403, no authorization URL")
    }
  }
  assert.equal(fs.existsSync(path.join(data("official"),"official-auth","identities.sqlite")),upstreamFixture)
  assert.match(privacy,/^no-referrer$/)
  console.log(upstreamFixture ? "PASS: fixture-only positive HTTP flows; no external network, real credentials or real platform account" : "PASS: no provider app, no pending binding, no real account actions")
}finally{
  for(const s of sessions)await s.dispose()
  if(child && child.exitCode===null && !child.signalCode){const stopped=new Promise<void>(ok=>child?.once("exit",()=>ok()));child.kill("SIGTERM");const timeout=setTimeout(()=>child?.kill("SIGKILL"),3500);await stopped;clearTimeout(timeout)}
  if(tlsProxy){tlsProxy.closeAllConnections();await new Promise<void>(ok=>tlsProxy!.close(()=>ok()))}
  fs.rmSync(dir,{recursive:true,force:true})
  console.log("Loopback service stopped; isolated fixture removed.")
}
