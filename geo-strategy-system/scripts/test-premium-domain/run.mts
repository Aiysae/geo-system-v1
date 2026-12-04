// Run: bash scripts/test-premium-journey.sh --domains
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { closeSync, existsSync, openSync, readFileSync, readdirSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { request } from "node:http"
import path from "node:path"
import { homedir } from "node:os"
import { setTimeout as delay } from "node:timers/promises"
import { createHash, randomUUID } from "node:crypto"
import { chromium } from "playwright"
import type { SiteDomain } from "../../src/lib/premium-site/domains"

assert.match(path.basename(process.cwd()), /^geo-premium-journey\./)
assert.equal(new URL(process.env.DATABASE_URL!).hostname, "127.0.0.1")
assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/geo_premium_journey")
assert.equal(new URL(process.env.REDIS_URL!).hostname, "127.0.0.1")
assert.ok(!existsSync(".env.local") && !existsSync(".data"))
const evidence = process.env.PREMIUM_FIXTURE_EVIDENCE!
const { createUser, createSession } = await import("../../src/lib/auth")
const { createWorkspaceClient } = await import("../../src/lib/workspace-store")
const { activatePremiumSubscription, getPremiumSubscription } = await import("../../src/lib/premium/store")
const { paymentStorePool } = await import("../../src/lib/payment-store")
const { verifySiteDomain, readSiteDomain } = await import("../../src/lib/premium-site/domains")
const { normalizeDomain, requestHostname } = await import("../../src/lib/premium-site/domain-host")
const db = paymentStorePool(), brand = "domain-brand", passed: string[] = []
const pass = (name: string) => { passed.push(name); console.log("PASS", name) }
const port = createServer().listen(0, "127.0.0.1")
await once(port, "listening")
const address = port.address()
assert.ok(address && typeof address === "object")
await new Promise<void>(resolve => port.close(() => resolve()))
const origin = "http://127.0.0.1:" + address.port, manage = "/api/account/premium/" + brand + "/site"
await writeFile("dns-records.json", "{}")
const log = openSync("fixture-next.log", "a")
const serverEnv: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "production", PUBLIC_APP_URL: origin,
  PREMIUM_DOMAIN_CNAME_TARGET: "sites.shitugeo.top", GEO_SKIP_BUILD_TYPECHECK: "1", GEO_LOW_MEMORY_BUILD: "1" }
console.log("Building isolated production domain fixture")
const build = spawn(process.execPath, ["node_modules/next/dist/bin/next", "build", "--webpack"], {
  stdio: ["ignore", log, log], env: serverEnv,
})
assert.equal((await once(build, "exit"))[0], 0, "Fixture build failed; inspect fixture-next.log")
const next = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(address.port)], {
  detached: true, stdio: ["ignore", log, log],
  env: { ...serverEnv,
    NODE_OPTIONS: "--require " + JSON.stringify(path.resolve("scripts/test-premium-domain/dns.cjs")) },
})
closeSync(log)
async function until(check: () => Promise<boolean>) {
  for (let i = 0; i < 200; i++) { if (await check()) return; await delay(200) }
  throw new Error("Timed out waiting for domain fixture")
}
async function api(route: string, cookie = "", body?: unknown, statuses = [200], method?: string) {
  const response = await fetch(origin + route, { method: method ?? (body === undefined ? "GET" : "POST"), redirect: "manual",
    headers: { origin, cookie, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body) })
  const raw = await response.text()
  assert.ok(statuses.includes(response.status), `${route}: expected ${statuses}, got ${response.status} ${raw.slice(0, 350)}`)
  return raw ? JSON.parse(raw) : null
}
async function get(host: string, route = "/") {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = request(origin + route, { headers: { host } }, response => {
      const chunks: Buffer[] = []
      response.on("data", chunk => chunks.push(Buffer.from(chunk)))
      response.on("end", () => resolve({ status: response.statusCode!, text: Buffer.concat(chunks).toString() }))
      response.on("error", reject)
    })
    req.setTimeout(90000, () => req.destroy(new Error("Fixture request timed out")))
    req.on("error", reject)
    req.end()
  })
}
const dns: Record<string, { records?: string[][]; delay?: number; error?: boolean }> = {}
async function proof(domain: SiteDomain, records: string[][] = [["shitu-geo=" + domain.token]], wait = 0) {
  dns["_geo-verify." + domain.hostname] = { records, delay: wait }
  await writeFile("dns-records.json", JSON.stringify(dns))
}
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
const browserNetwork: { path: string; method: string; status: number }[] = []
try {
  await until(async () => { try { return (await fetch(origin + "/api/desktop/health")).ok } catch { return false } })
  assert.equal(normalizeDomain("  WWW.Example.COM.  "), "www.example.com")
  assert.equal(normalizeDomain("中文.example"), "xn--fiq228c.example")
  assert.equal(requestHostname("WWW.Example.COM.:443"), "www.example.com")
  for (const bad of ["https://a.example", "a.example:443", "*.a.example", "a.example/path", "a.example@x.example", "127.0.0.1", "0x7f000001", "localhost", "a.local", "a..example", "-a.example", "a.example%00", "a.example,evil.example"])
    assert.equal(normalizeDomain(bad), null, bad)
  for (const bad of ["a.example,evil.example", "a.example:0", "a.example:65536", "a.example:", " a.example", "a.example/evil", "a.example.."]) assert.equal(requestHostname(bad), null)
  pass("hostname 大小写、IDN、尾点与 Host 端口归一；URL、IP、通配符和畸形 Host 拒绝")

  async function customer(name: string) {
    const user = await createUser({ email: name + "@fixture.invalid", password: "IsolatedDomain3!" })
    const scope = { ownerUserId: user.id, clientId: brand }
    await createWorkspaceClient(user.id, { id: brand, name, ourBrand: name, knowledgeBase: { assets: [{
      id: "source", title: "域名试验资料", content: "本测试企业只提供七毫米厚度的探针外壳。", kind: "product", status: "verified", evidenceLevel: "primary",
    }] } })
    await activatePremiumSubscription({ scope, termsVersion: "signed-9300", paidCents: 930000,
      contractRef: "domain-contract-" + name, paymentReference: "domain-bank-" + name, verifiedByUserId: "fixture-admin" })
    const cookie = "geo_session=" + (await createSession(user.id)).cookieValue, settings = "/api/premium-public/manage/" + brand
    const initial = await api(settings, cookie), source = initial.sources[0]
    const config = { displayName: "域名试验" + name, contact: name + "@fixture.invalid", enabled: true, revision: 0,
      approvedSources: [{ assetId: source.assetId, version: source.version }] }
    const saved = await api(settings, cookie, config, [200], "PUT")
    return { scope, cookie, siteId: saved.config.siteId as string, settings, config: { ...config, revision: saved.config.revision } }
  }
  const a = await customer("alpha"), b = await customer("beta")
  const work = (input: unknown, statuses = [200], cookie = a.cookie) => api(manage, cookie, input, statuses)
  const view = () => api(manage, a.cookie)
  const ledger = async () => ({ balances: (await getPremiumSubscription(a.scope))!.balances,
    operations: (await db.query("SELECT count(*)::int AS count FROM geo_premium_operations WHERE owner_user_id=$1 AND client_id=$2", [a.scope.ownerUserId, brand])).rows[0].count })
  const before = await ledger()
  const hostname = "alpha.brand.example", foreignHost = "beta.brand.example"
  await work({ action: "domainBind", hostname, bindingId: null }, [401], "")
  for (const invalid of ["shitugeo.top", "www.shitugeo.top", "localhost", "*.brand.example", "https://alpha.brand.example"])
    await work({ action: "domainBind", hostname: invalid, bindingId: null }, [400])
  let domain: SiteDomain = (await work({ action: "domainBind", hostname: "ALPHA.brand.example.", bindingId: null })).domain
  assert.equal(domain.hostname, hostname)
  assert.deepEqual((await work({ action: "domainBind", hostname, bindingId: null })).domain, domain)
  assert.equal((await get(hostname)).status, 404)
  assert.equal((await get("unknown.brand.example")).status, 404)
  const pendingOther = (await work({ action: "domainBind", hostname, bindingId: null }, [200], b.cookie)).domain
  assert.notEqual(pendingOther.token, domain.token)
  await proof(pendingOther)
  domain = (await work({ action: "domainVerify", bindingId: domain.id })).domain
  assert.equal(domain.verifiedAt, null)
  await proof(domain, [["prefix-shitu-geo=" + domain.token]])
  assert.equal((await work({ action: "domainVerify", bindingId: domain.id })).domain.verifiedAt, null)
  await proof(domain, [["shitu-geo=", domain.token]])
  domain = (await work({ action: "domainVerify", bindingId: domain.id })).domain
  assert.ok(domain.verifiedAt)
  assert.equal((await get("ALPHA.brand.example.:443")).status, 200)
  await proof(pendingOther)
  await work({ action: "domainVerify", bindingId: pendingOther.id }, [409], b.cookie)
  await proof(domain)
  await work({ action: "domainRemove", bindingId: domain.id }, [409], b.cookie)
  await work({ action: "domainVerify", bindingId: domain.id }, [409], b.cookie)
  await work({ action: "domainBind", hostname: foreignHost, bindingId: pendingOther.id }, [200], b.cookie)
  const otherDomain = (await api(manage, b.cookie)).domain as SiteDomain
  await proof(otherDomain)
  await work({ action: "domainVerify", bindingId: otherDomain.id }, [200], b.cookie)
  assert.deepEqual(await ledger(), before)
  pass("主账号绑定、重复保存不换令牌；未验证不可访问；pending 不抢占域名，成功验证全局唯一且跨租户操作被拒，账务零变化")

  const articleId = (await work({ action: "original", requestId: randomUUID(), title: "自有域名采购说明", body: "测试品牌的七毫米探针外壳采购说明。" })).id
  await work({ action: "approve", articleId, version: 1 })
  await work({ action: "publish", articleId, version: 1 })
  assert.equal((await get(hostname, "/articles/" + articleId)).status, 200)
  assert.equal((await get(foreignHost, "/articles/" + articleId)).status, 404)
  const { reviewDomainHttp } = await import("./review.mjs")
  await writeFile(path.join(evidence, "custom-home.html"), (await get(hostname)).text)
  for (const check of await reviewDomainHttp({ origin, primaryHost: new URL(origin).host, customHost: hostname,
    siteId: a.siteId, foreignSiteId: b.siteId, articleId, ownerCookie: a.cookie })) pass(check)

  let executable = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
  if (!executable && process.platform === "darwin" && !existsSync(chromium.executablePath())) {
    const cache = path.join(homedir(), "Library/Caches/ms-playwright")
    if (existsSync(cache)) executable = readdirSync(cache).filter(d => /^chromium_headless_shell-\d+$/.test(d)).sort().reverse()
      .map(d => path.join(cache, d, "chrome-headless-shell-mac-" + (process.arch === "arm64" ? "arm64" : "x64"), "chrome-headless-shell"))
      .find(p => existsSync(p))
  }
  const customOrigin = "https://" + hostname + ":" + address.port
  browser = await chromium.launch({ executablePath: executable || undefined })
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  // The hosted Chromium transport ignores host-resolver-rules. Preserve its real
  // customer origin and bridge only DNS/transport over loopback; every page, asset,
  // API response and Set-Cookie still comes from the actual production Next server.
  await page.route(customOrigin + "/**", async route => {
    const incoming = route.request(), url = new URL(incoming.url())
    const headers = { ...await incoming.allHeaders(), host: url.host, "accept-encoding": "identity", "x-forwarded-proto": "https" }
    const reply = await new Promise<{ status: number; headers: Record<string, string>; body: Buffer }>((resolve, reject) => {
      const req = request(origin + url.pathname + url.search, { method: incoming.method(), headers }, response => {
        const chunks: Buffer[] = []
        response.on("data", chunk => chunks.push(Buffer.from(chunk)))
        response.on("end", () => resolve({ status: response.statusCode!, body: Buffer.concat(chunks),
          headers: Object.fromEntries(Object.entries(response.headers).filter((entry): entry is [string, string | string[]] => entry[1] !== undefined)
            .map(([key, value]) => [key, Array.isArray(value) ? value.join("\n") : value])) }))
        response.on("error", reject)
      })
      req.setTimeout(90000, () => req.destroy(new Error("Browser loopback bridge timed out")))
      req.on("error", reject)
      req.end(incoming.postDataBuffer() ?? undefined)
    })
    browserNetwork.push({ path: url.pathname, method: incoming.method(), status: reply.status })
    await route.fulfill(reply)
  })
  const errors: string[] = []
  const unwantedRequests: string[] = []
  page.on("pageerror", error => errors.push(error.message))
  page.on("request", request => {
    if (["/sw.js", "/manifest.webmanifest", "/api/credits"].includes(new URL(request.url()).pathname)) unwantedRequests.push(request.url())
  })
  // The synthetic hostname is routed only through the loopback fixture bridge.
  const articleResponse = await page.goto(customOrigin + "/articles/" + articleId, { waitUntil: "networkidle" })
  await writeFile(path.join(evidence, "browser-article.html"), await page.content())
  await page.screenshot({ path: path.join(evidence, "browser-article.png"), fullPage: true })
  assert.equal(articleResponse?.status(), 200, "Chromium custom-host article: " + page.url())
  await page.getByRole("link", { name: "咨询企业客服" }).click()
  await page.waitForLoadState("networkidle")
  assert.equal(new URL((await page.locator('link[rel="canonical"]').getAttribute("href"))!).href, "https://" + hostname + "/")
  assert.equal(await page.locator('link[rel="manifest"]').count(), 0)
  await page.getByLabel("你想了解什么？").fill("探针外壳厚度是多少？")
  await page.getByRole("button", { name: "提交问题" }).click()
  await page.getByText("本测试企业只提供七毫米厚度的探针外壳。", { exact: true }).waitFor()
  await page.reload({ waitUntil: "networkidle" })
  await page.getByRole("button", { name: "查看原问题的答复" }).click()
  await page.getByText("本测试企业只提供七毫米厚度的探针外壳。", { exact: true }).waitFor()
  await page.locator("#sales > summary").click()
  await page.getByLabel("联系方式", { exact: true }).fill("domain-visitor@fixture.invalid")
  await page.getByLabel("想咨询的产品或服务").fill("核对自有域名采购说明")
  await page.getByRole("checkbox").check()
  await page.getByRole("button", { name: "提交联系信息" }).click()
  await page.getByText("已收到，工作人员会按你留下的联系方式跟进。").waitFor()
  assert.equal((await view()).leads[0].entry, "官网文章/" + articleId)
  assert.equal((await getPremiumSubscription(a.scope))!.balances.credits.spent, 1)
  assert.deepEqual(errors, [])
  assert.deepEqual(unwantedRequests, [])
  assert.deepEqual(browserNetwork.filter(item => item.status >= 400), [], "Every requested customer asset and API should load")
  await page.screenshot({ path: path.join(evidence, "custom-site-mobile.png"), fullPage: true })
  await writeFile(path.join(evidence, "browser-network.json"), JSON.stringify(browserNetwork, null, 2))
  const operator = await browser.newPage()
  await operator.context().addCookies([{ name: "geo_session", value: a.cookie.slice("geo_session=".length), url: origin }])
  await operator.goto(origin + "/account/premium/" + brand + "/site", { waitUntil: "networkidle" })
  await operator.getByRole("heading", { name: "自有域名" }).waitFor()
  await operator.getByRole("button", { name: "重新验证 DNS" }).click()
  await operator.getByText("DNS 所有权验证通过。", { exact: true }).waitFor()
  await operator.waitForLoadState("networkidle")
  await operator.screenshot({ path: path.join(evidence, "domain-workbench.png"), fullPage: true })
  pass("真实 Chromium 自有域根首页/文章、CSS/JS、访客问答、刷新回执和留资闭环；文章来源保留且原费率仅1分；管理UI重验成功")
  await browser.close(); browser = undefined

  const afterVisitor = await ledger()
  await proof(domain, [])
  assert.equal((await work({ action: "domainVerify", bindingId: domain.id })).domain.verifiedAt, null)
  assert.equal((await get(hostname)).status, 404)
  await proof(domain, [["shitu-geo=" + domain.token]], 5500)
  const start = Date.now()
  assert.equal((await work({ action: "domainVerify", bindingId: domain.id })).domain.verifiedAt, null)
  assert.ok(Date.now() - start < 6500)
  await proof(domain)
  await work({ action: "domainVerify", bindingId: domain.id })
  const stale = domain
  domain = (await work({ action: "domainBind", hostname: "new.brand.example", bindingId: domain.id })).domain
  assert.notEqual(domain.token, stale.token)
  assert.equal((await get(hostname)).status, 404)
  assert.equal((await get(domain.hostname)).status, 404)
  await work({ action: "domainRemove", bindingId: stale.id }, [409])
  await work({ action: "domainVerify", bindingId: stale.id }, [409])
  let release: (() => void) | undefined, entered: (() => void) | undefined
  const ready = new Promise<void>(resolve => { entered = resolve })
  const delayed = verifySiteDomain(a.scope, domain.id, async () => {
    entered!(); await new Promise<void>(resolve => { release = resolve }); return [["shitu-geo=" + domain.token]]
  })
  const delayedResult = delayed.then(() => null, error => error)
  await ready
  await work({ action: "domainRemove", bindingId: domain.id })
  release!()
  assert.equal((await delayedResult).status, 409)
  assert.equal(await readSiteDomain(a.siteId), null)
  await work({ action: "domainRemove", bindingId: domain.id })
  assert.equal((await get(domain.hostname)).status, 404)
  pass("TXT 删除/不匹配/5秒超时均撤销验证；更换域名换challenge；并发 verify/remove 与旧版本操作不会复活绑定，解绑重试幂等")
  domain = (await work({ action: "domainBind", hostname, bindingId: null })).domain
  await proof(domain)
  await work({ action: "domainVerify", bindingId: domain.id })
  const disabled = await api(a.settings, a.cookie, { ...a.config, enabled: false }, [200], "PUT")
  assert.equal((await get(hostname)).status, 404)
  await api(a.settings, a.cookie, { ...a.config, revision: disabled.config.revision }, [200], "PUT")
  assert.equal((await get(hostname)).status, 200)
  await db.query("UPDATE geo_premium_subscriptions SET terms_version='signed-supplement', started_at=now()-interval '2 days',expires_at=now()-interval '1 day' WHERE owner_user_id=$1 AND client_id=$2", [a.scope.ownerUserId, brand])
  assert.equal((await get(hostname)).status, 404)
  const expiredLedger = await ledger()
  assert.equal(expiredLedger.operations, afterVisitor.operations)
  assert.equal(expiredLedger.balances.credits.spent, afterVisitor.balances.credits.spent)
  assert.equal(expiredLedger.balances.credits.held, 0)
  pass("关闭官网及订阅到期即时拦截自有域；全部域名操作和失败重试无点数/预占/操作账变动")
  await work({ action: "domainBind", hostname, bindingId: otherDomain.id }, [409], b.cookie)
  const operatorDb = await db.connect()
  try {
    await operatorDb.query("BEGIN")
    const match = await operatorDb.query(`SELECT d.id FROM geo_premium_site_domains d
      JOIN geo_premium_public_sites_v1 p ON p.id=d.site_id WHERE p.owner_user_id=$1 AND p.client_id=$2
      AND d.hostname=$3 AND d.id=$4 FOR UPDATE OF d,p`, [a.scope.ownerUserId, brand, hostname, domain.id])
    assert.equal(match.rowCount, 1)
    const removed = await operatorDb.query(`DELETE FROM geo_premium_site_domains d USING geo_premium_public_sites_v1 p
      WHERE p.id=d.site_id AND p.owner_user_id=$1 AND p.client_id=$2 AND d.hostname=$3 AND d.id=$4 RETURNING d.id`,
    [a.scope.ownerUserId, brand, hostname, domain.id])
    assert.equal(removed.rowCount, 1)
    await operatorDb.query("COMMIT")
  } catch (error) { await operatorDb.query("ROLLBACK"); throw error } finally { operatorDb.release() }
  assert.equal((await get(hostname)).status, 404)
  const transferred = (await work({ action: "domainBind", hostname, bindingId: otherDomain.id }, [200], b.cookie)).domain
  assert.notEqual(transferred.token, domain.token)
  assert.equal((await work({ action: "domainVerify", bindingId: transferred.id }, [200], b.cookie)).domain.verifiedAt, null)
  await proof(transferred)
  await work({ action: "domainVerify", bindingId: transferred.id }, [200], b.cookie)
  assert.ok((await get(hostname)).text.includes("域名试验beta"))
  pass("过期绑定保留归属；运营按owner/client/hostname/UUID精确解绑后，新品牌新token重验才接管域名")
  await writeFile(path.join(evidence, "result.json"), JSON.stringify({ passed, origin, customHost: hostname,
    before, afterVisitor, final: expiredLedger, dnsQueries: readFileSync("dns-queries.jsonl", "utf8").trim().split("\n").length,
    fixture: "isolated production Next/PostgreSQL/Redis, TXT mock and offline model; Chromium HTTPS customer-origin requests bridged to real loopback HTTP with gateway Host/Proto; transport simulated, TLS separately tested via Nginx; no public DNS writes or paid API calls" }, null, 2))
  await writeFile(path.join(evidence, "build-and-server.log"), readFileSync("fixture-next.log"))
  await writeFile(path.join(evidence, "build-id.txt"), readFileSync(".next/BUILD_ID"))
  function sourceFiles(directory: string): string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap(item =>
      item.isDirectory() ? sourceFiles(path.join(directory, item.name)) : [path.join(directory, item.name)])
  }
  await writeFile(path.join(evidence, "production-source-sha256.json"), JSON.stringify(Object.fromEntries(
    [...sourceFiles("src"), "next.config.ts", "package.json"].sort().map(file =>
      [file, createHash("sha256").update(readFileSync(file)).digest("hex")]),
  ), null, 2))
  console.log("Evidence", evidence)
} catch (error) {
  if (browser) {
    for (const [index, page] of browser.contexts().flatMap(context => context.pages()).entries()) {
      await writeFile(path.join(evidence, "failure-ui-" + index + ".html"), await page.content()).catch(() => {})
      await page.screenshot({ path: path.join(evidence, "failure-ui-" + index + ".png"), fullPage: true }).catch(() => {})
    }
  }
  await writeFile(path.join(evidence, "browser-network.json"), JSON.stringify(browserNetwork, null, 2))
  throw error
} finally {
  await browser?.close()
  if (next.pid && next.exitCode === null) {
    const stopped = once(next, "exit")
    process.kill(-next.pid, "SIGTERM")
    const force = setTimeout(() => { try { process.kill(-next.pid!, "SIGKILL") } catch {} }, 5000)
    try { await stopped } finally { clearTimeout(force) }
  }
  await db.end()
}
process.exit(0)
