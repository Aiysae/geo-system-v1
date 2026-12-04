// Runs after the native signatures and notarization checks, before any GitHub draft is created.
const assert=require("node:assert/strict")
const path=require("node:path")
const fs=require("node:fs")
const {createHash}=require("node:crypto")
const {createRequire}=require("node:module")
const builderRequire=createRequire(require.resolve("app-builder-lib/package.json"))
const {load}=builderRequire("js-yaml")

async function checkStableAssets(root,version){
  assert.match(version,/^(0|[1-9]\d{0,7})(\.(0|[1-9]\d{0,7})){2}$/)
  assert.ok(!["latest.yml","latest-mac.yml"].some(name=>fs.existsSync(path.join(root,name))),
    "Legacy updater files must never be present in a consent-channel release")
  const stem="Shitu-GEO-"+version
  const installer={win:stem+"-win-x64.exe",mac:stem+"-mac-universal.dmg",zip:stem+"-mac-universal.zip"}
  const files=["consent.yml","consent-mac.yml",installer.win,installer.mac,installer.zip]
  const assets=[]
  for(const name of files){
    const f=path.join(root,name),stat=fs.lstatSync(f)
    assert.ok(stat.isFile()&&stat.size>0,"Missing asset: "+name)
    const sha256=createHash("sha256"),sha512=createHash("sha512")
    for await(const chunk of fs.createReadStream(f)){sha256.update(chunk);sha512.update(chunk)}
    assets.push({name,bytes:stat.size,sha256:sha256.digest("hex"),sha512:sha512.digest("base64")})
  }
  for(const [feed,file] of [["consent.yml",installer.win],["consent-mac.yml",installer.zip]]){
    const manifest=load(fs.readFileSync(path.join(root,feed),"utf8")),a=assets.find(x=>x.name===file)
    assert.equal(manifest?.version,version,"Update version mismatch")
    assert.equal(manifest?.files?.length,1,"Only the signed payload belongs in the update feed")
    assert.equal(manifest.files[0].url,file)
    assert.equal(manifest.files[0].size,a.bytes)
    assert.equal(manifest.files[0].sha512,a.sha512)
    assert.equal(manifest.path,file)
    assert.equal(manifest.sha512,a.sha512)
  }
  return {schema:2,channel:"consent",version,assets:assets.map(({name,bytes,sha256})=>({name,bytes,sha256}))}
}
if(require.main===module){
  const [dir,version]=process.argv.slice(2)
  checkStableAssets(dir,version).then(x=>{
    fs.writeFileSync(path.join(dir,"official-desktop.json"),JSON.stringify(x)+"\n",{flag:"wx"})
    console.log("Both platform assets and update feeds agree with version "+version+"; signed-draft manifest generated.")
  }).catch(e=>{console.error("Release assets not promotable: "+e.message);process.exitCode=1})
}
module.exports={checkStableAssets}
