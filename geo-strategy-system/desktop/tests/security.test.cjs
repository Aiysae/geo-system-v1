const assert = require("node:assert/strict")
const test = require("node:test")
const {
  canRequestRecording,
  isSafeExternalUrl,
  isTrustedAppUrl,
  normalizeAppUrl,
  resolveDesktopDeepLink,
  safeInternalUrl,
  sanitizeFilename,
  sanitizeNotification,
} = require("../src/security.cjs")

test("recording permission is scoped to audio from the current first-party card page", () => {
  const origin = "https://shitugeo.top/"
  const url = origin + "premium-card/" + "a".repeat(32)
  const admin = origin + "account/premium/cards/brand-1"
  const frame = { requestingUrl: url, isMainFrame: true }
  assert.ok(canRequestRecording(url, origin, frame, ["audio"]))
  assert.ok(canRequestRecording(admin, origin, { ...frame, requestingUrl: admin }, ["audio"]))
  assert.equal(canRequestRecording(url, origin, frame, ["audio", "video"]), false)
  assert.equal(canRequestRecording(url, origin, { ...frame, isMainFrame: false }, ["audio"]), false)
  assert.equal(canRequestRecording(url, origin, { ...frame, requestingUrl: admin }, ["audio"]), false)
  assert.equal(canRequestRecording(origin, origin, { ...frame, requestingUrl: origin }, ["audio"]), false)
})

test("production and local development URLs are explicitly constrained", () => {
  assert.equal(normalizeAppUrl("https://shitugeo.top/workspace"), "https://shitugeo.top/workspace")
  assert.equal(
    normalizeAppUrl("http://localhost:3000", { allowLocalhost: true }),
    "http://localhost:3000/",
  )
  assert.throws(() => normalizeAppUrl("http://shitugeo.top"))
  assert.throws(() => normalizeAppUrl("https://shitugeo.top@example.com"))
  assert.throws(() => normalizeAppUrl("https://example.com"))
})

test("internal navigation allows only the configured application", () => {
  const appUrl = "https://shitugeo.top/"
  assert.equal(isTrustedAppUrl("https://www.shitugeo.top/workspace", appUrl), true)
  assert.equal(isTrustedAppUrl("blob:https://shitugeo.top/123", appUrl), true)
  assert.equal(isTrustedAppUrl("https://example.com", appUrl), false)
  assert.equal(safeInternalUrl("/account", appUrl), "https://shitugeo.top/account")
  assert.equal(safeInternalUrl("javascript:alert(1)", appUrl), undefined)
  assert.equal(
    resolveDesktopDeepLink("shitugeo://open?path=%2Fworkspace%3Fmodule%3Dpenetration", appUrl),
    "https://shitugeo.top/workspace?module=penetration",
  )
  assert.equal(resolveDesktopDeepLink("shitugeo://open?url=https%3A%2F%2Fexample.com", appUrl), undefined)
})

test("external links reject executable and credential-bearing URLs", () => {
  assert.equal(isSafeExternalUrl("https://open.alipay.com"), true)
  assert.equal(isSafeExternalUrl("mailto:support@example.com"), true)
  assert.equal(isSafeExternalUrl("javascript:alert(1)"), false)
  assert.equal(isSafeExternalUrl("file:///etc/passwd"), false)
  assert.equal(isSafeExternalUrl("https://user:secret@example.com"), false)
})

test("desktop notification payloads are length-limited and same-origin", () => {
  const payload = sanitizeNotification({
    id: "task-1",
    title: "任务已完成",
    body: "报告已生成",
    actionUrl: "/workspace?module=penetration",
  }, "https://shitugeo.top/")
  assert.equal(payload.actionUrl, "https://shitugeo.top/workspace?module=penetration")
  assert.equal(
    sanitizeNotification({ title: "x", body: "y", actionUrl: "https://example.com" }, "https://shitugeo.top/").actionUrl,
    undefined,
  )
  assert.equal(sanitizeNotification({ title: "", body: "missing" }, "https://shitugeo.top/"), null)
})

test("download filenames cannot escape the selected directory", () => {
  assert.equal(sanitizeFilename("../../report:final.pdf"), "..-..-report-final.pdf")
  assert.equal(sanitizeFilename("\u0000"), "势途-GEO-下载文件")
})

test("only the reviewed provider grant URL and registered callback can open in the system browser", () => {
  const { isOfficialAuthorizationUrl } = require("../src/security.cjs")
  const cb = "https://shitugeo.top/api/publishing-official/callback"
  const grant = new URL("https://open.douyin.com/platform/oauth/connect/")
  grant.search = new URLSearchParams({client_key:"application",response_type:"code",scope:"user_info",redirect_uri:cb,state:"request"}).toString()
  assert.equal(isOfficialAuthorizationUrl(grant.href),true)
  const video=new URL(grant);video.searchParams.set("scope","user_info,video.create.bind")
  assert.equal(isOfficialAuthorizationUrl(video.href),true)
  video.searchParams.set("scope","user_info,video.create.bind,other")
  assert.equal(isOfficialAuthorizationUrl(video.href),false)
  for (const bad of [undefined,42,"javascript:alert",grant.href.replace("open.douyin.com","other.test"),grant.href.replace("https://open.","http://open."),grant.href.replace("/oauth/connect/","/unrelated/"),grant.href+"#x",grant.href+"&unknown=1",grant.href+"&state=stale"]) assert.equal(isOfficialAuthorizationUrl(bad),false)
  for (const [k,v] of [["state",""],["scope","other"],["redirect_uri",cb.replace("shitugeo.top","example.test")],["redirect_uri",cb+"?next=bad"],["redirect_uri",cb.replace("https:","http:")],["redirect_uri",cb.replace("/callback","/other")]]) {
    const u=new URL(grant);u.searchParams.set(k,v);assert.equal(isOfficialAuthorizationUrl(u.href),false)
  }
})

test("manual update never downgrades via website's older pinned download or uses an untrusted feed URL",()=>{
  const { officialUpdateFallback }=require("../src/security.cjs")
  const root="https://github.com/Aiysae/geo-system-v1/releases"
  assert.equal(officialUpdateFallback("win32","1.12.3"),root+"/download/desktop-v1.12.3/Shitu-GEO-1.12.3-win-x64.exe")
  assert.equal(officialUpdateFallback("darwin","1.12.3"),root+"/download/desktop-v1.12.3/Shitu-GEO-1.12.3-mac-universal.dmg")
  for(const v of [undefined,"1.0.0","1.0.1/evil","https://example.test/asset"]) assert.equal(officialUpdateFallback("darwin",v),"https://shitugeo.top/api/desktop/download/mac?channel=stable")
})

test("WeChat publisher opens only the documented authorization and exact callback",()=>{
  const external=require("../src/security.cjs").isOfficialAuthorizationUrl
  const u=new URL("https://mp.weixin.qq.com/cgi-bin/componentloginpage")
  const ret="https://shitugeo.top/api/publishing-official/wechat/callback?state="+"x".repeat(43)
  u.search=new URLSearchParams({component_appid:"wx0123456789abcdef",pre_auth_code:"fixture-preauth",redirect_uri:ret,auth_type:"1",category_id_list:"7|11"})
  assert.equal(external(u.href),true)
  for(const [key,value] of [["redirect_uri",ret.replace("shitugeo.top","invalid.example")],["redirect_uri",ret+"&other=1"],["auth_type","2"],["category_id_list","7|11|99"],["biz_appid","not-an-app"]]){
    const x=new URL(u);x.searchParams.set(key,value);assert.equal(external(x.href),false)
  }
  u.searchParams.append("redirect_uri",ret);assert.equal(external(u.href),false)
})
