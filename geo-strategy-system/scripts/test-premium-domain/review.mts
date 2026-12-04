import assert from "node:assert/strict"
import { request } from "node:http"
import { writeFile } from "node:fs/promises"
import path from "node:path"

type ReviewContext = {
  origin: string
  primaryHost: string
  customHost: string
  siteId: string
  foreignSiteId: string
  articleId: string
  ownerCookie: string
}
type Reply = { status: number; headers: import("node:http").IncomingHttpHeaders; text: string }

// Use a real Host header over loopback; this exercises Next's actual proxy,
// request-header forwarding and page/API routing rather than calling helpers.
function get(ctx: ReviewContext, path: string, host = ctx.customHost, headers: Record<string, string> = {}): Promise<Reply> {
  const target = new URL(ctx.origin)
  assert.equal(target.protocol, "http:")
  assert.equal(target.hostname, "127.0.0.1")
  return new Promise((resolve, reject) => {
    const req = request({ hostname: target.hostname, port: target.port, path, method: "GET",
      headers: { host, "user-agent": "Bingbot", ...headers } }, res => {
      const chunks: Buffer[] = []
      res.on("data", data => chunks.push(Buffer.from(data)))
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, text: Buffer.concat(chunks).toString() }))
      res.on("error", reject)
    })
    req.setTimeout(90_000, () => req.destroy(new Error("Independent domain review timed out: " + path)))
    req.on("error", reject)
    req.end()
  })
}

function hrefs(html: string, tag: "a" | "link", rel?: string): string[] {
  return [...html.matchAll(new RegExp(`<${tag}\\b[^>]*>`, "g"))]
    .filter(([node]) => !rel || new RegExp(`\\brel="${rel}"`).test(node))
    .flatMap(([node]) => [...node.matchAll(/\bhref="([^"]*)"/g)].map(match => match[1]))
}

export async function reviewDomainHttp(ctx: ReviewContext): Promise<string[]> {
  const passed: string[] = []
  const ownApi = "/api/premium-public/sites/" + ctx.siteId
  const forbidden = [
    "/workspace", "/admin", "/account", "/sign-in", "/help", "/agent",
    "/api/me", "/api/credits", "/api/account/premium/fixture/site",
    "/premium-public/" + ctx.siteId,
    "/premium-public/" + ctx.foreignSiteId,
    "/api/premium-public/sites/" + ctx.foreignSiteId,
    "/api/premium-public/sites/" + ctx.foreignSiteId + "/receipts/00000000-0000-4000-8000-000000000001",
    "/downloads/shitu-geo.mjs", "/manifest.webmanifest", "/sw.js", "/offline.html",
    "/_next/image?url=%2Fbrand%2Fshitu-lockup-transparent-v2.png&w=256&q=75",
    "/%2e%2e/workspace", "/api/premium-public/sites/" + ctx.siteId + "%2f..%2f" + ctx.foreignSiteId,
  ]
  for (const path of forbidden) {
    const response = await get(ctx, path, ctx.customHost, { cookie: ctx.ownerCookie })
    assert.equal(response.status, 404, "Custom Host must reject main/foreign route: " + path)
    assert.equal(response.headers.location, undefined, "Must not redirect a tenant visitor into app login")
  }
  passed.push("独立 HTTP：带主账号 cookie 的自有域名仍拒绝主站、私有 API、他站、编码路径与主站 PWA 资源")

  const internalSpoof = await get(ctx, "/api/me", ctx.customHost, {
    cookie: ctx.ownerCookie,
    "x-middleware-subrequest": "proxy:proxy:proxy:proxy:proxy",
    "x-middleware-override-headers": "x-geo-custom-site,x-geo-custom-host",
    "x-middleware-request-x-geo-custom-site": ctx.foreignSiteId,
    "x-middleware-request-x-geo-custom-host": ctx.primaryHost,
  })
  assert.equal(internalSpoof.status, 404, "Client-supplied framework headers must not bypass tenant routing")
  passed.push("独立 HTTP：客户端伪造框架内部 proxy/override 头仍被主账号 API 边界拦截")

  const spoofed = {
    "x-geo-custom-site": ctx.foreignSiteId,
    "x-geo-custom-host": "attacker.invalid",
    "x-forwarded-host": "attacker.invalid",
    forwarded: "host=attacker.invalid;proto=http",
  }
  const [home, spoof, uppercase, foreign] = await Promise.all([
    get(ctx, "/"), get(ctx, "/", ctx.customHost, spoofed),
    get(ctx, "/", ctx.customHost.toUpperCase() + ":443"),
    get(ctx, "/api/premium-public/sites/" + ctx.foreignSiteId, ctx.customHost, spoofed),
  ])
  if (process.env.PREMIUM_FIXTURE_EVIDENCE) {
    for (const [name, reply] of [["home", home], ["spoof", spoof], ["uppercase", uppercase]] as const) {
      await writeFile(path.join(process.env.PREMIUM_FIXTURE_EVIDENCE, "review-" + name + ".html"), reply.text)
      await writeFile(path.join(process.env.PREMIUM_FIXTURE_EVIDENCE, "review-" + name + "-headers.json"), JSON.stringify(reply.headers, null, 2))
    }
  }
  for (const r of [home, spoof, uppercase]) assert.equal(r.status, 200)
  assert.equal(foreign.status, 404)
  const canonical = "https://" + ctx.customHost + "/"
  for (const r of [home, spoof, uppercase]) {
    assert.deepEqual(hrefs(r.text, "link", "canonical").map(href => new URL(href).href), [canonical])
    assert.equal(hrefs(r.text, "link", "manifest").length, 0, "Customer site must not inherit main app manifest")
    assert.ok(!hrefs(r.text, "a").some(href => href.startsWith("/premium-public/")), "Internal links retain customer origin/path")
  }
  passed.push("独立 HTTP：Host 大小写/端口归一正确；内部租户头和转发 Host 伪造未改变租户、canonical 或链接")

  for (const host of ["unknown.brand.example", ctx.customHost + ".attacker.invalid", "bad, " + ctx.customHost]) {
    const response = await get(ctx, "/", host, { ...spoofed, "x-forwarded-host": ctx.customHost, "x-geo-custom-site": ctx.siteId })
    assert.equal(response.status, 404, "Unbound or malformed Host must fail closed: " + host)
  }
  const main = await get(ctx, "/premium-public/" + ctx.siteId, ctx.primaryHost, spoofed)
  assert.equal(main.status, 200)
  assert.ok(!hrefs(main.text, "link", "canonical").some(href => href.includes("attacker.invalid")))
  const mainPrivate = await get(ctx, "/workspace", ctx.primaryHost, spoofed)
  assert.equal(mainPrivate.status, 307)
  assert.match(String(mainPrivate.headers.location), /\/sign-in\?/)
  passed.push("独立 HTTP：未知、多值与后缀欺骗 Host 均拒绝；主站入口会清除内部头并继续登录保护")

  const [signIn, account] = await Promise.all([
    get(ctx, "/sign-in", ctx.primaryHost),
    get(ctx, "/account/premium", ctx.primaryHost, { cookie: ctx.ownerCookie }),
  ])
  assert.equal(signIn.status, 200)
  assert.match(signIn.text, /<form\b/)
  assert.ok(signIn.text.includes('type="password"') && signIn.text.includes("登录势途 GEO"))
  assert.equal(account.status, 200)
  assert.ok(account.text.includes("套餐与额度") && account.text.includes("官网稿库与发布"))
  passed.push("独立 HTTP：保留原 URL 后主站登录表单与已登录高级版管理入口正常")

  const [article, sitemap, robots] = await Promise.all([
    get(ctx, "/articles/" + ctx.articleId), get(ctx, "/sitemap.xml"), get(ctx, "/robots.txt"),
  ])
  assert.equal(article.status, 200)
  assert.deepEqual(hrefs(article.text, "link", "canonical"), [canonical + "articles/" + ctx.articleId])
  assert.ok(hrefs(home.text, "a").includes("/articles/" + ctx.articleId))
  assert.ok(hrefs(article.text, "a").includes("/"))
  assert.equal(sitemap.status, 200)
  assert.ok(sitemap.text.includes("<loc>" + canonical + "</loc>"))
  assert.ok(sitemap.text.includes("<loc>" + canonical + "articles/" + ctx.articleId + "</loc>"))
  assert.ok(!sitemap.text.includes("/premium-public/"))
  assert.equal(robots.status, 200)
  assert.ok(robots.text.includes("Sitemap: " + canonical + "sitemap.xml"))
  for (const response of [home, article, sitemap, robots]) assert.match(String(response.headers["cache-control"]), /no-store/)
  passed.push("独立 HTTP：首页、文章、回链、canonical、sitemap 与 robots 采用当前域名且正文禁止缓存")

  const asset = [...home.text.matchAll(/(?:src|href)="([^" ]*\/_next\/static\/[^" ]+)"/g)][0]?.[1]
  assert.ok(asset, "Rendered page should contain a Next JS or CSS asset")
  const assetResponse = await get(ctx, asset.replaceAll("&amp;", "&"))
  assert.equal(assetResponse.status, 200)
  const visitor = await get(ctx, ownApi, ctx.customHost, { "x-forwarded-proto": "https" })
  assert.equal(visitor.status, 200)
  const cookie = visitor.headers["set-cookie"]?.join("; ") || ""
  assert.match(cookie, /HttpOnly/i)
  assert.match(cookie, /SameSite=strict/i)
  assert.match(cookie, /Secure/i)
  assert.ok(!/;\s*Domain=/i.test(cookie), "Visitor cookie must remain host-only")
  assert.ok(cookie.includes("Path=" + ownApi))
  passed.push("独立 HTTP：同源编译资源正常，访客会话 cookie 限当前主机/站点 API 且启用 HttpOnly/Strict/Secure")
  return passed
}
