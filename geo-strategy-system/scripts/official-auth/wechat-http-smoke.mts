/** Runs the production build, signed-in sessions and process-restart worker on loopback.
 * Provider transport is synthetic and DNS outside loopback is deliberately disabled.
 */
import assert from "node:assert/strict"
import { spawn,spawnSync } from "node:child_process"
import { randomBytes,createHash,createCipheriv } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { request } from "playwright"

const stage=path.resolve(process.argv[2]||"")
assert.ok(fs.existsSync(path.join(stage,".next","BUILD_ID"))&&!fs.readdirSync(stage).some(n=>n===".env"||/^\.env\.(?!.*example)/.test(n)),"Use an isolated production build")
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"geo-wechat-http-"))
const file=(s:string)=>path.join(dir,s)
const delay=(ms:number)=>new Promise(ok=>setTimeout(ok,ms))
const temp=net.createServer();await new Promise<void>(r=>temp.listen(0,"127.0.0.1",r));const address=temp.address();assert.ok(address&&typeof address==="object")
const port=address.port;await new Promise<void>(r=>temp.close(()=>r()))
const cert=spawnSync("openssl",["req","-x509","-days","1","-nodes","-newkey","rsa:2048","-subj","/CN=127.0.0.1","-keyout",file("local.key"),"-out",file("local.crt")],{stdio:"ignore"})
assert.equal(cert.status,0)
const proxy=https.createServer({key:fs.readFileSync(file("local.key")),cert:fs.readFileSync(file("local.crt"))},(req,res)=>{
  const ordinary=http.request({host:"127.0.0.1",port,path:req.url,method:req.method,headers:{...req.headers,"x-forwarded-proto":"https"}},r=>{res.writeHead(r.statusCode||500,r.headers);r.pipe(res)})
  ordinary.on("error",()=>{res.writeHead(502);res.end()});req.pipe(ordinary)
})
await new Promise<void>(r=>proxy.listen(0,"127.0.0.1",r));const p=proxy.address();assert.ok(p&&typeof p==="object")
const origin="https://127.0.0.1:"+p.port,end="/api/publishing-official/wechat",owner="publisher@fixture.invalid",visitor="visitor@fixture.invalid",clientId="test-client"
const app="wx0123456789abcdef",pass=randomBytes(18).toString("hex")+"!Q"
const aes=Buffer.alloc(32,91),verify="fixture-event-token"
const env:NodeJS.ProcessEnv={NODE_ENV:"production",NEXT_TELEMETRY_DISABLED:"1",PATH:process.env.PATH, HOME:dir,TMPDIR:process.env.TMPDIR, KV_BACKEND:"file",LOCAL_KV_FILE:file("kv.json"),
  PAYMENT_STORE:"file",PAYMENT_FILE:file("payments.json"),WORKSPACE_STORE:"file",WORKSPACE_FILE:file("workspace.json"),WORKSPACE_FILE_PATH:file("workspace.json"),TEAM_STORE:"file",TEAM_FILE:file("teams.json"),DATABASE_URL:"",REDIS_URL:"",TASK_QUEUE_BACKEND:"local",LOCAL_PUBLISHER_DATA_DIR:file("legacy"), PUBLIC_APP_URL:origin, PREMIUM_APP_HOSTS:"127.0.0.1", GEO_LOCAL_PUBLISHING:"0", AUTH_SECRET:randomBytes(32).toString("hex"),
  GEO_OFFICIAL_AUTH_DATA_DIR:file("isolated"), GEO_OFFICIAL_ROLLOUT:'{"wechat":{"mode":"all"}}', GEO_WECHAT_CALLBACK_ORIGIN:origin,
  GEO_WECHAT_COMPONENT_APPID:app,GEO_WECHAT_COMPONENT_SECRET:"fixture-only-component-secret",GEO_WECHAT_WEBHOOK_TOKEN:verify,
  GEO_WECHAT_ENCODING_AES_KEY:aes.toString("base64").slice(0,-1),GEO_OFFICIAL_DELIVERY_KEY_HEX:Buffer.alloc(32,77).toString("hex"),GEO_WECHAT_APPROVED_CATEGORIES:"7,11",GEO_OFFICIAL_WECHAT_WRITES:"1"}
for(const key of ["PENETRATION_HISTORY_FILE","SYSTEM_OUTPUT_FILE","CLIENT_FEEDBACK_AUTOMATION_FILE","CONTENT_PRODUCTION_FILE","PENETRATION_AUTOMATION_FILE","PUBLISHING_PLAN_FILE","AGENT_FILE","DATA_DIR"])env[key]=file(key)
let proc:ReturnType<typeof spawn>|null=null,tail=""
const sessions:Awaited<ReturnType<typeof request.newContext>>[]=[]
function ticket(){
  const ts=String(Math.floor(Date.now()/1000)),nonce="loopback-event"
  const data=Buffer.from("<xml><AppId>"+app+"</AppId><CreateTime>"+ts+"</CreateTime><InfoType>component_verify_ticket</InfoType><ComponentVerifyTicket><![CDATA[fixture-platform-ticket]]></ComponentVerifyTicket></xml>")
  const b=Buffer.alloc(20,12);b.writeUInt32BE(data.length,16)
  const raw=Buffer.concat([b,data,Buffer.from(app)]),pad=32-raw.length%32,box=createCipheriv("aes-256-cbc",aes,aes.subarray(0,16));box.setAutoPadding(false)
  const encrypted=Buffer.concat([box.update(Buffer.concat([raw,Buffer.alloc(pad,pad)])),box.final()]).toString("base64")
  const q=new URLSearchParams({timestamp:ts,nonce,msg_signature:createHash("sha1").update([verify,ts,nonce,encrypted].sort().join("")).digest("hex")})
  return {query:q,body:"<xml><AppId>"+app+"</AppId><Encrypt><![CDATA["+encrypted+"]]></Encrypt></xml>"}
}
async function boot(){
  proc=spawn(process.execPath,[path.join(stage,"node_modules/next/dist/bin/next"),"start","--hostname","127.0.0.1","--port",String(port)],{cwd:stage,env,stdio:["ignore","pipe","pipe"]})
  tail="";[proc.stdout,proc.stderr].forEach(s=>s?.on("data",x=>{tail=(tail+String(x)).slice(-2200)}))
  for(let n=0;n<150;n++){
    try{if((await fetch("http://127.0.0.1:"+port+end+"/callback",{signal:AbortSignal.timeout(1500)})).status===200)return}catch{/* startup */}
    if(proc.exitCode!==null)break;await delay(200)
  }
  throw Error("Loopback startup failed: "+tail)
}
async function stop(){
  const q=proc
  if(q&&q.exitCode===null&&q.signalCode===null){
    const ended=new Promise<void>(ok=>q.once("exit",()=>ok()))
    q.kill("SIGTERM");const timeout=setTimeout(()=>q.kill("SIGKILL"),3500)
    await ended;clearTimeout(timeout)
  }
  proc=null
}
async function logIn(email:string){
  const c=await request.newContext({baseURL:origin,ignoreHTTPSErrors:true,extraHTTPHeaders:{origin},timeout:30_000});sessions.push(c)
  assert.equal((await c.post("/api/auth/sign-in",{data:{email,password:pass}})).status(),200)
  return c
}
try{
  const seed=file("seed.cjs")
  fs.writeFileSync(seed,'(async()=>{const {createUser}=require(process.cwd()+"/src/lib/auth.ts"),{createWorkspaceClient}=require(process.cwd()+"/src/lib/workspace-store.ts");for(const [i,email] of process.env.LOCAL_EMAILS.split(",").entries()){const user=await createUser({email,password:process.env.LOCAL_PASS,name:"Fixture",emailVerifiedAt:new Date().toISOString()});if(i===0)await createWorkspaceClient(user.id,{id:"test-client",name:"Isolated case"})}})().catch(e=>{console.error(e.message);process.exitCode=1})')
  const seedResult=spawnSync(process.execPath,["--conditions=react-server","--import","tsx",seed],{cwd:stage,env:{...env,LOCAL_EMAILS:[owner,visitor].join(","),LOCAL_PASS:pass},encoding:"utf8",timeout:45000})
  assert.equal(seedResult.status,0,seedResult.stderr)
  const mock=file("mock.cjs")
  fs.writeFileSync(mock,`
const dns=require("node:dns"),fs=require("node:fs"),assert=require("node:assert/strict"),lookup=dns.lookup;
dns.lookup=(host,...a)=>{if(!["127.0.0.1","localhost","::1"].includes(host))throw Error("External DNS disabled for this fixture");return lookup.call(dns,host,...a)};
const actual=global.fetch, remote=n=>"wx"+String(n).padStart(16,"0");
global.fetch=async(input,init)=>{
  const req=new Request(input,init),u=new URL(req.url),good=Response.json;
  if(["127.0.0.1","localhost"].includes(u.hostname))return actual(input,init);
  assert.equal(u.origin,"https://api.weixin.qq.com");assert.equal(req.method,"POST");
  const payload=u.pathname.endsWith("/add_material")?null:await req.json();
  if(u.pathname.endsWith("api_component_token")){assert.equal(payload.component_verify_ticket,"fixture-platform-ticket");return good({component_access_token:"component-fixture",expires_in:7200})}
  if(u.pathname.endsWith("api_create_preauthcode"))return good({pre_auth_code:"fixture-preauth",expires_in:600});
  if(u.pathname.endsWith("api_query_auth")){
    const n=Number(payload.authorization_code.split("-").at(-1));assert.ok([1,2,3].includes(n));
    return good({authorization_info:{authorizer_appid:remote(n),authorizer_access_token:"fixture-access-"+n,expires_in:7200,authorizer_refresh_token:"fixture-refresh-"+n,func_info:[{funcscope_category:{id:7}},{funcscope_category:{id:11}}]}})
  }
  if(u.pathname.endsWith("api_get_authorizer_info"))return good({authorizer_info:{service_type_info:{id:2},nick_name:"同名公众号"},authorization_info:{authorizer_appid:payload.authorizer_appid,func_info:[{funcscope_category:{id:7}},{funcscope_category:{id:11}}]}});
  const token=u.searchParams.get("access_token");assert.equal(token,"fixture-access-2");
  fs.appendFileSync(process.env.FIXTURE_RECEIPT_LOG,u.pathname+"|B\\n");
  if(u.pathname.endsWith("/add_material")){const f=await req.formData();assert.ok(f.get("media") instanceof Blob);return good({media_id:"cover-B"})}
  if(u.pathname.endsWith("/draft/add")){assert.equal(payload.articles[0].thumb_media_id,"cover-B");return good({media_id:"draft-B"})}
  if(u.pathname.endsWith("/freepublish/submit")){assert.equal(payload.media_id,"draft-B");return good({errcode:0,publish_id:"official-loopback-B"})}
  if(u.pathname.endsWith("/freepublish/get")){assert.equal(payload.publish_id,"official-loopback-B");return good({publish_id:"official-loopback-B",publish_status:0,article_id:"fixture-article-B"})}
  throw Error("Unhandled fixture transport");
}`,{mode:0o600})
  env.NODE_OPTIONS="--require="+JSON.stringify(mock);env.FIXTURE_RECEIPT_LOG=file("wire.txt")
  await boot()
  const anon=await request.newContext({baseURL:origin,ignoreHTTPSErrors:true});sessions.push(anon)
  const page=await anon.get(end+"/callback");assert.equal(page.status(),200);assert.equal(page.headers()["referrer-policy"],"no-referrer")
  const callback=await anon.get(end+"/callback?state=bad&auth_code=bad",{maxRedirects:0});assert.equal(callback.status(),303);assert.equal(callback.headers().location,end+"/callback?notice=closed")
  assert.equal((await anon.get(end+"?clientId="+clientId)).status(),401)
  const push=ticket()
  const event=await anon.post(end+"/events?"+push.query,{data:push.body,headers:{"content-type":"text/xml"}})
  assert.equal(event.status(),200,await event.text())
  const c=await logIn(owner), other=await logIn(visitor)
  assert.equal((await other.get(end+"?clientId="+clientId)).status(),403)
  const send=(p:Record<string,unknown>,who=c)=>who.post(end,{data:{...p,clientId}})
  const ids:string[]=[]
  for(const n of [1,2,3]){
    const r=await send({action:"start"});assert.equal(r.status(),200)
    const row=await r.json(),w=new URL(row.url)
    assert.equal(w.origin,"https://mp.weixin.qq.com")
    const target=new URL(w.searchParams.get("redirect_uri")!);target.searchParams.set("auth_code","fixture-code-"+n)
    const complete=await anon.get(target.href,{maxRedirects:0})
    assert.equal(complete.status(),303);assert.equal(complete.headers().location,end+"/callback?notice=review")
    const confirmed=await send({action:"confirm",id:row.requestId});assert.equal(confirmed.status(),200)
    ids.push((await confirmed.json()).id)
  }
  assert.equal(new Set(ids).size,3)
  const sharp=(await import("sharp")).default
  const cover=await sharp({create:{width:3,height:3,channels:3,background:"#2a709e"}}).png().toBuffer()
  const job={action:"enqueue",mode:"publish",id:ids[1],key:crypto.randomUUID(),at:Date.now()+9000,confirmed:true,content:{title:"离线 HTTP 稿",body:"只发给 B",cover:{mime:"image/png",data:cover.toString("base64")}}}
  assert.equal((await send(job,other)).status(),403)
  const accepted=await send(job);assert.equal(accepted.status(),202,await accepted.text())
  const repeated=await send(job);assert.equal((await accepted.json()).jobId,(await repeated.json()).jobId)
  assert.equal(fs.existsSync(file("wire.txt")),false)
  await c.dispose();sessions.splice(sessions.indexOf(c),1)
  await stop();await boot()
  const fresh=await logIn(owner)
  let state
  for(let i=0;i<55;i++){
    const data=await (await fresh.get(end+"?clientId="+clientId)).json()
    state=data.jobs?.[0]
    if(state?.status==="published")break
    await delay(900)
  }
  assert.equal(state?.status,"published",JSON.stringify(state))
  assert.equal(state?.account,ids[1]);assert.equal(state?.receipt,"fixture-article-B")
  const wire=fs.readFileSync(file("wire.txt"),"utf8").trim().split("\n")
  assert.equal(wire.filter(v=>v.includes("/submit|")).length,1);assert.ok(wire.every(v=>v.endsWith("|B")))
  console.log("Production build:",fs.readFileSync(path.join(stage,".next","BUILD_ID"),"utf8").trim())
  console.log("HTTP 401/403 protected; signed ticket 200; anonymous official callback 303 + no-referrer; A/B/C separately confirmed.")
  console.log("Only B queued (duplicate key idempotent). Closed signed-in client and restarted Next before scheduled dispatch.")
  console.log("Actual outbox transport on fixture:",wire.join(", "),"; final receipt fixture-article-B; writes to A/C = 0.")
  console.log("Isolated protocol stand-in only; no real media accounts, authorization or publication.")
}finally{
  for(const c of sessions)await c.dispose()
  await stop()
  proxy.closeAllConnections();await new Promise<void>(r=>proxy.close(()=>r()))
  fs.rmSync(dir,{recursive:true,force:true})
}
