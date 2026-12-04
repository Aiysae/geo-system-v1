import { NextResponse, type NextRequest } from "next/server"
import { AUTH_COOKIE_NAME, verifySessionCookieValue } from "@/lib/session-cookie"
import { customDomainResponse } from "@/lib/premium-site/domain-routing"

const PUBLIC_PATHS = [
  "/sign-in",
  "/sign-up",
  "/forgot-password",
  "/reset-password",
  "/feedback/share",
  "/penetration/share",
  "/terms",
  "/privacy",
  "/recharge-rules",
  "/help",
  "/robots.txt",
  "/sitemap.xml",
  "/llms.txt",
  "/llma.txt",
  "/agent",
  "/downloads",
]

const publicSite = /^\/premium-public\/[a-f0-9]{32}(?:\/(?:sitemap\.xml|robots\.txt|pages\/[a-z0-9][a-z0-9-]{0,79}|articles\/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}))?\/?$/
function isPublicPathname(pathname: string): boolean {
  return pathname === "/" || /^\/premium-card\/[a-f0-9]{32}\/?$/.test(pathname) || publicSite.test(pathname) || PUBLIC_PATHS.some(path => (
    pathname === path || pathname.startsWith(`${path}/`)
  ))
}

function noStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
  response.headers.set("Pragma", "no-cache")
  return response
}

export async function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl
  const headers = new Headers(req.headers)
  headers.delete("x-geo-public-website")
  const custom = await customDomainResponse(req, headers)
  if (custom) return custom
  if (publicSite.test(pathname)) headers.set("x-geo-public-website", "1")
  // Preserve the main app's static paths while applying Host checks to every request.
  if (pathname.startsWith("/_next/") || /\.(?:html?|css|js|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)$/.test(pathname)) {
    return NextResponse.next({ request: { headers } })
  }
  const isPublicPath = isPublicPathname(pathname)
  const sessionId = verifySessionCookieValue(req.cookies.get(AUTH_COOKIE_NAME)?.value)

  if (!isPublicPath && !pathname.startsWith("/api") && !sessionId) {
    const signInUrl = req.nextUrl.clone()
    signInUrl.pathname = "/sign-in"
    signInUrl.search = ""
    signInUrl.searchParams.set("redirect_url", pathname + search)
    return noStore(NextResponse.redirect(signInUrl))
  }

  const response = NextResponse.next({ request: { headers } })
  if (pathname === "/agent" || pathname.startsWith("/downloads/")) {
    response.headers.set("Cache-Control", "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400")
    return response
  }
  if (!pathname.startsWith("/api")) {
    return noStore(response)
  }
  return response
}

export const config = {
  matcher: ["/:path*"],
}
