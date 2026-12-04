// bash scripts/test-premium-journey.sh --cards. All state belongs to that disposable run.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { execFile, spawn, type ChildProcess } from "node:child_process"
import { appendFileSync, closeSync, existsSync, openSync, readdirSync, readFileSync, writeFileSync, unlinkSync } from "node:fs"
import { homedir } from "node:os"
import { createServer } from "node:net"
import { once } from "node:events"
import { promisify } from "node:util"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { Pool } from "pg"
import sharp from "sharp"
import JSZip from "jszip"
import { chromium } from "playwright"

assert.match(path.basename(process.cwd()),/^geo-premium-journey\./)
assert.ok(!existsSync(".env.local")&&!existsSync(".data"))
for(const k of ["DATABASE_URL","REDIS_URL"])assert.equal(new URL(process.env[k]!).hostname,"127.0.0.1")
assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/geo_premium_journey")
const evidence=process.env.PREMIUM_FIXTURE_EVIDENCE!, db=new Pool({connectionString:process.env.DATABASE_URL})
const probe=createServer();probe.listen(0,"127.0.0.1");await once(probe,"listening");const addr=probe.address();assert.ok(addr&&typeof addr==="object");const port=addr.port
await new Promise<void>(res=>probe.close(()=>res()))
const origin="http://127.0.0.1:"+port, pass="EmployeeFixture-9833"
// Keep the fixture's HTTP sockets responsive while rendering audio and slides.
const runFile=promisify(execFile)
let next:ChildProcess|undefined
async function until<T>(f:()=>Promise<T|false>,timeout=100000):Promise<T> {const end=Date.now()+timeout;while(Date.now()<end){const x=await f();if(x!==false)return x;await delay(200)}throw Error("fixture condition timed out")}
async function http(route:string,init:RequestInit={},statuses=[200]) {const res=await fetch(origin+route,{...init,redirect:"manual",signal:AbortSignal.timeout(150_000)})
  .catch(cause=>{throw new Error(`${init.method||"GET"} ${route}: local fixture HTTP transport failed`,{cause})})
  if(!statuses.includes(res.status))throw Error(`${init.method||"GET"} ${route}: HTTP ${res.status}: ${(await res.text()).slice(0,550)}`);return res}
const json=(cookie:string,body:unknown,method="POST")=>({method,headers:{cookie,"Content-Type":"application/json"},body:JSON.stringify(body)})
const get=(cookie:string)=>({headers:{cookie}})
function wav(seconds:number,rate=8000) {
  const pcm=Buffer.alloc(Math.round(seconds*rate)*2),h=Buffer.alloc(44)
  if(seconds<=3)for(let i=0;i<pcm.length/2;i++)pcm.writeInt16LE(Math.round(Math.sin(i*2*Math.PI*440/rate)*1000),2*i)
  h.write("RIFF");h.writeUInt32LE(36+pcm.length,4);h.write("WAVEfmt ",8);h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);
  h.writeUInt32LE(rate,24);h.writeUInt32LE(rate*2,28);h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);h.write("data",36);h.writeUInt32LE(pcm.length,40);return Buffer.concat([h,pcm])
}
const modelLog=()=>readFileSync("card-provider.jsonl","utf8").trim().split("\n").map(x=>JSON.parse(x))
function fixturePdf() {
  const body="BT /F1 18 Tf 45 600 Td (Fixture product quote) Tj ET\n"
  const objs=["<< /Type /Catalog /Pages 2 0 R >>","<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    "<< /Length "+body.length+" >>\nstream\n"+body+"endstream","<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
  let pdf="%PDF-1.4\n";const offsets=["0000000000 65535 f "]
  objs.forEach((o,i)=>{offsets.push(String(pdf.length).padStart(10,"0")+" 00000 n ");pdf+=(i+1)+" 0 obj\n"+o+"\nendobj\n"})
  const xref=pdf.length;return Buffer.from(pdf+"xref\n0 6\n"+offsets.join("\n")+"\ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n"+xref+"\n%%EOF\n")
}
async function test(){
  const {createUser}=await import("../../src/lib/auth"),{createWorkspaceClient}=await import("../../src/lib/workspace-store")
  const {activatePremiumSubscription,getPremiumSubscription,reservePremiumOperation,releasePremiumOperation}=await import("../../src/lib/premium/store")
  const {runEmployeeMaintenance}=await import("../../src/lib/premium-card/maintenance")
  const {listPremiumLeads}=await import("../../src/lib/premium-site/leads")
  const owner=await createUser({email:"card-owner@fixture.invalid",password:pass})
  const other=await createUser({email:"card-other@fixture.invalid",password:pass})
  const managed=await createUser({email:"card-guest@fixture.invalid",password:pass,managedByUserId:owner.id})
  const scope={ownerUserId:owner.id,clientId:"card-fixture"},fact="甲款探针的标准外壳厚度为七毫米。", secret="SECRET-INTERNAL-9D3"
  await createWorkspaceClient(owner.id,{id:scope.clientId,name:"测试探针",knowledgeBase:{assets:[
    {id:"probe",title:"甲款探针的标准外壳",content:fact},{id:"secret",title:"内部留档",content:secret}
  ].map(x=>({...x,kind:"product",status:"verified",evidenceLevel:"primary"}))}})
  await createWorkspaceClient(other.id,{id:scope.clientId,name:"隔离的其他品牌"})
  await activatePremiumSubscription({scope,contractRef:"EMPLOYEE-FIXTURE",paymentReference:"SYNTHETIC",termsVersion:"signed-9300",paidCents:930000,verifiedByUserId:"fixture-operator"})
  const audio=wav(2.5);writeFileSync("short.wav",audio);writeFileSync("card-provider.jsonl","")
  const log=openSync("fixture-next.log","a")
  next=spawn(process.execPath,["node_modules/next/dist/bin/next","dev","--webpack","-H","127.0.0.1","-p",String(port)],{detached:true,stdio:["ignore",log,log],env:{...process.env,
    NODE_ENV:"development",NODE_OPTIONS:"--require "+JSON.stringify(path.resolve("scripts/test-premium-cards/provider.cjs")),PREMIUM_SPEECH_API_KEY:"synthetic-only",PREMIUM_SPEECH_BASE_URL:"https://speech.fixture.invalid/v1",PREMIUM_BRAND_STORAGE_BYTES:"100000000"}});closeSync(log)
  await until(async()=>{try{return (await fetch(origin+"/api/desktop/health")).ok}catch{return false}},150000)
  const login=async(email:string)=>(await http("/api/auth/sign-in",json("",{email,password:pass}))).headers.getSetCookie()[0].split(";")[0]
  const [own,foreign,restricted]=await Promise.all([owner.email,other.email,managed.email].map(login))
  const base="/api/account/premium/"+scope.clientId+"/cards"
  await http(base,{},[401]);await http(base,get(foreign),[403]);await http(base,get(restricted),[403])
  const view=async()=>(await http(base,get(own))).json()
  const unfinished=[randomUUID(),randomUUID(),randomUUID()].map(x=>x.replaceAll("-","")),piece=Buffer.from("staged-part")
  for(const id of unfinished.slice(0,2))await http(base+"/parts/"+id+"/0",{method:"PUT",headers:{cookie:own},body:piece})
  await http(base+"/parts/"+unfinished[0]+"/0",{method:"PUT",headers:{cookie:own},body:piece})
  await http(base+"/parts/"+unfinished[0]+"/0",{method:"PUT",headers:{cookie:own},body:Buffer.from("changed")},[409])
  await http(base+"/parts/"+unfinished[2]+"/0",{method:"PUT",headers:{cookie:own},body:piece},[429])
  await http(base+"/parts/"+unfinished[0],{method:"DELETE",headers:{cookie:foreign}},[403])
  await http(base+"/parts/"+unfinished[0],{method:"DELETE",headers:{cookie:own}})
  await http(base+"/parts/"+unfinished[2]+"/0",{method:"PUT",headers:{cookie:own},body:piece})
  await db.query("UPDATE geo_employee_upload_part SET created_at=now()-interval '25 hours'")
  await runEmployeeMaintenance()
  assert.equal((await db.query("SELECT count(*)::int AS n FROM geo_employee_upload_part")).rows[0].n,0)
  console.log("PASS staging is capped at two unfinished uploads, duplicate/changed chunks checked, only owner may cancel, worker purges expired chunks without a completion request")
  const upload=async(kind:string,title:string,b:Uint8Array)=>{
    const uploadId=randomUUID().replaceAll("-",""),chunk=4*1024*1024
    for(let from=0,n=0;from<b.length;from+=chunk,n++)await http(base+"/parts/"+uploadId+"/"+n,{method:"PUT",headers:{cookie:own},body:new Uint8Array(b.subarray(from,from+chunk))})
    return (await (await http(base+"/files",json(own,{uploadId,kind,title,size:b.length}))).json()).id as string}
  const pdf=fixturePdf()
  const quote=await upload("quote","标准产品报价单",pdf)
  const img=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300"><defs><linearGradient id="g"><stop stop-color="#193c44"/><stop offset=".5" stop-color="#d2c571"/><stop offset="1" stop-color="#3b7a69"/></linearGradient></defs><rect width="600" height="300" fill="url(#g)"/></svg>')).png().toBuffer()
  const poster=await upload("poster","产品卡",img),pano=await upload("panorama","全景展示",img)
  await runFile("ffmpeg",["-v","error","-f","lavfi","-i","testsrc2=size=320x180:duration=2","-c:v","libx264","-pix_fmt","yuv420p","-movflags","+faststart","fixture.mp4"])
  const video=await upload("video","探针短视频",readFileSync("fixture.mp4")),guide=await upload("pdf","公开手册",pdf)
  // 65 minutes and 62.4 MB: exceeds the ingress's 32 MB single-request limit.
  const recording=await upload("recording","65分钟隔离录音",wav(3900))
  const usageBefore=(await view()).storage.used
  await assert.rejects(upload("pdf","超空间的资料",Buffer.concat([pdf,Buffer.alloc(38_000_000,32),Buffer.from("\n%%EOF\n")])),/HTTP 507/)
  assert.equal((await view()).storage.used,usageBefore)
  for(const pending of(await view()).uploads)await http(base+"/parts/"+pending.id,{method:"DELETE",headers:{cookie:own}})
  const disposal=await upload("pdf","可删除原始资料",pdf)
  await http(base+"/files/"+disposal,{method:"DELETE",headers:{cookie:foreign}},[403])
  await http(base+"/files/"+disposal,{method:"DELETE",headers:{cookie:own}})
  assert.equal((await view()).storage.used,usageBefore)
  await runFile("ffmpeg",["-v","error","-f","lavfi","-i","anullsrc=r=8000:cl=mono","-t","7201","-c:a","libmp3lame","-b:a","8k","overlong.mp3"])
  await assert.rejects(upload("recording","超长录音",readFileSync("overlong.mp3")),/HTTP 422.*120 分钟/)
  for(const pending of(await view()).uploads)await http(base+"/parts/"+pending.id,{method:"DELETE",headers:{cookie:own}})
  await db.query("UPDATE geo_employee_file SET seconds=7201 WHERE id=$1",[recording])
  await http(base+"/jobs",json(own,{requestId:"too-long-meeting",kind:"meeting",title:"超长旧录音",recordingId:recording,confirmCredits:100}),[422])
  assert.equal((await getPremiumSubscription(scope))!.balances.credits.held,0)
  await db.query("UPDATE geo_employee_file SET seconds=3900 WHERE id=$1",[recording])
  const initial=await view(),v=initial.sources.find((x:{assetId:string})=>x.assetId==="probe")
  assert.equal(initial.files.find((f:{id:string})=>f.id===recording).seconds,3900)
  const config={id:null,revision:0,name:"测试员工",role:"产品顾问",contact:"fixture 业务台",greeting:"欢迎咨询探针资料",enabled:true,sources:[{assetId:v.assetId,version:v.version}],files:[quote,poster,pano,video,guide]}
  await http(base,json(own,{...config,files:[recording]},"PUT"),[400])
  const {id}=await (await http(base,json(own,config,"PUT"))).json(),pub="/api/premium-card/"+id
  const guest=(await http(pub)).headers.getSetCookie()[0].split(";")[0],secondGuest=(await http(pub)).headers.getSetCookie()[0].split(";")[0]
  const peer=(await (await http(base,json(own,{...config,name:"同品牌另一员工",sources:[],files:[]},"PUT"))).json()).id
  const peerPath="/api/premium-card/"+peer,peerVisitor=(await http(peerPath)).headers.getSetCookie()[0].split(";")[0]
  assert.equal((await (await http(peerPath+"/text/card-peer-no-info",json(peerVisitor,{question:"甲款探针的标准外壳是什么？"}))).json()).status,"handoff")
  await http(peerPath+"/files/"+quote,{},[404])
  const textId="card-text-receipt",voiceId="card-voice-receipt",balance=async()=>(await getPremiumSubscription(scope))!.balances.credits
  await http(pub+"/files/"+recording,{},[404]);await http(base+"/files/"+recording,get(foreign),[403])
  const partial=await http(pub+"/files/"+video,{headers:{range:"bytes=0-11"}},[206]);assert.match(partial.headers.get("content-range")! ,/^bytes 0-11\//);assert.equal((await partial.arrayBuffer()).byteLength,12)
  const answer=await (await http(pub+"/text/"+textId,json(guest,{question:"甲款探针的标准外壳是什么？"}))).json();assert.equal(answer.text,fact);assert.ok(!JSON.stringify(modelLog()).includes(secret))
  const speak=(key:string,b:Buffer=audio)=>(http(pub+"/voice/"+key,{method:"POST",headers:{cookie:guest},body:new Uint8Array(b)}))
  const spoken=await (await speak(voiceId)).json();assert.ok(spoken.audio&&spoken.files[0].id===quote)
  const receipt=await (await http(pub+"/receipts/"+voiceId,get(guest))).json();assert.deepEqual(receipt,spoken)
  await http(pub+"/receipts/"+voiceId,get(secondGuest),[404])
  const actual=Buffer.from(await (await http(pub+"/receipts/"+voiceId+"/audio",get(guest))).arrayBuffer());assert.equal(actual.subarray(0,4).toString(),"RIFF")
  await speak(voiceId);assert.equal((await balance()).spent,2)
  await http(pub+"/voice/oversize-recording",{method:"POST",headers:{cookie:guest},body:new Uint8Array(wav(31))},[422])
  writeFileSync("card-tts-failure","1");assert.equal((await (await speak("card-fail-speech")).json()).status,"handoff");unlinkSync("card-tts-failure")
  assert.equal((await balance()).spent,2);assert.equal((await balance()).held,0)
  await http(pub+"/message",json(guest,{contact:"fixture-customer",message:"请协助核对标签"}))
  assert.ok((await listPremiumLeads(scope,1)).some(l=>l.source==="card"&&l.contact==="fixture-customer"))
  console.log("PASS employee-scoped answers, public file ranges, ASR + checked WAV + 1-point atomic voice receipt; TTS failure refunds, private sources/recordings and another visitor denied")
  const office=(data:unknown,expect=[202])=>http(base+"/jobs",json(own,data),expect)
  const ppt={requestId:"slides-original-id",kind:"presentation",title:"探针验收说明",brief:"按库存批次逐项核验探针标签。",confirmCredits:100}
  await office({...ppt,confirmCredits:0},[400])
  await db.query(`CREATE SEQUENCE fixture_card_settlement_attempt;
    CREATE FUNCTION fixture_card_fail_settle() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN
      IF NEW.action='employee_presentation' AND NEW.status='settled' THEN PERFORM nextval('fixture_card_settlement_attempt'); RAISE EXCEPTION 'synthetic commit failure'; END IF; RETURN NEW; END$$;
    CREATE TRIGGER fixture_card_abort BEFORE UPDATE ON geo_premium_operations FOR EACH ROW EXECUTE FUNCTION fixture_card_fail_settle();`)
  await office(ppt)
  await until(async()=>(await db.query("SELECT is_called FROM fixture_card_settlement_attempt")).rows[0].is_called)
  assert.equal((await balance()).held,100);assert.equal((await balance()).spent,2);assert.equal((await view()).files.filter((f:{kind:string})=>f.kind==="ppt").length,0)
  await db.query(`DROP TRIGGER fixture_card_abort ON geo_premium_operations;
    UPDATE geo_employee_run SET lease_until=now()-interval '1 second' WHERE input->>'kind'='presentation'`)
  await http(base+"/jobs/"+ppt.requestId,{method:"POST",headers:{cookie:own}},[202])
  async function result(requestId:string) {return until(async()=>{const j=await (await http(base+"/jobs/"+requestId,get(own))).json();assert.notEqual(j.status,"released",JSON.stringify(j));return j.status==="settled"?j:false},180_000)}
  const delivered=await result(ppt.requestId), pptPath=path.join(evidence,"employee.pptx")
  const pptBuf=Buffer.from(await (await http(base+"/files/"+delivered.fileId,get(own))).arrayBuffer());writeFileSync(pptPath,pptBuf)
  const zipped=await JSZip.loadAsync(pptBuf,{checkCRC32:true});assert.ok((await zipped.file("ppt/slides/slide1.xml")!.async("text")).includes(ppt.brief))
  const fontDirs=[path.join(homedir(),"Library/Fonts"),"/System/Library/Fonts","/Library/Fonts","/usr/share/fonts","/usr/local/share/fonts"].filter(existsSync)
  const xml=(s:string)=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")
  const fontConfig=path.resolve("fixture-fonts.conf")
  writeFileSync(fontConfig,'<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig>'+fontDirs.map(d=>"<dir>"+xml(d)+"</dir>").join("")+
    "<cachedir>"+xml(path.resolve("fixture-font-cache"))+"</cachedir><alias><family>Microsoft YaHei</family><prefer><family>Noto Sans CJK SC</family></prefer></alias></fontconfig>")
  await runFile("soffice",["--headless","--convert-to","pdf","--outdir",evidence,pptPath],{timeout:60000,env:{...process.env,FONTCONFIG_FILE:fontConfig}})
  assert.ok(readFileSync(path.join(evidence,"employee.pdf")).subarray(0,4).equals(Buffer.from("%PDF")))
  await runFile("pdftoppm",["-scale-to","1400","-png",path.join(evidence,"employee.pdf"),path.join(evidence,"slide")],{timeout:30000})
  await http(base+"/files/"+delivered.fileId,{method:"DELETE",headers:{cookie:own}},[409])
  assert.equal(modelLog().filter(c=>c.type==="slides").length,1);await office(ppt,[200]);await http(pub+"/files/"+delivered.fileId,{},[404])
  const meeting={requestId:"meeting-original-id",kind:"meeting",title:"隔离演练会议",recordingId:recording,confirmCredits:100}
  await Promise.all([office(meeting),office(meeting,[202,200])]);const finished=await result(meeting.requestId)
  const recap=await (await http(base+"/files/"+finished.fileId,get(own))).text();assert.match(recap,/逐字稿/);assert.match(recap,/李工/);assert.match(recap,/60 分钟起/);writeFileSync(path.join(evidence,"meeting.txt"),recap)
  assert.equal(modelLog().filter(c=>c.type==="asr"&&c.value>100000).length,7);assert.equal((await balance()).spent,202);assert.equal((await balance()).held,0)
  console.log("PASS PPT checkpoint survives aborted settlement, reopened two editable slides via LibreOffice PDF conversion; 65-minute recording 62.4 MB upload in chunks, seven transcript segments/one 100-point recap; retries free")
  // Confirm the generated private PPT becomes downloadable only after employee-specific approval.
  await http(base,json(own,{...config,id,revision:1,files:[...config.files,delivered.fileId]},"PUT"))
  const pptPush=await (await http(pub+"/text/card-send-ppt",json(guest,{question:"请发 PPT"}))).json();assert.equal(pptPush.files[0].id,delivered.fileId);assert.equal((await balance()).spent,203)
  const fileBody=await (await http(pub+"/files/"+delivered.fileId)).arrayBuffer();assert.ok(Buffer.from(fileBody).equals(pptBuf))
  const publicPage=await http("/premium-card/"+id);assert.match(publicPage.headers.get("permissions-policy")||"",/microphone=\(self\)/)
  const managerPage=await http("/account/premium/cards/"+scope.clientId,get(own));assert.match(managerPage.headers.get("permissions-policy")||"",/microphone=\(self\)/)
  const cache=path.join(homedir(),process.platform==="darwin"?"Library/Caches/ms-playwright":".cache/ms-playwright")
  const cachedShell=existsSync(cache)?readdirSync(cache).filter(x=>/^chromium_headless_shell-\d+$/.test(x)).sort().reverse()
    .map(x=>path.join(cache,x,process.platform==="darwin"?"chrome-headless-shell-mac-"+(process.arch==="arm64"?"arm64":"x64"):"chrome-headless-shell-linux64","chrome-headless-shell")).find(existsSync):undefined
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||cachedShell,
    args:["--no-sandbox","--use-fake-device-for-media-stream","--use-fake-ui-for-media-stream","--enable-unsafe-swiftshader","--autoplay-policy=no-user-gesture-required"]})
  try {
    const p=await browser.newPage({viewport:{width:1120,height:850}});await p.context().grantPermissions(["microphone"],{origin})
    p.on("console",m=>{if(["error","warning"].includes(m.type()))appendFileSync(path.join(evidence,"browser-console.log"),m.text()+"\n")})
    p.on("pageerror",e=>appendFileSync(path.join(evidence,"browser-console.log"),e.stack+"\n"))
    await p.route("**/*",r=>r.request().url().startsWith(origin)||r.request().url().startsWith("data:")?r.continue():r.abort())
    await p.goto(origin+"/premium-card/"+id)
    await p.getByRole("button",{name:"开始录音"}).click();await p.getByText("正在录音…").waitFor();await delay(650)
    await p.getByRole("button",{name:"结束录音"}).click();await p.getByRole("button",{name:/发送语音/}).click()
    await p.locator("audio[controls]").waitFor();await p.waitForFunction(()=>{const a=document.querySelector("audio");return a&&a.readyState>=2&&a.duration>0})
    let reloaded=await p.reload({waitUntil:"networkidle"})
    // Dev webpack briefly replaces its manifest while compiling newly visited routes.
    // Retry only that known dev response; application errors remain test failures.
    if(reloaded?.status()===500&&(await reloaded.text()).includes("Manifest file is empty")) {
      appendFileSync(path.join(evidence,"browser-console.log"),"Retried Next dev's empty-manifest reload once.\n")
      reloaded=await p.reload({waitUntil:"networkidle"})
    }
    assert.equal(reloaded?.status(),200)
    await p.locator("audio[controls]").waitFor();assert.equal((await balance()).spent,204)
    await p.locator("video").scrollIntoViewIfNeeded()
    await p.waitForFunction(()=>Array.from(document.querySelectorAll("video,audio")).every(a=>{const e=a as HTMLMediaElement;return e.readyState>=2&&Number.isFinite(e.duration)&&e.duration>0}))
    await p.evaluate(async()=>{for(const element of document.querySelectorAll("video,audio"))await(element as HTMLMediaElement).play()})
    await p.waitForFunction(()=>Array.from(document.querySelectorAll("video,audio")).every(a=>(a as HTMLMediaElement).currentTime>1.1))
    await p.evaluate(()=>{for(const element of document.querySelectorAll("video,audio"))(element as HTMLMediaElement).pause()})
    const playback=await p.locator("video,audio").evaluateAll(els=>els.map(e=>({kind:e.tagName,duration:(e as HTMLMediaElement).duration,currentTime:(e as HTMLMediaElement).currentTime})))
    writeFileSync(path.join(evidence,"browser-playback.json"),JSON.stringify(playback,null,2))
    await p.getByText("预览 PDF",{exact:true}).first().click()
    await p.locator('canvas[data-pdf-page="1"]').waitFor()
    const pdfUrl=await p.locator("canvas[data-pdf-source]").first().getAttribute("data-pdf-source");assert.ok(pdfUrl)
    const pdfPage=await p.request.get(origin+pdfUrl);assert.ok((await pdfPage.body()).subarray(0,5).equals(Buffer.from("%PDF-")))
    await p.locator("canvas[aria-label*='全景展示']").waitFor()
    await p.getByRole("heading",{name:config.name}).waitFor();await p.getByRole("textbox",{name:"联系方式"}).fill("browser-fixture");await p.getByRole("textbox",{name:"留言内容"}).fill("请联系我")
    await p.getByRole("button",{name:"提交留言"}).click();await p.getByRole("button",{name:"留言已送达"}).waitFor()
    await p.screenshot({path:path.join(evidence,"card.png"),fullPage:true})
    await p.context().addCookies([{name:"geo_session",value:own.split("=").slice(1).join("="),url:origin}])
    const desk="/account/premium/cards/"+scope.clientId
    await p.goto(origin+desk+"?tool=cards")
    await p.locator("#employee-cards").getByRole("heading",{name:"员工名片",exact:true}).waitFor()
    await p.getByRole("textbox",{name:"员工姓名",exact:true}).waitFor()
    await p.getByRole("button",{name:"保存名片设置",exact:true}).waitFor()
    assert.equal(await p.locator("#employee-office").count(),0)
    await p.screenshot({path:path.join(evidence,"employee-cards.png"),fullPage:true})
    await p.getByRole("navigation",{name:"办公工具"}).getByRole("link",{name:"会议纪要",exact:true}).click()
    await p.waitForURL(origin+desk+"?tool=meeting")
    await p.getByRole("heading",{name:"生成会议纪要",exact:true}).waitFor()
    await p.getByRole("link",{name:"查看逐字稿和纪要",exact:true}).waitFor()
    await p.getByRole("textbox",{name:"会议名称",exact:true}).fill("浏览器上传自动选中录音")
    await p.getByLabel("选择会议录音",{exact:true}).setInputFiles({name:"browser-meeting.wav",mimeType:"audio/wav",buffer:audio})
    await p.getByRole("button",{name:"上传并选中录音",exact:true}).click()
    await p.getByText("录音已上传并选中，可继续生成会议纪要。",{exact:true}).waitFor()
    const selectedRecording=await p.getByRole("combobox",{name:"使用录音",exact:true}).inputValue()
    assert.ok((await view()).files.some((f:{id:string;title:string;kind:string})=>f.id===selectedRecording&&f.kind==="recording"&&f.title==="浏览器上传自动选中录音"))
    assert.equal(await p.getByRole("textbox",{name:"纪要标题",exact:true}).inputValue(),"浏览器上传自动选中录音")
    assert.equal(await p.getByRole("button",{name:"生成会议纪要 · 100 积分",exact:true}).isEnabled(),false)
    await p.getByRole("checkbox",{name:/已取得录音同意/}).check()
    assert.equal(await p.getByRole("button",{name:"生成会议纪要 · 100 积分",exact:true}).isEnabled(),true)
    await p.screenshot({path:path.join(evidence,"employee-meeting.png"),fullPage:true})
    await p.getByRole("navigation",{name:"办公工具"}).getByRole("link",{name:"PPT 制作",exact:true}).click()
    await p.waitForURL(origin+desk+"?tool=ppt")
    await p.getByRole("heading",{name:"制作可编辑 PPTX",exact:true}).waitFor()
    await p.getByRole("link",{name:"下载 PPTX",exact:true}).waitFor()
    await p.getByRole("textbox",{name:"PPT 标题",exact:true}).fill("拆分后 PPT 入口验收")
    await p.getByRole("textbox",{name:"演示简报",exact:true}).fill(ppt.brief)
    assert.equal(await p.getByRole("button",{name:"生成可编辑 PPTX · 100 积分",exact:true}).isEnabled(),false)
    await p.getByRole("checkbox",{name:/确认生成本份 PPT/}).check()
    assert.equal(await p.getByRole("button",{name:"生成可编辑 PPTX · 100 积分",exact:true}).isEnabled(),true)
    assert.equal((await balance()).spent,204)
    await p.screenshot({path:path.join(evidence,"employee-ppt.png"),fullPage:true})
    console.log("PASS cards/meeting/ppt query entries retain their controls and deliveries; real browser audio upload automatically selects recording/title; paid actions require explicit consent, navigation/upload cost zero")
  } finally {await browser.close()}
  let localSpeech:null|{recognizedReply:string;seconds:number}=null
  if (process.env.PREMIUM_TEST_ASR_PYTHON || process.env.PREMIUM_TEST_ASR_MODEL) {
    assert.ok(process.env.PREMIUM_TEST_ASR_PYTHON&&process.env.PREMIUM_TEST_ASR_MODEL,"both local model directory and python runtime are required")
    const log=openSync("fixture-offline-speech.log","a"), server=spawn(process.env.PREMIUM_TEST_ASR_PYTHON,["scripts/test-premium-cards/offline_speech.py",
      "--model",process.env.PREMIUM_TEST_ASR_MODEL,"--port-file","card-local-speech-port"],{env:{...process.env,HF_HUB_OFFLINE:"1"},stdio:["ignore",log,log]});closeSync(log)
    try {
      await until(async()=>{if(server.exitCode!=null)throw Error(readFileSync("fixture-offline-speech.log","utf8"));return existsSync("card-local-speech-port")},120000)
      await runFile("say",["-v","Tingting","-o","card-spoken.aiff","请给我产品报价单。"],{timeout:20000})
      await runFile("ffmpeg",["-nostdin","-v","error","-i","card-spoken.aiff","-ar","16000","-ac","1","card-spoken.wav"])
      writeFileSync("card-local-speech-active","1")
      const localGuest=(await http(pub)).headers.getSetCookie()[0].split(";")[0]
      const key="card-genuine-local-voice",voice=await (await http(pub+"/voice/"+key,{method:"POST",headers:{cookie:localGuest},body:new Uint8Array(readFileSync("card-spoken.wav"))})).json()
      assert.equal(voice.status,"answered");assert.ok(voice.audio&&voice.files.some((f:{id:string})=>f.id===quote))
      const out=Buffer.from(await (await http(pub+"/receipts/"+key+"/audio",get(localGuest))).arrayBuffer())
      writeFileSync(path.join(evidence,"offline-question.wav"),readFileSync("card-spoken.wav"));writeFileSync(path.join(evidence,"offline-answer.wav"),out)
      const verify=new FormData();verify.append("file",new Blob([new Uint8Array(out)],{type:"audio/wav"}),"reply.wav")
      const rr=await fetch("http://127.0.0.1:"+readFileSync("card-local-speech-port","utf8")+"/v1/audio/transcriptions",{method:"POST",headers:{Authorization:"Bearer synthetic-only"},body:verify})
      const recognizedReply=(await rr.json()).text as string;assert.match(recognizedReply,/报.?价|報.?價/)
      localSpeech={recognizedReply,seconds:(out.length-44)/32000}
      assert.equal((await balance()).spent,205);console.log("PASS real local ASR recognized a Chinese speech request, sent the selected quote, and transcribed the delivered spoken answer:",recognizedReply)
    } finally {if(existsSync("card-local-speech-active"))unlinkSync("card-local-speech-active");server.kill()}
  }
  // Both public modes consume the same per-brand budget and concurrency pool.
  const budgetGuest=(await http(pub)).headers.getSetCookie()[0].split(";")[0]
  const usage=(await db.query("SELECT count(*)::int AS n FROM geo_premium_operations WHERE owner_user_id=$1 AND client_id=$2 AND action IN ('public_text_answer','employee_voice_answer') AND status<>'released'",[scope.ownerUserId,scope.clientId])).rows[0].n
  await db.query("UPDATE geo_premium_subscriptions SET public_daily_limit=$3 WHERE owner_user_id=$1 AND client_id=$2",[scope.ownerUserId,scope.clientId,usage])
  const exhausted=await (await http(pub+"/voice/card-over-budget",{method:"POST",headers:{cookie:budgetGuest},body:new Uint8Array(audio)})).json();assert.equal(exhausted.status,"handoff")
  await db.query("UPDATE geo_premium_subscriptions SET public_daily_limit=300,public_concurrency_limit=1 WHERE owner_user_id=$1 AND client_id=$2",[scope.ownerUserId,scope.clientId])
  const held=await reservePremiumOperation({scope,actorKey:"fixture-concurrent",requestId:"fixture-held-question",action:"public_text_answer",inputDigest:"a".repeat(64)})
  const full=await(await http(pub+"/voice/card-over-concurrency",{method:"POST",headers:{cookie:budgetGuest},body:new Uint8Array(audio)})).json();assert.equal(full.status,"handoff")
  await releasePremiumOperation({scope,actorKey:"fixture-concurrent",operationId:held.operation.id})
  await db.query("UPDATE geo_premium_subscriptions SET public_concurrency_limit=5 WHERE owner_user_id=$1 AND client_id=$2",[scope.ownerUserId,scope.clientId])
  assert.equal((await balance()).held,0)
  console.log("PASS 120-minute limit rejects compressed and existing overlong recordings before reservation; public text and voice enforce a shared brand daily/concurrent budget")
  await http(base,json(own,{...config,id,revision:2,sources:[],files:[]},"PUT"))
  assert.equal((await (await http(pub+"/receipts/"+voiceId,get(guest))).json()).status,"handoff")
  assert.equal((await (await http(pub+"/receipts/"+textId,get(guest))).json()).status,"handoff")
  await http(pub+"/receipts/"+voiceId+"/audio",get(guest),[404]);await http(pub+"/files/"+quote,{},[404]);await http(pub+"/files/"+delivered.fileId,{},[404])
  await http(base,json(own,{...config,id,revision:3,enabled:false,files:[],sources:[]},"PUT"));await http(pub,{},[404]);await http("/premium-card/"+id,{},[404])
  const released=(await db.query("SELECT request_id AS request,action,credits,status FROM geo_premium_operations WHERE owner_user_id=$1 AND client_id=$2 AND status='released' ORDER BY request_id",[scope.ownerUserId,scope.clientId])).rows
  assert.ok(released.some(r=>r.request==="card-fail-speech"&&r.credits===1))
  const totals=await balance(),results={fixture:"isolated local PG16/Redis7/Next/Chromium/FFmpeg; fixture suppliers except optional local speech probe",localSpeech,recordingSeconds:3900,segments:7,slides:2,pptReader:"LibreOffice headless",released,credits:totals}
  writeFileSync(path.join(evidence,"results.json"),JSON.stringify(results,null,2))
  console.log("PASS browser microphone (synthetic device), playable answer recovered after reload, panorama, lead submission and private manager deliveries. Revocation disables past text, audio and downloads; total spent="+totals.spent+", held=0")
}
try{await test()}catch(e){console.error(e);if(existsSync("fixture-next.log"))console.error(readFileSync("fixture-next.log","utf8").slice(-4500));process.exitCode=1}finally{
  if(next?.pid&&!next.signalCode){try{process.kill(-next.pid,"SIGTERM")}catch{}}
  await db.end()
  process.exit(process.exitCode||0)
}
