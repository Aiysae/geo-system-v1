import test from "node:test"
import assert from "node:assert/strict"
import {chmodSync,mkdtempSync,mkdirSync,rmSync,writeFileSync} from "node:fs"
import os from "node:os"
import path from "node:path"
import {createHash} from "node:crypto"
import {inspectDouyin} from "./douyin-ga-readiness.mjs"
test("抖音生产放行绑定官网应用、视频能力、正式开放、同一 Node 24 及持久数据",()=>{
  const temp=mkdtempSync(path.join(os.tmpdir(),"douyin-ga-")), app=path.join(temp,"project"),data=path.join(temp,"data"),record=path.join(temp,"approval.json")
  const now=Date.now(),origin="https://release.example.org"
  mkdirSync(app);mkdirSync(path.join(data,"official-auth"),{recursive:true,mode:0o700})
  const e:NodeJS.ProcessEnv={NODE_ENV:"test",PUBLIC_APP_URL:origin,GEO_WEB_NODE:process.execPath,GEO_DOUYIN_CLIENT_KEY:"synthetic-key",GEO_DOUYIN_CLIENT_SECRET:"synthetic-secret",
    GEO_DOUYIN_REDIRECT_URI:origin+"/api/publishing-official/callback",GEO_DOUYIN_APPROVAL_RECORD_FILE:record,GEO_OFFICIAL_AUTH_DATA_DIR:data,
    GEO_OFFICIAL_DOUYIN_WRITES:"1",GEO_OFFICIAL_DELIVERY_KEY_HEX:"a5".repeat(32),GEO_OFFICIAL_ROLLOUT:'{"douyin":{"mode":"all"}}'}
  const info=(extra:Record<string,unknown>={})=>writeFileSync(record,JSON.stringify({schema:1,provider:"douyin",origin,
    appFingerprint:createHash("sha256").update("douyin:synthetic-key").digest("hex"),status:"approved_for_website_app",
    scopes:["user_info","video.create.bind"],checkedAt:new Date(now).toISOString(),evidence:"fixture only; not an approval",...extra}),{mode:0o600})
  const inspect=(env=e)=>inspectDouyin(env,app,now), fails=(env=e)=>inspect(env).checks.filter(x=>!x.ok).map(x=>x.item)
  try {
    assert.equal(inspect({NODE_ENV:"test"}).state,"NO_GO")
    assert.deepEqual(fails(),["platform-approval"])
    info();assert.equal(inspect().state,"PROMOTABLE")
    assert.ok(!JSON.stringify(inspect()).includes("synthetic-secret"))
    assert.deepEqual(fails({...e,GEO_OFFICIAL_ROLLOUT:'{"douyin":{"mode":"pilot","clients":[]}}'}),["no-pilot"])
    info({scopes:["user_info"]});assert.deepEqual(fails(),["platform-approval"])
    info({appFingerprint:"wrong"});assert.deepEqual(fails(),["platform-approval"])
    info({checkedAt:new Date(now-31*86400_000).toISOString()});assert.deepEqual(fails(),["platform-approval"])
    info();chmodSync(record,0o644);assert.deepEqual(fails(),["platform-approval"])
  }finally{rmSync(temp,{recursive:true,force:true})}
})
