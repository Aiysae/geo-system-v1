const test=require("node:test"),assert=require("node:assert/strict")
const semver=require("semver")
const {GitHubProvider}=require("electron-updater/out/providers/GitHubProvider")
const {GenericProvider}=require("electron-updater/out/providers/GenericProvider")
const {HttpError}=require("builder-util-runtime")
const cfg=require("../package.json").build.publish[0]
const before="desktop-v1.0.0",after="desktop-v1.0.1"
const name="Shitu-GEO-1.0.1-win-x64.exe"
const makeYaml=(tag)=>JSON.stringify({version:tag.slice("desktop-v".length),path:name,sha512:"a".repeat(80),files:[{url:name,sha512:"a".repeat(80)}]})
const atom="<feed>"+[after,before].map(t=>`<entry><title>${t}</title><link href="https://github.com/Aiysae/geo-system-v1/releases/tag/${t}"/><content>notes</content></entry>`).join("")+"</feed>"
function legacy(tag,paths) {
  const request=async input=>{
    const pathname=new URL(input.path,"https://github.com").pathname
    paths.push(pathname)
    if(pathname.endsWith("/releases.atom"))return atom
    if(pathname.endsWith("/releases/latest"))return JSON.stringify({tag_name:tag})
    if(pathname.endsWith("/"+before+"/latest.yml"))return makeYaml(before)
    throw new HttpError(404,"fixture-file-absent")
  }
  return new GitHubProvider({owner:"Aiysae",repo:"geo-system-v1",provider:"github"},
    {allowPrerelease:false,currentVersion:semver.parse("1.0.0"),isAddNoCacheQuery:false},{executor:{request},platform:"win32",isUseMultipleRangeRequest:false})
}
test("legacy provider stays on 1.0.0; even a wrongly marked latest release has no legacy updater file",async()=>{
  const paths=[]
  assert.equal((await legacy(before,paths).getLatestVersion()).version,"1.0.0")
  assert.ok(paths.some(x=>x.endsWith("/"+before+"/latest.yml")))
  const wrong=[]
  await assert.rejects(legacy(after,wrong).getLatestVersion(),{code:"ERR_UPDATER_CHANNEL_FILE_NOT_FOUND"})
  assert.ok(wrong.some(x=>x.endsWith("/"+after+"/latest.yml")))
  assert.ok(wrong.every(x=>!x.includes("consent")))
})
test("updated client independently resolves the consent channel and exact matching signed artifact name",async()=>{
  const u=new GenericProvider(cfg,{isAddNoCacheQuery:false},{executor:null,platform:"win32",isUseMultipleRangeRequest:false})
  const seen=[]
  u.httpRequest=async url=>{seen.push(url.href);return makeYaml(after)}
  const data=await u.getLatestVersion()
  assert.deepEqual(seen,["https://shitugeo.top/api/desktop/feed/consent.yml"])
  assert.deepEqual(u.resolveFiles(data).map(r=>r.url.href),["https://shitugeo.top/api/desktop/feed/"+name])
  assert.equal(data.version,"1.0.1")
})
