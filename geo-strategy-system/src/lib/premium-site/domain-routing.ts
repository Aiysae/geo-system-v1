import { NextResponse, type NextRequest } from "next/server"
import { customHostHeader, customSiteHeader, isAppHostname, requestHostname, siteIdentityHeader } from "./domain-host"
import { siteForCustomHostname } from "./domains"

const unavailable = (status = 404) => new NextResponse(null, { status, headers: { "Cache-Control": "no-store" } })

export async function customDomainResponse(req: NextRequest, headers: Headers): Promise<NextResponse | null> {
  headers.delete(customSiteHeader)
  headers.delete(customHostHeader)
  headers.delete("x-forwarded-host")
  const hostname = requestHostname(req.headers.get("host"))
  if (!hostname) return unavailable()
  if (isAppHostname(hostname)) return null
  let siteId: string | null
  try { siteId = await siteForCustomHostname(hostname) }
  catch { return unavailable(503) }
  if (!siteId || req.headers.has("next-action")) return unavailable()
  headers.set(customSiteHeader, siteId)
  headers.set(customHostHeader, hostname)
  const path = req.nextUrl.pathname, read = req.method === "GET" || req.method === "HEAD"
  const api = "/api/premium-public/sites/" + siteId
  let target: string | null = null
  // Next's file-based root favicon is inherited; do not serve the platform logo on customer domains.
  if (read && path === "/favicon.ico") return new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } })
  if (read && path === "/") target = "/premium-public/" + siteId
  if (read && /^\/articles\/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\/?$/.test(path)) target = "/premium-public/" + siteId + path
  if (read && /^\/pages\/[a-z0-9][a-z0-9-]{0,79}\/?$/.test(path)) target = "/premium-public/" + siteId + path
  if (read && path === "/sitemap.xml") target = "/premium-public/" + siteId + path
  if (read && path === "/robots.txt") return new NextResponse(
    "User-agent: *\nAllow: /\nSitemap: https://" + hostname + "/sitemap.xml\n",
    { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } },
  )
  const publicApi = (path === api && (read || req.method === "POST"))
    || (path === api + "/leads" && req.method === "POST")
    || (read && path.startsWith(api + "/receipts/") && /^[A-Za-z0-9_-]{8,128}$/.test(path.slice((api + "/receipts/").length)))
    || (read && path.startsWith(api + "/images/") && /^amia_[a-f0-9]{32}$/.test(path.slice((api + "/images/").length)))
  const staticAsset = read && (path.startsWith("/_next/static/")
    || path === "/fonts/noto-sans-sc-regular.woff" || path === "/fonts/noto-sans-sc-bold.woff")
  if (!target && !publicApi && !staticAsset) return unavailable()
  const response = target
    ? NextResponse.rewrite(new URL(target + req.nextUrl.search, req.url), { request: { headers } })
    : NextResponse.next({ request: { headers } })
  // No host mapping or customer content may survive revocation in a shared cache.
  if (!staticAsset) response.headers.set("Cache-Control", "private, no-store")
  if (read && path === "/") response.headers.set(siteIdentityHeader, siteId)
  return response
}
