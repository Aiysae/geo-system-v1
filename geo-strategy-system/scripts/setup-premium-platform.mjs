#!/usr/bin/env node
import { readFile, writeFile, mkdir, stat } from "node:fs/promises"
import { isIP } from "node:net"
import { resolve } from "node:path"
import { fileURLToPath, pathToFileURL, domainToASCII } from "node:url"
import { spawn } from "node:child_process"

export function setupConfig(env = process.env) {
  const domain = domainToASCII(String(env.PREMIUM_PLATFORM_DOMAIN || "").trim().toLowerCase())
  if (domain.length > 218 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) {
    throw new Error("Set PREMIUM_PLATFORM_DOMAIN to the dedicated platform subdomain, without a wildcard.")
  }
  const addresses = [...new Set(String(env.PREMIUM_PLATFORM_GATEWAY_IPS || "").split(",").map(ip => ip.trim()).filter(Boolean))]
  if (!addresses.length || addresses.length > 16 || addresses.some(ip => !isIP(ip))) {
    throw new Error("Set PREMIUM_PLATFORM_GATEWAY_IPS to 1–16 public gateway IPs.")
  }
  const records = addresses.map(content => ({ name: "*." + domain, type: isIP(content) === 4 ? "A" : "AAAA", content, ttl: 300, proxied: false }))
  return { domain, addresses, records, certName: "geo-platform-" + domain }
}

export async function protectedSecret(path) {
  if (!path) throw new Error("A credential file path is required.")
  const details = await stat(path)
  if (!details.isFile() || (details.mode & 0o077)) throw new Error("Credential file must be a regular file with mode 600 or 400.")
  return (await readFile(path, "utf8")).trim()
}

/** Never overwrites/deletes existing records. Repeating a successful run creates nothing. */
export async function applyCloudflareDns(config, env = process.env, fetcher = fetch) {
  if (env.PREMIUM_PLATFORM_DNS_WRITE !== "true") throw new Error("DNS writes require PREMIUM_PLATFORM_DNS_WRITE=true and --apply-dns.")
  if (!/^[a-f0-9]{32}$/i.test(env.CLOUDFLARE_ZONE_ID || "")) throw new Error("CLOUDFLARE_ZONE_ID is required.")
  const token = await protectedSecret(env.CLOUDFLARE_API_TOKEN_FILE)
  if (!/^[A-Za-z0-9_-]{20,200}$/.test(token)) throw new Error("The Cloudflare token file has an invalid format.")
  const api = async (path, body) => {
    const response = await fetcher("https://api.cloudflare.com/client/v4" + path, {
      method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    const value = await response.json()
    if (!response.ok || value.success !== true) throw new Error("Cloudflare request failed (HTTP " + response.status + ").")
    return value
  }
  const zonePath = "/zones/" + env.CLOUDFLARE_ZONE_ID
  const zone = (await api(zonePath)).result?.name
  if (typeof zone !== "string" || !(config.domain === zone || config.domain.endsWith("." + zone))) {
    throw new Error("Platform domain is outside the configured Cloudflare zone.")
  }
  const page = await api(zonePath + "/dns_records?" + new URLSearchParams({ name: "*." + config.domain, per_page: "100" }))
  if (!Array.isArray(page.result) || (page.result_info?.total_pages || 1) > 1) throw new Error("Unexpected Cloudflare DNS list response.")
  const existing = page.result
  const sameAddress = (a, b) => a.type === b.type && a.name === b.name
    && (a.type === "AAAA" ? new URL("http://[" + a.content + "]").hostname === new URL("http://[" + b.content + "]").hostname : a.content === b.content)
  if (existing.some(record => !config.records.some(wanted => sameAddress(record, wanted)) || record.proxied !== false)) {
    throw new Error("Existing wildcard DNS differs from the plan; review it before applying. No records changed.")
  }
  let created = 0
  for (const record of config.records) {
    if (existing.some(current => sameAddress(current, record))) continue
    await api(zonePath + "/dns_records", record)
    created++
  }
  return { created, unchanged: config.records.length - created }
}

export function certificateArgs(config, env = process.env) {
  if (env.PREMIUM_PLATFORM_DNS_WRITE !== "true") throw new Error("Certificate DNS-01 writes require PREMIUM_PLATFORM_DNS_WRITE=true and --issue-certificate.")
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(env.CERTBOT_EMAIL || "")) throw new Error("CERTBOT_EMAIL is required.")
  if (!env.CERTBOT_CLOUDFLARE_CREDENTIALS) throw new Error("CERTBOT_CLOUDFLARE_CREDENTIALS is required.")
  return ["certonly", "--dns-cloudflare", "--dns-cloudflare-credentials", resolve(env.CERTBOT_CLOUDFLARE_CREDENTIALS),
    "--dns-cloudflare-propagation-seconds", "60", "--cert-name", config.certName, "--keep-until-expiring",
    "--non-interactive", "--agree-tos", "--email", env.CERTBOT_EMAIL, "-d", "*." + config.domain]
}

async function main() {
  const args = process.argv.slice(2)
  if (args.includes("--help") || args.includes("-h")) {
    console.log(`Usage: node scripts/setup-premium-platform.mjs [--plan|--apply-dns|--issue-certificate] [--output-dir PATH]

--plan                 Default. Generate DNS/Nginx plan files only; no API calls or DNS writes.
--apply-dns            Create missing wildcard A/AAAA in Cloudflare; preserve existing records.
--issue-certificate    Run installed Certbot dns-cloudflare for the wildcard certificate.
--output-dir PATH      Plan directory (default: tmp/premium-platform-setup).

Plan inputs: PREMIUM_PLATFORM_DOMAIN, PREMIUM_PLATFORM_GATEWAY_IPS (comma-separated public IPs).
DNS apply also requires PREMIUM_PLATFORM_DNS_WRITE=true, CLOUDFLARE_ZONE_ID,
  CLOUDFLARE_API_TOKEN_FILE (token-only, mode 600/400).
Certificate issue also requires PREMIUM_PLATFORM_DNS_WRITE=true, CERTBOT_EMAIL,
  CERTBOT_CLOUDFLARE_CREDENTIALS (Certbot INI, mode 600/400).
Install/reload the generated config in the existing Nginx only after the certificate exists.
See docs/deploy/premium-platform-hosting.md for setup, renewal and external acceptance.`)
    return
  }
  const modes = args.filter(arg => ["--plan", "--apply-dns", "--issue-certificate"].includes(arg))
  const outputIndex = args.indexOf("--output-dir")
  const known = new Set([...modes, "--output-dir", ...(outputIndex >= 0 ? [args[outputIndex + 1]] : [])])
  if (modes.length > 1 || args.some(arg => !known.has(arg)) || (outputIndex >= 0 && (!args[outputIndex + 1] || args[outputIndex + 1].startsWith("--")))) {
    throw new Error("Usage: setup-premium-platform.mjs [--plan|--apply-dns|--issue-certificate] [--output-dir PATH]")
  }
  const config = setupConfig()
  const output = resolve(outputIndex >= 0 ? args[outputIndex + 1] : "tmp/premium-platform-setup")
  await mkdir(output, { recursive: true })
  const template = await readFile(fileURLToPath(new URL("../deploy/nginx/premium-platform.conf.example", import.meta.url)), "utf8")
  await writeFile(resolve(output, "premium-platform.conf"), template.replaceAll("sites.example.com", config.domain), { mode: 0o644 })
  await writeFile(resolve(output, "dns-plan.json"), JSON.stringify(config.records, null, 2) + "\n", { mode: 0o644 })
  const mode = modes[0] || "--plan"
  if (mode === "--apply-dns") console.log(JSON.stringify(await applyCloudflareDns(config)))
  else if (mode === "--issue-certificate") {
    const certArgs = certificateArgs(config)
    await protectedSecret(process.env.CERTBOT_CLOUDFLARE_CREDENTIALS)
    await new Promise((done, fail) => {
      const child = spawn("certbot", certArgs, { stdio: "inherit", shell: false })
      child.on("error", fail)
      child.on("exit", code => code === 0 ? done() : fail(new Error("Certbot exited with code " + code)))
    })
  }
  console.log(JSON.stringify({ mode, output, domain: config.domain, dnsRecords: config.records.length,
    next: "After the wildcard certificate exists: review and install premium-platform.conf into existing Nginx, run nginx -t, reload Nginx, and enable the app/worker platform settings. Configure the Certbot renewal deploy hook." }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error instanceof Error ? error.message : "Platform setup failed."); process.exitCode = 1 })
}
