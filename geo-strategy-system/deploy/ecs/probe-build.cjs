"use strict"
/** Start only on loopback, with no service credentials or production stores. */
const fs=require("node:fs"), os=require("node:os"), path=require("node:path"), net=require("node:net")
const {spawn}=require("node:child_process")
const {randomBytes}=require("node:crypto")
const {buildID,waitForBuild}=require("./health.cjs")
async function probe(dir) {
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),"geo-preflight-assets-"))
  let child
  try{
    const listen=net.createServer()
    await new Promise((resolve,reject)=>{listen.once("error",reject);listen.listen(0,"127.0.0.1",resolve)})
    const {port}=listen.address()
    await new Promise(resolve=>listen.close(resolve))
    const id=buildID(dir),base="http://127.0.0.1:"+port
    const env={PATH:process.env.PATH,HOME:temp,TMPDIR:temp,NODE_ENV:"production",NEXT_TELEMETRY_DISABLED:"1",
      PUBLIC_APP_URL:base,PREMIUM_APP_HOSTS:"127.0.0.1",TASK_QUEUE_BACKEND:"local",TASK_QUEUE_ENABLED:"false",
      AUTH_SECRET:randomBytes(48).toString("hex"),KV_BACKEND:"file",LOCAL_KV_FILE:path.join(temp,"kv.json"),
      GEO_LOCAL_PUBLISHING:"0",GEO_OFFICIAL_AUTH_DATA_DIR:temp,DATA_DIR:temp}
    child=spawn(process.execPath,[path.join(dir,"node_modules/next/dist/bin/next"),"start","--hostname","127.0.0.1","--port",String(port)],{
      cwd:dir,env,stdio:["ignore","ignore","ignore"],
    })
    let failed=false;child.once("error",()=>{failed=true})
    const ok=await waitForBuild({port,host:"127.0.0.1",id,withCallbacks:true,alive:()=>!failed&&child.exitCode===null})
    if(!ok)throw Error("Isolated release bootstrap smoke failed")
    console.log("Isolated Next: exact build manifest and homepage 200; Douyin and WeChat callback routes both 200; no production account calls.")
  }finally{
    if(child?.pid&&child.exitCode===null&&child.signalCode===null)await new Promise(resolve=>{
      const timer=setTimeout(()=>child.kill("SIGKILL"),4000);timer.unref()
      child.once("exit",()=>{clearTimeout(timer);resolve()});child.kill("SIGTERM")
    })
    fs.rmSync(temp,{recursive:true,force:true})
  }
}
if(require.main===module)probe(path.resolve(process.argv[2]||".")).catch(e=>{console.error(e.message);process.exitCode=1})
module.exports={probe}
