import test from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { createRequire } from "node:module"
const require=createRequire(import.meta.url)
const {selectWebRuntime,pm2WebProcess}=require("./web-runtime.cjs")
test("legacy Web runtime is unaffected unless an official write is intentionally enabled",()=>{
 assert.deepEqual(pm2WebProcess({},"/release"),{script:"npm",args:"start"})
 assert.equal(selectWebRuntime({GEO_OFFICIAL_WECHAT_WRITES:"1"}).ok,false)
 assert.equal(selectWebRuntime({GEO_OFFICIAL_DOUYIN_WRITES:"1"}).ok,false)
 assert.equal(selectWebRuntime({GEO_WEB_NODE:"relative/bin/node"}).ok,false)
})
test("explicit deployment binary pins PM2 to the same tested Node rather than npm/PATH",()=>{
 const node=process.execPath
 assert.equal(path.basename(node),"node")
 const env={GEO_WEB_NODE:node,GEO_OFFICIAL_WECHAT_WRITES:"1"}
 assert.equal(selectWebRuntime(env,()=>({node:"20.20.0",sqlite:false})).ok,false)
 assert.equal(selectWebRuntime(env,()=>({node:"24.1.0",sqlite:false})).ok,false)
 assert.deepEqual(pm2WebProcess(env,"/release"),{script:"/release/node_modules/next/dist/bin/next",args:"start",interpreter:node})
 assert.equal(selectWebRuntime(env).node,process.versions.node)
})
