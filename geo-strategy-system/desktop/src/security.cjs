const path = require("node:path")
const { fileURLToPath } = require("node:url")

const DEFAULT_APP_URL = "https://shitugeo.top/"
const PRODUCTION_HOSTS = new Set(["shitugeo.top", "www.shitugeo.top"])
const EXTERNAL_PROTOCOLS = new Set(["https:", "http:", "mailto:", "tel:"])

function parseUrl(value, base) {
  try {
    return new URL(String(value || ""), base)
  } catch {
    return null
  }
}

function isLocalhost(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]"
}

function normalizeAppUrl(value = DEFAULT_APP_URL, options = {}) {
  const target = parseUrl(value || DEFAULT_APP_URL)
  if (!target || target.username || target.password) {
    throw new Error("Invalid desktop application URL")
  }
  if (target.protocol === "https:" && PRODUCTION_HOSTS.has(target.hostname)) {
    return target.toString()
  }
  if (options.allowLocalhost && target.protocol === "http:" && isLocalhost(target.hostname)) {
    return target.toString()
  }
  if (options.allowFile && target.protocol === "file:") {
    return target.toString()
  }
  throw new Error("Desktop application URL is not trusted")
}

function isTrustedAppUrl(value, appUrl) {
  const target = parseUrl(value)
  const application = parseUrl(appUrl)
  if (!target || !application || target.username || target.password) return false

  if (application.protocol === "file:") {
    if (target.protocol !== "file:") return false
    const appDirectory = path.dirname(fileURLToPath(application))
    const targetPath = fileURLToPath(target)
    return targetPath === fileURLToPath(application) || targetPath.startsWith(`${appDirectory}${path.sep}`)
  }

  if (target.protocol === "blob:") {
    return target.origin === application.origin
  }
  if (target.protocol !== "https:" && target.protocol !== "http:") return false
  if (target.origin === application.origin) return true
  return application.protocol === "https:"
    && target.protocol === "https:"
    && PRODUCTION_HOSTS.has(application.hostname)
    && PRODUCTION_HOSTS.has(target.hostname)
  }

function canRequestRecording(pageUrl, appUrl, details, mediaTypes) {
  const page = parseUrl(pageUrl)
  const frame = parseUrl(details?.requestingUrl)
  if (!page || !frame || !details.isMainFrame || !isTrustedAppUrl(page.href, appUrl)) return false
  if (page.origin !== frame.origin || page.pathname !== frame.pathname) return false
  return /^\/(?:premium-card\/[a-f0-9]{32}|account\/premium\/cards\/[^/]+)\/?$/.test(page.pathname)
    && mediaTypes?.length === 1 && mediaTypes[0] === "audio"
}

function isSafeExternalUrl(value) {
  const target = parseUrl(value)
  if (!target || !EXTERNAL_PROTOCOLS.has(target.protocol)) return false
  if ((target.protocol === "http:" || target.protocol === "https:") && (target.username || target.password)) {
    return false
  }
  return true
}

// Keep this list in sync with the reviewed server-side provider definitions.
function isOfficialAuthorizationUrl(value) {
  if (typeof value !== "string" || value.length > 4096) return false
  const url = parseUrl(value)
  if (!url || url.username || url.password || url.hash) return false
  const q = url.searchParams
  if (url.origin === "https://mp.weixin.qq.com" && url.pathname === "/cgi-bin/componentloginpage") {
    const required = ["component_appid","pre_auth_code","redirect_uri","auth_type","category_id_list"]
    if (required.some(k=>q.getAll(k).length!==1)||q.getAll("biz_appid").length>1||[...q.keys()].some(k=>!required.includes(k)&&k!=="biz_appid")) return false
    const isApp = v => typeof v==="string" && /^wx[a-f0-9]{16}$/i.test(v)
    const categories=(q.get("category_id_list")||"").split("|")
    if (!isApp(q.get("component_appid")) || !/^[A-Za-z0-9._@=+/-]{1,256}$/.test(q.get("pre_auth_code")||"") || q.get("auth_type")!=="1" ||
        categories.some(n=>!["7","11","100"].includes(n)) || new Set(categories).size!==categories.length || (q.has("biz_appid")&&!isApp(q.get("biz_appid")))) return false
    const cb = parseUrl(q.get("redirect_uri"))
    return !!cb && cb.protocol==="https:"&&!cb.port&&!cb.username&&!cb.password&&PRODUCTION_HOSTS.has(cb.hostname)&&!cb.hash&&
      cb.pathname==="/api/publishing-official/wechat/callback"&&[...cb.searchParams.keys()].join(",")==="state"&&/^[A-Za-z0-9_-]{43}$/.test(cb.searchParams.get("state")||"")
  }
  if (url.origin !== "https://open.douyin.com" || url.pathname !== "/platform/oauth/connect/") return false
  if (["client_key", "response_type", "redirect_uri", "scope", "state"].some(k => q.getAll(k).length !== 1)) return false
  if (Array.from(q.keys()).some(k => !["client_key","response_type","redirect_uri","scope","state"].includes(k))) return false
  if (!q.get("client_key") || !q.get("state") || q.get("response_type") !== "code" || !["user_info","user_info,video.create.bind"].includes(q.get("scope"))) return false
  const cb = parseUrl(q.get("redirect_uri"))
  return !!cb && cb.protocol === "https:" && !cb.port && !cb.username && !cb.password
    && PRODUCTION_HOSTS.has(cb.hostname) && cb.pathname === "/api/publishing-official/callback" && !cb.search && !cb.hash
}

function officialUpdateFallback(platform, version) {
  const base = "https://github.com/Aiysae/geo-system-v1/releases"
  const suffix = platform === "win32" ? "win-x64.exe" : platform === "darwin" ? "mac-universal.dmg" : ""
  const channel = platform === "win32" ? "windows" : platform === "darwin" ? "mac" : ""
  if(!channel) return "https://shitugeo.top/"
  if(typeof version !== "string" || !/^(?:0|[1-9][0-9]{0,7})(?:\.(?:0|[1-9][0-9]{0,7})){2}$/.test(version)||version==="1.0.0") {
    return "https://shitugeo.top/api/desktop/download/"+channel+"?channel=stable"
  }
  return base + "/download/desktop-v" + version + "/Shitu-GEO-" + version + "-" + suffix
}

function safeInternalUrl(value, appUrl) {
  const target = parseUrl(value, appUrl)
  return target && isTrustedAppUrl(target.toString(), appUrl) ? target.toString() : undefined
}

function resolveDesktopDeepLink(value, appUrl) {
  const target = parseUrl(value)
  if (!target || target.protocol !== "shitugeo:") return undefined
  const requested = target.searchParams.get("path")
    || target.searchParams.get("url")
    || (target.hostname === "open" ? target.pathname : `/${target.hostname}${target.pathname}`)
  return safeInternalUrl(requested || "/", appUrl)
}

function limitText(value, maxLength) {
  return String(value || "").replace(/[\u0000-\u001F\u007F]/g, " ").trim().slice(0, maxLength)
}

function sanitizeNotification(payload, appUrl) {
  if (!payload || typeof payload !== "object") return null
  const title = limitText(payload.title, 80)
  const body = limitText(payload.body, 240)
  if (!title || !body) return null
  return {
    id: limitText(payload.id, 160) || undefined,
    title,
    body,
    actionUrl: safeInternalUrl(payload.actionUrl, appUrl),
  }
}

function sanitizeFilename(value) {
  const cleaned = limitText(value, 180)
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\.+$/g, "")
  return cleaned || "势途-GEO-下载文件"
}

module.exports = {
  DEFAULT_APP_URL,
  canRequestRecording,
  PRODUCTION_HOSTS,
  officialUpdateFallback,
  isOfficialAuthorizationUrl,
  isSafeExternalUrl,
  isTrustedAppUrl,
  normalizeAppUrl,
  resolveDesktopDeepLink,
  safeInternalUrl,
  sanitizeFilename,
  sanitizeNotification,
}
