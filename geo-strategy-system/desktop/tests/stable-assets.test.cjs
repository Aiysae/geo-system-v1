const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path")
const {createHash}=require("node:crypto"),{checkStableAssets}=require("../tools/check-stable-assets.cjs")
test("both upgrade feeds pin the exact artifacts; tampering or a wrong build version fails closed",async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"desktop-feed-"))
 const v="1.0.1",win="Shitu-GEO-1.0.1-win-x64.exe",mac="Shitu-GEO-1.0.1-mac-universal.dmg",zip="Shitu-GEO-1.0.1-mac-universal.zip"
 try{
  for(const name of [win,mac,zip])fs.writeFileSync(path.join(dir,name),"fixture-only content for "+name)
  for(const [feed,name] of [["consent.yml",win],["consent-mac.yml",zip]]){
   const raw=fs.readFileSync(path.join(dir,name)), digest=createHash("sha512").update(raw).digest("base64")
   fs.writeFileSync(path.join(dir,feed),JSON.stringify({version:v,path:name,sha512:digest,files:[{url:name,sha512:digest,size:raw.length}]}))
  }
  const verified=await checkStableAssets(dir,v)
  assert.equal(verified.assets.length,5)
  assert.equal(verified.channel,"consent")
  fs.copyFileSync(path.join(dir,"consent.yml"),path.join(dir,"latest.yml"))
  await assert.rejects(checkStableAssets(dir,v),/Legacy updater/)
  fs.unlinkSync(path.join(dir,"latest.yml"))
  fs.appendFileSync(path.join(dir,zip),"changes")
  await assert.rejects(checkStableAssets(dir,v),/Expected values/)
  await assert.rejects(checkStableAssets(dir,"1.0.2"),/ENOENT/)
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
})
