"use strict"
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path")
const {activeRelease,activate}=require("./activate-release.cjs")
function fixture(){
 const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),"geo-ecs-switch-")))
 const old=path.join(base,"geo-strategy-system"),stage=path.join(base,".geo-releases","41001-1")
 const factory=(dir,id)=>{
   fs.mkdirSync(path.join(dir,".next/static",id),{recursive:true})
   fs.writeFileSync(path.join(dir,".next","BUILD_ID"),id)
   fs.writeFileSync(path.join(dir,".next/static",id,"_buildManifest.js"),"fixture-static")
   fs.writeFileSync(path.join(dir,"main.cjs"),id)
 }
 factory(old,"baseline-id");factory(stage,"candidate-id")
 fs.mkdirSync(path.join(old,".data"));fs.writeFileSync(path.join(old,".data","retain"),"apps share durable data")
 const mk=(name,cwd,env={})=>({name,pm2_env:{pm_cwd:cwd,pm_exec_path:path.join(cwd,"main.cjs"),exec_mode:"fork_mode",status:"online",env}})
 const unrelated={name:"other-product",pm2_env:{pm_cwd:"/somewhere-else"}}
 let rows=[mk("geo-system",old,{FLAG:"old"}),mk("geo-worker",old),unrelated]
 const calls=[]
 const pm={list:()=>rows,remove:(name)=>{assert.notEqual(name,unrelated.name);calls.push(["remove",name]);rows=rows.filter(r=>r.name!==name)},
   start(file){
     assert.equal(fs.statSync(file).mode&0o777,0o600)
     const {apps}=JSON.parse(fs.readFileSync(file,"utf8"))
     calls.push(["start",apps[0].cwd])
     rows=rows.concat(apps.map(x=>mk(x.name,x.cwd,x.env)))
   },
   save(){calls.push(["save"])}
 }
 const appsFor=dir=>["geo-system","geo-worker"].map(name=>({name,cwd:dir,env:{FLAG:"new"}}))
 return {base,old,stage,pm,unrelated,calls,appsFor,dispose:()=>fs.rmSync(base,{recursive:true,force:true})}
}

test("unhealthy candidate restores previous program, environment, durable files, and does not move current pointer",async()=>{
 const f=fixture(),verifies=[]
 try{
   const accepted=await activate({...f,verify:async p=>{verifies.push(p);return p.dir===f.old}})
   assert.equal(accepted,false)
   assert.deepEqual(verifies.map(p=>[p.id,p.withCallbacks]),[["baseline-id",false],["candidate-id",true],["baseline-id",false]])
   assert.equal(activeRelease(f.base),f.old)
   assert.equal(f.pm.list().find(x=>x.name==="geo-system").pm2_env.env.FLAG,"old")
   assert.equal(fs.readFileSync(path.join(f.old,".data","retain"),"utf8"),"apps share durable data")
   assert.ok(f.pm.list().includes(f.unrelated))
   assert.ok(f.calls.every(([_,name])=>name!==f.unrelated.name))
   assert.ok(!fs.readdirSync(f.base).some(x=>x.startsWith(".geo-deploy-journal-")))
 }finally{f.dispose()}
})
test("candidate passes actual build/callback check before atomically replacing active pointer",async()=>{
 const f=fixture()
 try{
  assert.equal(await activate({...f,verify:async ({dir})=>{assert.equal(activeRelease(f.base),f.old);return [f.old,f.stage].includes(dir)}}),true)
  assert.equal(activeRelease(f.base),f.stage)
  assert.equal(f.pm.list().find(x=>x.name==="geo-system").pm2_env.env.FLAG,"new")
  assert.ok(fs.existsSync(f.old))
  assert.deepEqual(f.calls.at(-1),["save"])
 }finally{f.dispose()}
})
test("unsafe active pointers and unrelated reserved process locations block any restart",async()=>{
 const f=fixture()
 try{
  await assert.rejects(activate({...f,verify:async()=>false}),/not verified/)
  assert.deepEqual(f.calls,[])
  fs.symlinkSync(f.base,path.join(f.base,".geo-active"))
  await assert.rejects(activate({...f,verify:async()=>true}),/pointer exits/)
  assert.deepEqual(f.calls,[])
 }finally{f.dispose()}
})
test("PM2 partial restart failure is recovered before publishing any marker",async()=>{
 const f=fixture()
 const start=f.pm.start
 f.pm.start=function(file){start(file);if(file.endsWith("next.config.json"))throw Error("injected startup failure")}
 try{
  assert.equal(await activate({...f,verify:async()=>true}),false)
  assert.equal(activeRelease(f.base),f.old)
  assert.equal(f.pm.list().find(x=>x.name==="geo-system").pm2_env.pm_cwd,f.old)
 }finally{f.dispose()}
})
