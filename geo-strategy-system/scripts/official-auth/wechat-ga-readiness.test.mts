import { mkdtempSync,mkdirSync,rmSync,writeFileSync,chmodSync,readFileSync } from "node:fs"
import path from "node:path"
import { tmpdir } from "node:os"
import assert from "node:assert/strict"
import test from "node:test"
import { inspectProduction } from "./wechat-ga-readiness.mjs"
import { createRequire } from "node:module"
const require=createRequire(import.meta.url)
const {wechatConfig}=require("../../src/lib/publishing-official/wechat/protocol.ts") as typeof import("../../src/lib/publishing-official/wechat/protocol")
const {WechatStore}=require("../../src/lib/publishing-official/wechat/store.ts") as typeof import("../../src/lib/publishing-official/wechat/store")

const fails=(r:ReturnType<typeof inspectProduction>)=>r.checks.filter(c=>!c.ok).map(c=>c.item)
test("nothing is promoted with absent app, runtime, ticket or production approval metadata",()=>{
  const report=inspectProduction({NODE_ENV:"test"})
  assert.equal(report.state,"NO_GO")
  assert.deepEqual(fails(report),["web-runtime","no-pilot","publish-opt-in","auth-config","publish-categories","platform-approval","durable-data","verified-ticket"])
})
test("candidate production preflight checks both official approval evidence and durable app-bound ticket; every remote fixture is isolated",()=>{
  const home=mkdtempSync(path.join(tmpdir(),"geo-ga-check-")),project=path.join(home,"release"),data=path.join(home,"outside"),
    dbdir=path.join(data,"official-auth"), approval=path.join(home,"only-a-local-fixture.json")
  mkdirSync(project);mkdirSync(data)
  const env:NodeJS.ProcessEnv={NODE_ENV:"test",PUBLIC_APP_URL:"https://release.example.org",GEO_WEB_NODE:process.execPath,GEO_WECHAT_CALLBACK_ORIGIN:"https://release.example.org",
    GEO_OFFICIAL_AUTH_DATA_DIR:data,GEO_WECHAT_APPROVAL_RECORD_FILE:approval,GEO_OFFICIAL_WECHAT_WRITES:"1",GEO_OFFICIAL_ROLLOUT:'{"wechat":{"mode":"all"}}',
    GEO_WECHAT_COMPONENT_APPID:"wx0123456789abcdef",GEO_WECHAT_COMPONENT_SECRET:"offline-component-only",GEO_WECHAT_WEBHOOK_TOKEN:"offline-event-only",
    GEO_WECHAT_ENCODING_AES_KEY:Buffer.alloc(32,39).toString("base64").slice(0,-1),GEO_OFFICIAL_DELIVERY_KEY_HEX:Buffer.alloc(32,87).toString("hex"),GEO_WECHAT_APPROVED_CATEGORIES:"7,11"}
  const now=Date.now(),cfg=wechatConfig(env)!
  assert.ok(cfg)
  const signedOff=(over:Record<string,unknown>={})=>writeFileSync(approval,JSON.stringify({schema:1,provider:"wechat",appId:cfg.appId,status:"full_network_approved",
    origin:cfg.origin,categories:[7,11],checkedAt:new Date(now-1000).toISOString(),evidence:"SYNTHETIC-ONLY-DOCUMENTATION-FIXTURE",...over}),{mode:0o600})
  try{
    const db=new WechatStore(dbdir,cfg,()=>now)
    try{db.event({type:"ticket",at:now-500,ticket:"synth-ticket-not-real"})}finally{db.close()}
    assert.deepEqual(fails(inspectProduction(env,project,now)),["platform-approval"])
    signedOff()
    const ok=inspectProduction(env,project,now)
    assert.equal(ok.state,"PROMOTABLE") // unit test of the gate itself; it does not release anything
    for(const secret of ["offline-component-only","offline-event-only","synth-ticket-not-real",env.GEO_OFFICIAL_DELIVERY_KEY_HEX])
      assert.ok(!JSON.stringify(ok).includes(secret!))
    assert.deepEqual(fails(inspectProduction({...env,GEO_OFFICIAL_ROLLOUT:'{"wechat":{"mode":"pilot","clients":[]}}'},project,now)),["no-pilot"])
    assert.deepEqual(fails(inspectProduction({...env,GEO_OFFICIAL_DELIVERY_KEY_HEX:Buffer.alloc(32,6).toString("hex")},project,now)),["verified-ticket"])
    assert.deepEqual(fails(inspectProduction(env,project,now+12*3600_000)),["verified-ticket"])
    signedOff({categories:[11]});assert.deepEqual(fails(inspectProduction(env,project,now)),["platform-approval"])
    signedOff({appId:"wx0000000000000010"});assert.deepEqual(fails(inspectProduction(env,project,now)),["platform-approval"])
    signedOff();chmodSync(approval,0o666);assert.deepEqual(fails(inspectProduction(env,project,now)),["platform-approval"]);chmodSync(approval,0o600)
    assert.deepEqual(fails(inspectProduction(env,home,now)),["platform-approval","durable-data","verified-ticket"])
    const dbText=readFileSync(path.join(dbdir,"wechat-delivery.sqlite"))
    assert.ok(!dbText.includes(Buffer.from("synth-ticket-not-real")))
  }finally{rmSync(home,{recursive:true,force:true})}
})
