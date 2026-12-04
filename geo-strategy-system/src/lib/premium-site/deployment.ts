import "server-only"
import { createHash, randomUUID } from "node:crypto"
import { resolve4, resolve6 } from "node:dns/promises"
import { request as httpsRequest } from "node:https"
import { isIP, type LookupFunction } from "node:net"
import type { PoolClient } from "pg"
import { paymentStorePool } from "@/lib/payment-store"
import { withPremiumBrandTransaction, type PremiumScope } from "@/lib/premium/store"
import { validatePublicHttpUrl } from "@/lib/safe-web-fetch"
import { platformDomain, platformHostname, siteIdentityHeader } from "./domain-host"
import { ensureSiteSchema } from "./schema"
import { activeSiteId } from "./store"

export type DeploymentCheck = {
  key: "config" | "publication" | "dns" | "https"
  status: "pass" | "fail" | "pending"
  detail: string
}
export type SiteDeployment = {
  siteId: string
  status: "unconfigured" | "unpublished" | "pending" | "live"
  hostname: string | null
  url: string | null
  checkedAt: string | null
  checks: DeploymentCheck[]
}
type PlatformConfig = { domain: string | null; addresses: string[]; key: string; issues: string[] }
type Snapshot = {
  siteId: string; enabled: boolean; revision: number
  hostname: string | null; status: "pending" | "live" | null; configKey: string | null
  publicationRevision: number | null; checkId: string | null
  checks: DeploymentCheck[] | null; checkedAt: string | null
}
export type DeploymentNetwork = {
  resolve: (hostname: string) => Promise<string[]>
  probe: (hostname: string, address: string, siteId: string) => Promise<void>
}

function normalizeAddress(address: string): string | null {
  if (address.includes("%")) return null
  if (isIP(address) === 4) return address
  return isIP(address) === 6 ? new URL("http://[" + address + "]/").hostname.slice(1, -1) : null
}

export async function platformHostingConfig(): Promise<PlatformConfig> {
  const domain = platformDomain(), issues: string[] = []
  if (!domain) issues.push("PREMIUM_PLATFORM_DOMAIN 未配置或无效")
  const raw = (process.env.PREMIUM_PLATFORM_GATEWAY_IPS || "").split(",").map(value => value.trim()).filter(Boolean)
  const addresses: string[] = []
  if (!raw.length || raw.length > 16) issues.push("PREMIUM_PLATFORM_GATEWAY_IPS 需配置 1–16 个公网网关 IP")
  else for (const value of raw) {
    const address = normalizeAddress(value)
    try {
      if (!address || /^198\.(?:18|19)\./.test(address)) throw new Error("Invalid gateway")
      // Literal IP validation reuses the existing private-address rules, without DNS or HTTP I/O.
      await validatePublicHttpUrl("https://" + (isIP(address) === 6 ? "[" + address + "]" : address))
      addresses.push(address)
    } catch { issues.push("PREMIUM_PLATFORM_GATEWAY_IPS 含无效、内网或保留地址"); break }
  }
  const unique = [...new Set(addresses)].sort()
  return { domain, addresses: unique, issues,
    key: createHash("sha256").update(JSON.stringify([domain, unique, issues])).digest("hex") }
}

async function snapshot(db: PoolClient, siteId: string): Promise<Snapshot> {
  const { rows: [row] } = await db.query<Snapshot>(`
    SELECT p.id AS "siteId",p.enabled,COALESCE(l.revision,0) AS revision,
      d.hostname,d.status,d.config_key AS "configKey",d.publication_revision AS "publicationRevision",
      d.check_id AS "checkId",d.checks,d.checked_at::text AS "checkedAt"
    FROM geo_premium_public_sites_v1 p LEFT JOIN geo_premium_site_layouts l ON l.site_id=p.id
    LEFT JOIN geo_premium_site_deployments d ON d.site_id=p.id WHERE p.id=$1`, [siteId])
  return row
}

function preflight(config: PlatformConfig, site: Snapshot): DeploymentCheck[] {
  return [
    { key: "config", status: config.issues.length ? "fail" : "pass",
      detail: config.issues.length ? "托管服务待配置：" + config.issues.join("；") : "平台托管域名与网关已配置。" },
    { key: "publication", status: site.enabled && site.revision > 0 ? "pass" : "fail",
      detail: !site.enabled ? "请先开启网站公开访问。" : site.revision > 0 ? "已确认发布当前网站版式。" : "请先确认发布网站版式。" },
  ]
}

function deploymentView(config: PlatformConfig, site: Snapshot): SiteDeployment {
  const hostname = platformHostname(site.siteId), checks = preflight(config, site)
  const current = site.hostname === hostname && site.configKey === config.key && site.publicationRevision === site.revision
  checks.push(...(current && site.checks?.some(check => check.key === "dns")
    ? site.checks.filter(check => check.key === "dns" || check.key === "https")
    : [{ key: "dns" as const, status: "pending" as const, detail: "等待检查平台域名解析。" },
      { key: "https" as const, status: "pending" as const, detail: "等待检查 HTTPS 证书与网站首页。" }]))
  const status = config.issues.length ? "unconfigured" : !site.enabled || site.revision < 1 ? "unpublished"
    : current && site.status === "live" && checks.every(check => check.status === "pass") ? "live" : "pending"
  return { siteId: site.siteId, status, hostname, url: hostname ? "https://" + hostname : null,
    checkedAt: current ? site.checkedAt : null, checks }
}

export async function getSiteDeployment(scope: PremiumScope): Promise<SiteDeployment> {
  await ensureSiteSchema()
  const config = await platformHostingConfig()
  return withPremiumBrandTransaction(scope, async db =>
    deploymentView(config, await snapshot(db, await activeSiteId(db, scope, false))))
}

async function resolvePlatformAddresses(hostname: string): Promise<string[]> {
  const records = await Promise.allSettled([resolve4(hostname), resolve6(hostname)])
  const addresses: string[] = []
  for (const record of records) {
    if (record.status === "fulfilled") addresses.push(...record.value)
    else if (!["ENODATA", "ENOTFOUND"].includes(record.reason?.code)) throw new Error("DNS 查询暂时失败，请稍后重试。")
  }
  return addresses
}

/** Standard TLS validation with a socket pinned to an already checked DNS address; no redirects. */
export function probePlatformHttps(
  hostname: string, address: string, siteId: string, transport: typeof httpsRequest = httpsRequest,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const family = isIP(address)
    const lookup: LookupFunction = (_hostname, options, callback) => {
      if (typeof options === "object" && options.all) callback(null, [{ address, family }])
      else callback(null, address, family)
    }
    const req = transport({ hostname, port: 443, path: "/", method: "GET", lookup,
      servername: hostname, rejectUnauthorized: true, agent: false,
      signal: AbortSignal.timeout(12_000),
      headers: { accept: "text/html", "user-agent": "Shitu-Site-Deployment/1.0" },
    }, response => {
      if (response.statusCode !== 200 || response.headers[siteIdentityHeader] !== siteId
        || !String(response.headers["content-type"] || "").includes("text/html")) {
        response.destroy()
        reject(new Error("HTTPS 首页未返回当前站点，请检查网关 Host 转发与站点发布状态。"))
        return
      }
      let bytes = 0
      response.on("data", chunk => {
        bytes += Buffer.byteLength(chunk)
        if (bytes > 4_000_000) response.destroy(new Error("网站首页超过上线检查大小限制。"))
      })
      response.on("end", () => bytes > 0 ? resolve() : reject(new Error("网站首页为空。")))
      response.on("error", reject)
      response.on("aborted", () => reject(new Error("网站首页传输中断。")))
    })
    req.on("error", error => {
      const code = String((error as NodeJS.ErrnoException).code || "").replace(/[^A-Z_0-9]/g, "").slice(0, 64)
      reject(new Error("HTTPS 连接或证书校验未通过" + (code ? "（" + code + "）" : "") + "，请检查通配证书、443 端口与网关。"))
    })
    req.end()
  })
}

export async function checkPlatformNetwork(
  hostname: string, siteId: string, allowed: string[],
  network: DeploymentNetwork = { resolve: resolvePlatformAddresses, probe: probePlatformHttps },
): Promise<DeploymentCheck[]> {
  let addresses: string[]
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const raw = await Promise.race([network.resolve(hostname), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("DNS 查询超时，请稍后重试。")), 5_000)
    })])
    addresses = [...new Set(raw.map(value => normalizeAddress(value)))] as string[]
    if (!addresses.length || addresses.length > 16 || addresses.some(address => !address || !allowed.includes(address))) {
      throw new Error("域名 A/AAAA 尚未全部指向已配置网关；请检查通配解析和多余记录。")
    }
  } catch (error) {
    return [{ key: "dns", status: "fail", detail: error instanceof Error ? error.message : "DNS 查询失败。" },
      { key: "https", status: "pending", detail: "域名解析通过后再检查 HTTPS。" }]
  } finally { clearTimeout(timer) }
  const results = await Promise.allSettled(addresses.map(address => network.probe(hostname, address, siteId)))
  const failed = results.find(result => result.status === "rejected")
  return [{ key: "dns", status: "pass", detail: "域名解析已指向已配置网关。" },
    failed?.status === "rejected"
      ? { key: "https", status: "fail", detail: failed.reason instanceof Error ? failed.reason.message : "HTTPS 检查失败。" }
      : { key: "https", status: "pass", detail: "所有解析地址的 HTTPS 证书和当前网站首页均通过检查。" }]
}

async function runDeployment(scope: PremiumScope, network?: DeploymentNetwork, retryOnly = false): Promise<SiteDeployment | null> {
  await ensureSiteSchema()
  const config = await platformHostingConfig(), checkId = randomUUID()
  const started = await withPremiumBrandTransaction(scope, async db => {
    const site = await snapshot(db, await activeSiteId(db, scope, false))
    if (retryOnly && !(await db.query(`SELECT 1 FROM geo_premium_site_deployments WHERE site_id=$1
      AND status='pending' AND checked_at<=statement_timestamp()-interval '5 minutes'`, [site.siteId])).rowCount) return null
    const checks = preflight(config, site), hostname = platformHostname(site.siteId)
    await db.query(`INSERT INTO geo_premium_site_deployments
      (site_id,hostname,status,config_key,publication_revision,check_id,checks,checked_at)
      VALUES($1,$2,'pending',$3,$4,$5,$6,statement_timestamp())
      ON CONFLICT(site_id) DO UPDATE SET hostname=excluded.hostname,status='pending',config_key=excluded.config_key,
        publication_revision=excluded.publication_revision,check_id=excluded.check_id,checks=excluded.checks,
        checked_at=excluded.checked_at,updated_at=statement_timestamp()`,
    [site.siteId, hostname, config.key, site.revision, checkId, JSON.stringify(checks)])
    return { site, checks, hostname }
  })
  if (!started) return null
  if (!started.hostname || started.checks.some(check => check.status !== "pass")) return getSiteDeployment(scope)
  const checks = [...started.checks, ...await checkPlatformNetwork(started.hostname, started.site.siteId, config.addresses, network)]
  const currentConfig = await platformHostingConfig()
  return withPremiumBrandTransaction(scope, async db => {
    const site = await snapshot(db, await activeSiteId(db, scope, false))
    // A late request cannot mark another attempt, changed publication or revoked site as live.
    if (site.checkId === checkId && site.enabled && site.revision === started.site.revision && currentConfig.key === config.key) {
      await db.query(`UPDATE geo_premium_site_deployments SET status=$3,checks=$4,checked_at=statement_timestamp(),
        updated_at=statement_timestamp() WHERE site_id=$1 AND check_id=$2`,
      [site.siteId, checkId, checks.every(check => check.status === "pass") ? "live" : "pending", JSON.stringify(checks)])
    }
    return deploymentView(currentConfig, await snapshot(db, site.siteId))
  })
}

export async function deploySite(scope: PremiumScope, network?: DeploymentNetwork): Promise<SiteDeployment> {
  return (await runDeployment(scope, network))!
}

export async function reconcilePendingSiteDeployments(limit = 3, network?: DeploymentNetwork) {
  const result = { checked: 0, live: 0, failed: 0 }
  if (process.env.PREMIUM_PLATFORM_RECONCILE_ENABLED !== "true" || (await platformHostingConfig()).issues.length) return result
  await ensureSiteSchema()
  const { rows } = await paymentStorePool().query<PremiumScope & { siteId: string }>(`
    SELECT p.owner_user_id AS "ownerUserId",p.client_id AS "clientId",p.id AS "siteId"
    FROM geo_premium_site_deployments d JOIN geo_premium_public_sites_v1 p ON p.id=d.site_id AND p.enabled
    JOIN geo_premium_site_layouts l ON l.site_id=p.id AND l.revision>0
    JOIN geo_workspace_clients w ON w.user_id=p.owner_user_id AND w.id=p.client_id AND w.deleted_at IS NULL
    WHERE d.status='pending' AND d.checked_at<=statement_timestamp()-interval '5 minutes' AND EXISTS (
      SELECT 1 FROM geo_premium_subscriptions s WHERE s.owner_user_id=p.owner_user_id AND s.client_id=p.client_id
        AND (s.expires_at IS NULL OR s.expires_at>statement_timestamp()))
    ORDER BY d.checked_at,d.site_id LIMIT $1`, [Math.max(1, Math.min(5, Math.floor(limit) || 3))])
  const attempts = await Promise.allSettled(rows.map(scope => runDeployment(scope, network, true)))
  for (const attempt of attempts) {
    if (attempt.status === "rejected") result.failed++
    else if (attempt.value) {
      result.checked++
      if (attempt.value.status === "live") result.live++
    }
  }
  return result
}
