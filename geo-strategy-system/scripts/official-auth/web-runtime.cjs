/* eslint-disable @typescript-eslint/no-require-imports -- PM2 and the older host must load this file before selecting Node. */
/* This helper is runnable under the legacy CI/PM2 Node as well as Node 24. */
"use strict"
const path=require("node:path")
const fs=require("node:fs")
const {execFileSync}=require("node:child_process")
const formalWrites=env=>(env.GEO_OFFICIAL_WECHAT_WRITES==="1"||env.GEO_OFFICIAL_DOUYIN_WRITES==="1")
function readVersion(node){
  const raw=execFileSync(node,["-e",'const d=process.getBuiltinModule?.("node:sqlite")?.DatabaseSync; console.log(JSON.stringify({node:process.versions.node,sqlite:typeof d==="function"}))'],{
    encoding:"utf-8",timeout:7000,stdio:["ignore","pipe","pipe"],
    // Runtime verification needs no production application or credential environment.
    env:{PATH:path.dirname(node)}
  })
  return JSON.parse(raw)
}
function selectWebRuntime(env=process.env, probe=readVersion){
  const requested=String(env.GEO_WEB_NODE||"").trim()
  if(!requested){
    return formalWrites(env)?{ok:false,error:"正式平台官网分发要求显式配置 GEO_WEB_NODE（Node 24 的绝对 bin/node）"}:{ok:true,pinned:false}
  }
  if(!path.isAbsolute(requested)||path.basename(requested)!=="node"||/[\r\n]/.test(requested))
    return {ok:false,error:"GEO_WEB_NODE 必须是 Node 24 绝对 bin/node 路径"}
  let v
  try{fs.accessSync(requested,fs.constants.X_OK);v=probe(requested)}catch{
    return {ok:false,error:"不能读取指定 Node 运行时或其 SQLite 能力"}
  }
  if(!v||!/^24\.\d+\.\d+$/.test(v.node)||v.sqlite!==true)return {ok:false,error:"指定 Web 运行时没有通过 Node 24 / node:sqlite 检查"}
  return {ok:true,pinned:true,path:requested,node:v.node}
}
function pm2WebProcess(env,root,probe){
  const mode=selectWebRuntime(env,probe)
  if(!mode.ok)throw Error(mode.error)
  return mode.pinned?{script:path.join(root,"node_modules/next/dist/bin/next"),args:"start",interpreter:mode.path}: {script:"npm",args:"start"}
}
if(require.main===module){
  const info=selectWebRuntime()
  const option=process.argv[2]
  if(option==="--path"&&info.ok)process.stdout.write(info.pinned?info.path+"\n":"")
  else if(!option||option==="--path"){
    // Version and flags are sufficient for logs; never print env values or underlying error objects.
    const report=info.ok?{ok:true,pinned:info.pinned,node:info.node||null}:info
    process[info.ok?"stdout":"stderr"].write(JSON.stringify(report)+"\n")
  }else{console.error("Invalid runtime guard option");process.exitCode=1}
  if(!info.ok)process.exitCode=2
}
module.exports={selectWebRuntime,pm2WebProcess}
