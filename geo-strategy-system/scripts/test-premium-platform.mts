import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createServer, request, type RequestOptions } from "node:https"
import type { IncomingMessage } from "node:http"
import { applyCloudflareDns, certificateArgs, setupConfig } from "./setup-premium-platform.mjs"

const deploymentModule = await import("../src/lib/premium-site/deployment") as typeof import("../src/lib/premium-site/deployment") & { default?: typeof import("../src/lib/premium-site/deployment") }
const { checkPlatformNetwork, platformHostingConfig, probePlatformHttps, reconcilePendingSiteDeployments } = deploymentModule.default ?? deploymentModule
const hostModule = await import("../src/lib/premium-site/domain-host") as typeof import("../src/lib/premium-site/domain-host") & { default?: typeof import("../src/lib/premium-site/domain-host") }
const { platformHostname, isPlatformHostname, siteIdentityHeader } = hostModule.default ?? hostModule

const scratch = await mkdtemp(join(tmpdir(), "premium-platform-fixture-"))
const siteId = "a".repeat(32), hostname = "s-" + siteId + ".sites.fixture.example"
const settings = ["PREMIUM_PLATFORM_DOMAIN", "PREMIUM_PLATFORM_GATEWAY_IPS", "PREMIUM_PLATFORM_RECONCILE_ENABLED"]
const saved = new Map(settings.map(key => [key, process.env[key]]))
let closeHttps: (() => Promise<void>) | undefined
const passed: string[] = []
try {
  delete process.env.PREMIUM_PLATFORM_DOMAIN
  delete process.env.PREMIUM_PLATFORM_GATEWAY_IPS
  assert.equal((await platformHostingConfig()).issues.length, 2)
  process.env.PREMIUM_PLATFORM_RECONCILE_ENABLED = "true"
  assert.deepEqual(await reconcilePendingSiteDeployments(), { checked: 0, live: 0, failed: 0 }, "Missing config exits before DB/network")
  process.env.PREMIUM_PLATFORM_DOMAIN = "sites.fixture.example"
  process.env.PREMIUM_PLATFORM_GATEWAY_IPS = "8.8.8.8,2001:4860:4860::8888"
  const config = await platformHostingConfig()
  assert.deepEqual(config.issues, [])
  assert.equal(platformHostname(siteId), hostname)
  assert.equal(platformHostname("../another-site"), null)
  assert.equal(isPlatformHostname("anything.sites.fixture.example"), true)
  assert.equal(isPlatformHostname("sites.fixture.example.attacker.example"), false)
  for (const value of ["127.0.0.1", "10.0.0.2", "169.254.169.254", "198.18.0.1", "::1", "fc00::1", "::ffff:127.0.0.1", "fe80::1%lo0", "2001:4860::8888%en0"]) {
    process.env.PREMIUM_PLATFORM_GATEWAY_IPS = value
    assert.ok((await platformHostingConfig()).issues.length, "Reject non-public gateway " + value)
  }
  process.env.PREMIUM_PLATFORM_GATEWAY_IPS = "8.8.8.8,2001:4860:4860::8888"
  passed.push("missing/invalid config, public gateway validation, stable per-site hostname, reserved platform suffix")

  const key = join(scratch, "key.pem"), cert = join(scratch, "cert.pem")
  const sslConfig = join(scratch, "openssl.cnf")
  await writeFile(sslConfig, `[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=${hostname}\n[v3]\nsubjectAltName=DNS:${hostname}\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,digitalSignature,keyEncipherment,keyCertSign\n`)
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-keyout", key, "-out", cert, "-config", sslConfig], { stdio: "ignore" })
  const ca = await readFile(cert)
  let mode = "valid", hits = 0
  const server = createServer({ key: await readFile(key), cert: ca }, (_req, res) => {
    hits++
    res.setHeader("content-type", mode === "json" ? "application/json" : "text/html")
    res.setHeader(siteIdentityHeader, mode === "wrong-site" ? "b".repeat(32) : siteId)
    if (mode === "redirect") { res.statusCode = 302; res.setHeader("location", "https://outside.fixture.example/") }
    res.end(mode === "empty" ? "" : "<!doctype html><html><body>fixture site</body></html>")
  })
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done))
  closeHttps = () => new Promise<void>((done, fail) => server.close(error => error ? fail(error) : done()))
  const port = (server.address() as { port: number }).port
  // Only this test transport directs checked public fixture addresses to a loopback TLS server.
  // Production keeps the real pinned lookup, port 443 and normal system certificate roots.
  const localTransport = ((options: RequestOptions, callback: (response: IncomingMessage) => void) => {
    assert.equal(options.rejectUnauthorized, true)
    assert.equal(options.servername, hostname)
    assert.equal(options.port, 443)
    assert.equal(options.path, "/")
    return request({ ...options, hostname: "127.0.0.1", port, ca,
      headers: { ...options.headers, host: hostname } }, callback)
  }) as typeof request
  const probe = (host: string, address: string, id: string) => probePlatformHttps(host, address, id, localTransport)
  await probe(hostname, "8.8.8.8", siteId)
  for (const invalid of ["wrong-site", "redirect", "json", "empty"]) {
    mode = invalid
    const before = hits
    await assert.rejects(probe(hostname, "8.8.8.8", siteId))
    assert.equal(hits, before + 1, "No redirect or extra request")
  }
  mode = "valid"
  const untrusted = ((options: RequestOptions, callback: (response: IncomingMessage) => void) => request({ ...options, hostname: "127.0.0.1", port }, callback)) as typeof request
  await assert.rejects(probePlatformHttps(hostname, "8.8.8.8", siteId, untrusted), /证书校验/)
  const wrongName = ((options: RequestOptions, callback: (response: IncomingMessage) => void) => request({ ...options, hostname: "127.0.0.1", port, ca, servername: "wrong.fixture.example" }, callback)) as typeof request
  await assert.rejects(probePlatformHttps(hostname, "8.8.8.8", siteId, wrongName), /证书校验/)
  passed.push("real local TLS: correct certificate/site, bad trust/SAN, wrong site, redirects, wrong content type and empty body")

  const allowed = config.addresses
  const good = await checkPlatformNetwork(hostname, siteId, allowed, { resolve: async () => ["8.8.8.8"], probe })
  assert.deepEqual(good.map(check => check.status), ["pass", "pass"], "DNS subset of configured gateways is valid")
  let probed = 0
  for (const resolved of [[], ["8.8.8.8", "127.0.0.1"], ["1.1.1.1"], ["bad-ip"]]) {
    const checks = await checkPlatformNetwork(hostname, siteId, allowed, {
      resolve: async () => resolved, probe: async () => { probed++ },
    })
    assert.equal(checks[0].status, "fail")
  }
  assert.equal(probed, 0, "No HTTPS request after wrong DNS")
  const partial = await checkPlatformNetwork(hostname, siteId, allowed, {
    resolve: async () => allowed, probe: async (_host, ip) => { if (ip.includes(":")) throw new Error("fixture IPv6 TLS failure") },
  })
  assert.deepEqual(partial.map(check => check.status), ["pass", "fail"])
  passed.push("DNS pinning, subset/dual-stack handling, no request to unexpected IP, one bad endpoint prevents live")

  const tokenFile = join(scratch, "dummy-token")
  await writeFile(tokenFile, "fixture_only_" + "x".repeat(30), { mode: 0o600 })
  const env = { NODE_ENV: "test" as const, PREMIUM_PLATFORM_DOMAIN: "sites.fixture.example", PREMIUM_PLATFORM_GATEWAY_IPS: "8.8.8.8",
    CLOUDFLARE_ZONE_ID: "c".repeat(32), CLOUDFLARE_API_TOKEN_FILE: tokenFile, PREMIUM_PLATFORM_DNS_WRITE: "true" }
  const plan = setupConfig(env)
  let requests = 0, writes = 0
  const records: object[] = []
  const cloudflare: typeof fetch = async (input, options = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    requests++
    assert.ok(url.startsWith("https://api.cloudflare.com/client/v4/zones/"))
    assert.equal(options.redirect, "error")
    if (options.method === "POST") { writes++; records.push(JSON.parse(String(options.body))); return Response.json({ success: true, result: records.at(-1) }) }
    return Response.json({ success: true, result: url.includes("/dns_records?") ? records : { name: "fixture.example" }, result_info: { total_pages: 1 } })
  }
  await assert.rejects(applyCloudflareDns(plan, { ...env, PREMIUM_PLATFORM_DNS_WRITE: "false" }, cloudflare), /DNS writes require/)
  assert.equal(requests, 0)
  assert.deepEqual(await applyCloudflareDns(plan, env, cloudflare), { created: 1, unchanged: 0 })
  assert.deepEqual(await applyCloudflareDns(plan, env, cloudflare), { created: 0, unchanged: 1 })
  assert.equal(writes, 1)
  records.push({ type: "A", name: "*.sites.fixture.example", content: "1.1.1.1", proxied: false })
  await assert.rejects(applyCloudflareDns(plan, env, cloudflare), /Existing wildcard DNS differs/)
  assert.equal(writes, 1)
  assert.throws(() => certificateArgs(plan, { NODE_ENV: "test" }), /DNS-01 writes require/)
  const args = certificateArgs(plan, { ...env, CERTBOT_EMAIL: "ops@fixture.example", CERTBOT_CLOUDFLARE_CREDENTIALS: tokenFile })
  assert.ok(args.includes("*.sites.fixture.example"))
  assert.ok(args.includes("--keep-until-expiring"))
  passed.push("Cloudflare fixture: explicit write gate, fixed API origin, correct zone, idempotent create, conflicting records preserved, Certbot gate")
  console.log(JSON.stringify({ result: "passed", passed, externalAcceptance: "Not run: live DNS, public CA issuance/renewal, real Nginx and public Internet reachability." }, null, 2))
} finally {
  if (closeHttps) await closeHttps()
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  await rm(scratch, { recursive: true, force: true })
}
