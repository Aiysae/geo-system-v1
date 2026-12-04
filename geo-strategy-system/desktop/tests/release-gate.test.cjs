const test=require("node:test"),assert=require("node:assert/strict")
const gate=require("../tools/verify-release-artifacts.cjs")
const pkg=require("../package.json")
test("production build defaults enforce signing and verification before CI distributes",()=>{
  assert.equal(pkg.build.forceCodeSigning,true);assert.equal(pkg.build.dmg.sign,true)
  assert.equal(pkg.build.afterAllArtifactBuild,"tools/verify-release-artifacts.cjs")
  assert.equal(gate.assertInternal({}, {}, []),false)
})
test("internal unsigned exception must be explicit, local-only, and never published",()=>{
  const env={SHITU_DESKTOP_INTERNAL_UNSIGNED:"1"}, cfg={forceCodeSigning:false}
  assert.equal(gate.assertInternal(env,cfg,["--publish","never"]),true)
  for (const e of [{...env,CI:"true"},{...env,GITHUB_ACTIONS:"true"}]) assert.throws(()=>gate.assertInternal(e,cfg,["--publish","never"]))
  assert.throws(()=>gate.assertInternal(env,{forceCodeSigning:true},["--publish","never"]))
  assert.throws(()=>gate.assertInternal(env,cfg,["--publish","always"]))
})

test("tag workflow pins both identities, ZIP-only updater and requires both OSes before draft",()=>{
  const {readFileSync,existsSync}=require("node:fs"),path=require("node:path")
  const file=path.resolve(__dirname,"../../../.github/workflows/desktop-release.yml")
  if (!existsSync(file)) throw Error("Release workflow not present: run tests in the project checkout")
  const src=readFileSync(file,"utf8")
  for(const flag of ["SHITU_DESKTOP_WINDOWS_SIGNER_SHA256:", "vars.DESKTOP_WIN_SIGNER_SHA256", "SHITU_DESKTOP_APPLE_TEAM_ID:", "vars.DESKTOP_APPLE_TEAM_ID", 'xcrun stapler validate "$dmg"', "needs: build","gh release create","--draft","--publish never"]) assert.ok(src.includes(flag),flag)
  assert.equal(pkg.build.dmg.writeUpdateInfo,false);assert.deepEqual(pkg.build.publish,[{provider:"generic",url:"https://shitugeo.top/api/desktop/feed/",channel:"consent"}])
  assert.ok(src.includes("--latest=false"))
  assert.ok(src.includes("dist/consent-mac.yml"))
  assert.ok(!src.includes("dist/latest.yml"))
})
