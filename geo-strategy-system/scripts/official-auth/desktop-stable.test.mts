import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import test from "node:test"
import {createRequire} from "node:module"
const require=createRequire(import.meta.url)
const {verifiedDesktopVersion,verifiedDesktopFeedAsset}=require("../../src/lib/desktop-public-release.ts") as typeof import("../../src/lib/desktop-public-release")
const {getDesktopDownload}=require("../../src/lib/desktop-downloads.ts") as typeof import("../../src/lib/desktop-downloads")
test("website exposes an official desktop build only when both stable install/update assets match the signed workflow manifest",async()=>{
  const version="1.0.1",tag="desktop-v"+version,root="https://github.com/Aiysae/geo-system-v1/releases/download/"+tag+"/"
  const names=["consent.yml","consent-mac.yml","Shitu-GEO-1.0.1-win-x64.exe","Shitu-GEO-1.0.1-mac-universal.dmg","Shitu-GEO-1.0.1-mac-universal.zip"]
  const items=names.map((name,i)=>({name,bytes:200+i,sha256:String(i+1).repeat(64)}))
  const proof=JSON.stringify({schema:2,channel:"consent",version,assets:items})
  const attestation={name:"official-desktop.json",bytes:Buffer.byteLength(proof),sha256:createHash("sha256").update(proof).digest("hex")}
  const good=[...items,attestation].map(x=>({name:x.name,size:x.bytes,state:"uploaded",digest:"sha256:"+x.sha256,browser_download_url:root+x.name}))
  let wire:string[]=[]
  type Option={draft?:boolean;prerelease?:boolean;assets?:typeof good;destination?:string;tamper?:boolean}
  const fixture=(v:Option={}):typeof fetch=>async (input)=>{
    const url=String(input);wire.push(url)
    if(url==="https://api.github.com/repos/Aiysae/geo-system-v1/releases/tags/"+tag)return Response.json({tag_name:tag,draft:v.draft||false,prerelease:v.prerelease||false,assets:v.assets||good})
    if(url===root+"official-desktop.json")return new Response(null,{status:302,headers:{location:v.destination||"https://release-assets.githubusercontent.com/fixture"}})
    assert.equal(url,"https://release-assets.githubusercontent.com/fixture")
    return new Response(v.tamper?proof+" ":proof)
  }
  assert.equal(await verifiedDesktopVersion("",fixture()),null)
  assert.equal(await verifiedDesktopVersion("1.0.0",fixture()),null)
  assert.equal(wire.length,0)
  assert.equal(await verifiedDesktopVersion(version,fixture()),version)
  assert.match(getDesktopDownload("windows",version)!.url,/desktop-v1\.0\.1\/Shitu-GEO-1\.0\.1-win-x64\.exe$/)
  assert.match(getDesktopDownload("mac")!.url,/desktop-v1\.0\.0\/Shitu-GEO-1\.0\.0-mac-universal\.dmg$/)
  assert.equal(await verifiedDesktopVersion(version,fixture({draft:true})),null)
  assert.equal(await verifiedDesktopVersion(version,fixture({prerelease:true})),null)
  assert.equal(await verifiedDesktopVersion(version,fixture({tamper:true})),null)
  assert.equal(await verifiedDesktopVersion(version,fixture({assets:[...good,{...good[0],name:"latest.yml"}]})),null)
  assert.equal(await verifiedDesktopFeedAsset("consent.yml",version,fixture()),root+"consent.yml")
  wire=[]
  for(const name of ["latest.yml","../consent.yml","latest-mac.yml","Shitu-GEO-1.0.0-win-x64.exe","Shitu-GEO-1.0.1-mac-universal.dmg","https://another.invalid"]){
    assert.equal(await verifiedDesktopFeedAsset(name,version,fixture()),null)
  }
  assert.equal(wire.length,0)
  assert.equal(await verifiedDesktopVersion(version,fixture({assets:good.filter(x=>x.name!=="consent-mac.yml")})),null)
  assert.equal(await verifiedDesktopVersion(version,fixture({assets:good.map(x=>x.name==="consent.yml"?{...x,digest:"wrong"}:x)})),null)
  wire=[]
  assert.equal(await verifiedDesktopVersion(version,fixture({destination:"https://unapproved.invalid/fixture"})),null)
  assert.ok(wire.every(url=>!url.includes("unapproved")))
})
