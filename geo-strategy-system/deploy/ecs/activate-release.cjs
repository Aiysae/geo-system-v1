"use strict"
// Activation follows the preflight, isolated build, smoke, and additive migrations.
// No release process starts while an older release remains under the same names.
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict")
const { spawnSync }=require("node:child_process"),{ randomUUID }=require("node:crypto")
const {buildID,waitForBuild}=require("./health.cjs")
const managed=new Set(["geo-system","geo-worker","geo-publisher"])
const within=(base,item)=>{const rel=path.relative(base,item);return !!rel&&!path.isAbsolute(rel)&&rel!==".."&&!rel.startsWith(".."+path.sep)}
const stableLegacy=base=>path.join(base,"geo-strategy-system")
const ptr=base=>path.join(base,".geo-active")
const releases=base=>path.join(base,".geo-releases")
function activeRelease(input){
  const base=fs.realpathSync(input), fallback=stableLegacy(base), mark=ptr(base)
  let link
  try{link=fs.lstatSync(mark)}catch(e){if(e.code!=="ENOENT")throw e}
  if(!link){
    if(fs.realpathSync(fallback)!==fallback||!fs.statSync(fallback).isDirectory())throw Error("Legacy application directory is not canonical")
    return fallback
  }
  if(!link.isSymbolicLink())throw Error("Active release marker is not a symlink")
  const target=fs.realpathSync(mark)
  if(path.dirname(target)!==releases(base)||!/^\d+-\d+$/.test(path.basename(target))||!within(base,target)||!fs.statSync(target).isDirectory())
    throw Error("Active release pointer exits the release directory")
  return target
}
function pointAt(base,target){
  const draft=path.join(base,".geo-pointer-"+randomUUID())
  fs.symlinkSync(target,draft)
  try{fs.renameSync(draft,ptr(base))}finally{if(fs.existsSync(draft))fs.unlinkSync(draft)}
}
function normalize(app){
  const e=app.pm2_env
  if(!e||e.exec_mode!=="fork_mode"||e.status!=="online"||!path.isAbsolute(e.pm_exec_path||"")||!path.isAbsolute(e.pm_cwd||""))
    throw Error("Existing managed PM2 process is not healthy or not in the expected fork mode: "+app.name)
  const attributes=["args","exec_interpreter","interpreter_args","exec_mode","kill_timeout","restart_delay","autorestart",
    "max_memory_restart","max_restarts","min_uptime","listen_timeout","out_file","error_file","log_date_format","merge_logs","shutdown_with_message",
    "wait_ready","time","vizion","namespace","cron_restart","exp_backoff_restart_delay","max_restarts"]
  const picked=Object.fromEntries(attributes.filter(k=>e[k]!==undefined).map(k=>[k,e[k]]))
  if(typeof e.pm_out_log_path==="string")picked.out_file=e.pm_out_log_path
  if(typeof e.pm_err_log_path==="string")picked.error_file=e.pm_err_log_path
  const env=Object.fromEntries(Object.entries(e.env||{}).filter(([key,v])=>/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)&&["string","number","boolean"].includes(typeof v)))
  return {...picked,env,name:app.name,script:e.pm_exec_path,cwd:e.pm_cwd,interpreter:e.exec_interpreter||"node",exec_mode:"fork",instances:1}
}
class PM2 {
  constructor(env=process.env){
    this.env=Object.fromEntries(["PATH","HOME","PM2_HOME","TMPDIR","USER","LOGNAME","SHELL","LANG","LC_ALL"].filter(k=>env[k]).map(k=>[k,env[k]]))
  }
  call(args){
    const r=spawnSync("pm2",args,{encoding:"utf8",env:this.env,stdio:["ignore","pipe","pipe"],timeout:245_000,maxBuffer:16*1024*1024})
    if(r.status!==0||r.error)throw Error("PM2 command failed: "+args[0])
    return r.stdout
  }
  list(){
    try{const a=JSON.parse(this.call(["jlist"]));if(Array.isArray(a))return a}catch{/* never print PM2 environment or credentials */}
    throw Error("Cannot validate PM2 state")
  }
  remove(name){this.call(["delete",name])}
  start(file){this.call(["start",file])}
  save(){this.call(["save"])}
}
function stageApps(stage){
  const config=require(path.join(stage,"ecosystem.config.cjs"))
  const list=config.apps
  if(!Array.isArray(list)||!list.some(e=>e.name==="geo-system")||new Set(list.map(e=>e.name)).size!==list.length||
    list.some(e=>!managed.has(e.name)||e.cwd!==stage||e.exec_mode!=="fork"||e.instances!==1))throw Error("Unexpected managed process set")
  return list.map(e=>({...e,env:{...process.env,...e.env}}))
}
function owned(pm,allowedPaths){
  const found=pm.list().filter(row=>managed.has(row.name))
  if(new Set(found.map(row=>row.name)).size!==found.length)throw Error("Multiple PM2 processes use reserved application names")
  if(found.some(row=>!allowedPaths.includes(row.pm2_env?.pm_cwd)))throw Error("Reserved PM2 process points outside the release")
  return found
}
const allOnline=(pm,dir,apps)=>{
  const actual=owned(pm,[dir])
  return apps.every(app=>actual.some(row=>row.name===app.name&&row.pm2_env.status==="online"))
}
function writeSpec(f,apps){
  fs.writeFileSync(f,JSON.stringify({apps}),{mode:0o600,flag:"wx"})
}
async function activate({base:given,stage:input,pm=new PM2(),appsFor=stageApps,
  verify=({dir,id,withCallbacks})=>waitForBuild({port:3000,host:new URL(process.env.PUBLIC_APP_URL||process.env.NEXT_PUBLIC_APP_URL||"https://shitugeo.top").host,id,withCallbacks})}){
  const base=fs.realpathSync(given),stage=fs.realpathSync(input),prev=activeRelease(base)
  assert.ok(path.dirname(stage)===releases(base)&&stage===input&&/^\d+-\d+$/.test(path.basename(stage))&&stage!==prev,"Release is not a fresh staged directory")
  const previous=owned(pm,[prev]).map(normalize),next=appsFor(stage)
  if(!previous.some(x=>x.name==="geo-system"))throw Error("Refusing first migration without a rollback-ready running Web service")
  const prevID=buildID(prev),stageID=buildID(stage)
  if(prevID===stageID)throw Error("The candidate build must be distinguishable from the running version")
  if(!await verify({dir:prev,id:prevID,withCallbacks:false}))throw Error("Current release health is not verified; activation refused")
  const journal=fs.mkdtempSync(path.join(base,".geo-deploy-journal-"))
  const backup=path.join(journal,"previous.config.json"),candidate=path.join(journal,"next.config.json")
  let phase="prepared",keep=false,attempted=false
  const remove=(locations)=>{for(const e of owned(pm,locations))pm.remove(e.name)}
  try{
    writeSpec(backup,previous);writeSpec(candidate,next)
    console.log("Activation: captured only managed PM2 definitions; old code/assets and runtime data retained.")
    attempted=true;phase="restart"
    remove([prev])
    pm.start(candidate)
    phase="health"
    if(!await verify({dir:stage,id:stageID,withCallbacks:true})||!allOnline(pm,stage,next))throw Error()
    phase="persist"
    pm.save()
    pointAt(base,stage)
    console.log("Activation committed: healthy staged build and official callback paths verified; active pointer moved.")
    return true
  }catch{
    if(!attempted)throw Error("Release definitions could not be prepared; running release unchanged")
    try{
      remove([prev,stage]);pm.start(backup)
      if(!await verify({dir:prev,id:prevID,withCallbacks:false})||!allOnline(pm,prev,previous))throw Error()
      pm.save()
      console.error("Activation aborted at "+phase+"; previous release restored and health verified.")
    }catch{
      keep=true
      throw Error("Automatic recovery could not be verified. Keep the protected local activation journal and restore the previous release.")
    }
    return false
  }finally{
    if(!keep)fs.rmSync(journal,{recursive:true,force:true})
  }
}
if(require.main===module){
  const [mode,base,stage]=process.argv.slice(2)
  ;(async()=>{
    if(mode==="active")console.log(activeRelease(base))
    else if(mode==="activate")process.exitCode=(await activate({base,stage}))?0:2
    else throw Error("Expected active <deploy-root> or activate <deploy-root> <stage>")
  })().catch(e=>{console.error(e.message);process.exitCode=1})
}
module.exports={activeRelease,activate,PM2}
