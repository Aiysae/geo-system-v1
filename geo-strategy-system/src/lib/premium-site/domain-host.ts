import { isIP } from "node:net"
import { domainToASCII } from "node:url"

export const customSiteHeader = "x-geo-custom-site"
export const customHostHeader = "x-geo-custom-host"
export const siteIdentityHeader = "x-geo-site-id"

// Accept a hostname, never a URL, wildcard, port, credential or path.
export function normalizeDomain(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 1000) return null
  const input = raw.trim().replace(/\.$/, "")
  if (!input || /[\s/:@?#\\%\u0000-\u001f\u007f]/u.test(input)) return null
  const host = domainToASCII(input).toLowerCase()
  const labels = host.split(".")
  if (host.length > 253 || isIP(host) || labels.length < 2
    || !labels.every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(label))
    || !/^(?:[a-z]{2,63}|xn--[a-z\d-]+)$/.test(labels.at(-1)!)) return null
  if (["localhost", "local", "internal"].includes(labels.at(-1)!)) return null
  return host
}

// Host is the routing authority. Forwarded host headers are never consulted.
export function requestHostname(raw: string | null): string | null {
  if (!raw || raw !== raw.trim()) return null
  const match = /^(\[[\da-f:]+\]|[^:\s,]+)(?::([\d]{1,5}))?$/i.exec(raw)
  if (!match || (match[2] && (Number(match[2]) < 1 || Number(match[2]) > 65535))) return null
  const host = match[1].toLowerCase()
  const local = host.replace(/\.$/, "")
  if (local === "localhost" || local === "[::1]" || local === "127.0.0.1") return local
  if (isIP(host) === 4 || (host.startsWith("[") && host.endsWith("]") && isIP(host.slice(1, -1)) === 6)) return host
  return normalizeDomain(host)
}

export function isAppHostname(host: string): boolean {
  const configured = process.env.PUBLIC_APP_URL || process.env.NEXT_PUBLIC_APP_URL || "https://shitugeo.top"
  const canonical = new URL(configured).hostname.toLowerCase().replace(/\.$/, "")
  const aliases = (process.env.PREMIUM_APP_HOSTS || "").split(",").map(h => h.trim().toLowerCase())
  return host === canonical || host === "shitugeo.top" || host === "www.shitugeo.top" || aliases.includes(host)
    || (process.env.NODE_ENV !== "production" && ["localhost", "127.0.0.1", "[::1]"].includes(host))
}

export function platformDomain(): string | null {
  const domain = normalizeDomain(process.env.PREMIUM_PLATFORM_DOMAIN)
  // Leave space for the stable s-<32 hex site id> label and its dot.
  return domain && domain.length <= 218 && !isAppHostname(domain) ? domain : null
}

export function isPlatformHostname(hostname: string): boolean {
  const domain = platformDomain()
  return Boolean(domain && (hostname === domain || hostname.endsWith("." + domain)))
}

export function platformHostname(siteId: string): string | null {
  const domain = platformDomain()
  return domain && /^[a-f0-9]{32}$/.test(siteId) ? "s-" + siteId + "." + domain : null
}
