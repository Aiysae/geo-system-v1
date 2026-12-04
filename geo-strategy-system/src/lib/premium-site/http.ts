import "server-only"
import { getPremiumSubscription } from "@/lib/premium/store"
import { readPublicJson } from "@/lib/premium-public/http"
import { PublicSiteError, selectedSiteScope } from "@/lib/premium-public/sites"
import type { SourceVersion } from "@/lib/premium-public/types"
import { agentPublicOrigin } from "@/lib/agent/public-origin"
import { getPublicArticles } from "./store"
import { customHostHeader, customSiteHeader } from "./domain-host"
import { getSiteAccess, validateSiteTeamId } from "./access"
import type { SitePermissionAction } from "./permissions"

export function parseSiteTeamId(request: Request, allowedQueryKeys: readonly string[] = []) {
  const query = new URL(request.url).searchParams
  for (const key of query.keys()) {
    if ((key !== "teamId" && key !== "siteId" && !allowedQueryKeys.includes(key)) || query.getAll(key).length !== 1) {
      throw new PublicSiteError(400, "官网请求参数无效，请重新载入页面。")
    }
  }
  parseSiteId(request)
  return validateSiteTeamId(query.has("teamId") ? query.get("teamId")! : undefined)
}

export function parseSiteId(request: Request): string | undefined {
  const query = new URL(request.url).searchParams
  if (!query.has("siteId")) return undefined
  const siteId = query.get("siteId")!
  if (query.getAll("siteId").length !== 1 || !/^[a-f0-9]{32}$/.test(siteId)) {
    throw new PublicSiteError(400, "官网编号无效。")
  }
  return siteId
}

export async function readSiteJson(request: Request, maxBytes: number) {
  parseSiteTeamId(request)
  const url = new URL(request.url)
  url.search = ""
  // Only the validated workspace selector is removed; retain the bounded JSON
  // reader's content-type, cross-site, and payload-size checks.
  return readPublicJson(new Request(url, request), maxBytes)
}

export async function requireSiteAccess(clientId: string, teamId?: string, action: SitePermissionAction = "view", siteId?: string) {
  const result = await getSiteAccess(clientId, teamId, action)
  if ((await getPremiumSubscription(result.scope))?.status !== "active") {
    throw new PublicSiteError(403, "当前账号没有该品牌的官网管理权限。")
  }
  return { ...result, scope: await selectedSiteScope(result.scope, siteId) }
}

export async function requireSiteOwner(clientId: string, teamId?: string, action: SitePermissionAction = "view", siteId?: string) {
  return (await requireSiteAccess(clientId, teamId, action, siteId)).scope
}
export function pageNumber(raw: unknown) {
  const n = Number(raw)
  return Number.isSafeInteger(n) && n > 0 && n <= 100000 ? n : 1
}
export async function siteEntry(
  request: Request,
  siteId: string,
  allowed: ReadonlyMap<string, SourceVersion>,
) {
  const referrer = request.headers.get("referer")
  if (!referrer || !URL.canParse(referrer)) return "官网首页"
  const ref = new URL(referrer)
  // Next may use its own listener hostname for request.url behind the proxy.
  const target = new URL(request.url)
  const sameHost =
    ref.host === (request.headers.get("host") || target.host) && ref.protocol === target.protocol
  const sameCustomHost = request.headers.get(customSiteHeader) === siteId
    && ref.hostname === request.headers.get(customHostHeader) && /^https?:$/.test(ref.protocol)
  if (!sameHost && !sameCustomHost && ref.origin !== agentPublicOrigin(request)) return "官网首页"
  const article = /^\/premium-public\/([a-f0-9]{32})\/articles\/([a-f\d-]{36})\/?$/.exec(ref.pathname)
  if (article?.[1] === siteId && (await getPublicArticles(siteId, allowed, article[2])).length) {
    return "官网文章/" + article[2]
  }
  const customArticle = /^\/articles\/([a-f\d-]{36})\/?$/.exec(ref.pathname)
  if (request.headers.get(customSiteHeader) === siteId && customArticle
    && (await getPublicArticles(siteId, allowed, customArticle[1])).length) return "官网文章/" + customArticle[1]
  return "官网首页"
}
