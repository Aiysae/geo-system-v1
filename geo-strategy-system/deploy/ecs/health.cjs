"use strict"
const assert=require("node:assert/strict"), fs=require("node:fs"), http=require("node:http"), path=require("node:path")
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const callbacks=["/api/publishing-official/callback","/api/publishing-official/wechat/callback"]
function buildID(dir) {
  const id=fs.readFileSync(path.join(dir,".next/BUILD_ID"),"utf8").trim()
  assert.match(id,/^[A-Za-z0-9_-]{8,100}$/,"Missing or unsafe Next build id")
  assert.ok(fs.statSync(path.join(dir,".next/static",id,"_buildManifest.js")).isFile(),"Build manifest missing")
  return id
}
function one(port, host, route) {
  return new Promise(resolve=>{
    const req=http.get({hostname:"127.0.0.1",port,path:route,headers:{host},agent:false,timeout:2200},res=>{res.resume();resolve(res.statusCode===200)})
    req.on("timeout",()=>req.destroy())
    req.on("error",()=>resolve(false))
  })
}
async function waitForBuild({port,host,id,withCallbacks=false,timeoutMs=35_000,alive=()=>true}) {
  if(!Number.isInteger(port)||port<1||port>65535||typeof host!=="string"||!/^[a-z0-9.-]+(?::[0-9]+)?$/i.test(host))return false
  const routes=["/","/_next/static/"+id+"/_buildManifest.js",...(withCallbacks?callbacks:[])]
  const until=Date.now()+timeoutMs
  do{
    if(!alive())return false
    if((await Promise.all(routes.map(route=>one(port,host,route)))).every(Boolean))return true
    await delay(250)
  }while(Date.now()<until)
  return false
}
module.exports={buildID,waitForBuild}
