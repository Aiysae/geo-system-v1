import assert from "node:assert/strict"
import type { SiteScope } from "../../src/lib/premium-site/types"
import type { DeploymentNetwork } from "../../src/lib/premium-site/deployment"

const interop = <T,>(module: T & { default?: T }) => module.default ?? module

/** Called only with the isolated acceptance runner's newly created fixture brand. */
export async function verifyDeploymentStore(input: { scope: SiteScope; siteId: string; otherSiteId: string }) {
  assert.equal(new URL(process.env.DATABASE_URL!).hostname, "127.0.0.1")
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/geo_site_oneclick_live")
  assert.match(input.scope.clientId, /^satellite-fixture-/)
  assert.notEqual(input.siteId, input.otherSiteId)
  assert.ok(!process.env.DASHSCOPE_API_KEY && !process.env.DEEPSEEK_API_KEY)
  const { paymentStorePool } = interop(await import("../../src/lib/payment-store"))
  const { deploySite, getSiteDeployment, reconcilePendingSiteDeployments } = interop(await import("../../src/lib/premium-site/deployment"))
  const { bindSiteDomain, readSiteDomain, removeSiteDomain, siteForCustomHostname } = interop(await import("../../src/lib/premium-site/domains"))
  const { customDomainResponse } = interop(await import("../../src/lib/premium-site/domain-routing"))
  const { NextRequest } = await import("next/server")
  const db = paymentStorePool(), scope = { ...input.scope, siteId: input.siteId }, otherScope = { ...input.scope, siteId: input.otherSiteId }
  const keys = ["PREMIUM_PLATFORM_DOMAIN", "PREMIUM_PLATFORM_GATEWAY_IPS", "PREMIUM_PLATFORM_RECONCILE_ENABLED"]
  const previous = new Map(keys.map(key => [key, process.env[key]]))
  const originalSite = (await db.query("SELECT enabled FROM geo_premium_public_sites_v1 WHERE id=$1", [input.siteId])).rows[0]
  const originalLayout = (await db.query("SELECT revision FROM geo_premium_site_layouts WHERE site_id=$1", [input.siteId])).rows[0]
  const subscriptions = (await db.query("SELECT id,expires_at,started_at,terms_version FROM geo_premium_subscriptions WHERE owner_user_id=$1 AND client_id=$2", [scope.ownerUserId, scope.clientId])).rows
  assert.ok(originalSite.enabled && originalLayout.revision > 0 && subscriptions.length === 1)
  assert.equal((await db.query("SELECT 1 FROM geo_premium_site_deployments WHERE site_id=ANY($1::text[])", [[input.siteId, input.otherSiteId]])).rowCount, 0)
  const originalDomain = await readSiteDomain(input.siteId)
  let temporaryDomainId: string | null = null
  let resolves = 0, probes = 0
  const network: DeploymentNetwork = {
    resolve: async () => { resolves++; return ["8.8.8.8"] },
    probe: async (_hostname, ip) => { probes++; assert.equal(ip, "8.8.8.8") },
  }
  const badDns: DeploymentNetwork = { ...network, resolve: async () => { resolves++; return ["127.0.0.1"] } }
  const passed: string[] = []
  try {
    delete process.env.PREMIUM_PLATFORM_DOMAIN
    delete process.env.PREMIUM_PLATFORM_GATEWAY_IPS
    assert.equal((await deploySite(scope, network)).status, "unconfigured")
    assert.equal(resolves + probes, 0)
    process.env.PREMIUM_PLATFORM_DOMAIN = "sites.fixture.example"
    process.env.PREMIUM_PLATFORM_GATEWAY_IPS = "8.8.8.8,1.1.1.1"
    const pending = await deploySite(scope, badDns)
    assert.equal(pending.status, "pending")
    assert.equal(pending.checks.find(check => check.key === "dns")?.status, "fail")
    assert.equal(probes, 0)
    const ready = await deploySite(scope, network)
    assert.equal(ready.status, "live")
    assert.equal(ready.hostname, "s-" + input.siteId + ".sites.fixture.example")
    const beforeRead = resolves + probes
    assert.deepEqual(await getSiteDeployment(scope), ready)
    assert.equal(resolves + probes, beforeRead, "GET does not perform network work")
    const repeated = await deploySite(scope, network)
    assert.equal(repeated.hostname, ready.hostname)
    assert.equal(repeated.status, "live")
    assert.equal((await db.query("SELECT 1 FROM geo_premium_site_deployments WHERE site_id=$1", [input.siteId])).rowCount, 1)
    const second = await deploySite(otherScope, network)
    assert.equal(second.status, "live")
    assert.notEqual(second.hostname, ready.hostname)
    assert.equal((await getSiteDeployment(scope)).hostname, ready.hostname)
    passed.push("configured/unconfigured state, failed DNS stays pending, stable binding, read-only GET, independent site hostnames")

    if (!originalDomain) {
      temporaryDomainId = (await bindSiteDomain(scope, { hostname: input.scope.clientId + ".customer.example", bindingId: null })).id
    }
    const beforeCustom = await readSiteDomain(input.siteId)
    await deploySite(scope, network)
    assert.deepEqual(await readSiteDomain(input.siteId), beforeCustom, "Automatic hosting preserves own-domain binding and challenge")
    await assert.rejects(bindSiteDomain(scope, { hostname: ready.hostname, bindingId: beforeCustom?.id }), error => (error as { status: number }).status === 400)
    await assert.rejects(getSiteDeployment({ ...scope, clientId: scope.clientId + "-foreign" }))
    await assert.rejects(deploySite({ ...scope, ownerUserId: "foreign-owner" }, network))
    assert.equal(await siteForCustomHostname(ready.hostname!), input.siteId)
    assert.equal(await siteForCustomHostname(second.hostname!), input.otherSiteId)
    assert.equal(await siteForCustomHostname("s-" + "f".repeat(32) + ".sites.fixture.example"), null)
    const route = async (path: string, host = ready.hostname!) => {
      const req = new NextRequest("https://" + host + path, { headers: { host,
        "x-geo-custom-site": input.otherSiteId, "x-forwarded-host": second.hostname! } })
      return customDomainResponse(req, new Headers(req.headers))
    }
    const home = await route("/")
    assert.equal(home?.headers.get("x-geo-site-id"), input.siteId)
    assert.ok(home?.headers.get("x-middleware-rewrite")?.endsWith("/premium-public/" + input.siteId))
    for (const path of ["/account", "/api/me", "/api/premium-public/sites/" + input.otherSiteId]) {
      assert.equal((await route(path))?.status, 404)
    }
    passed.push("custom domains preserved, platform suffix reserved, cross-owner/client and private/foreign Host routes denied")

    let enter!: () => void, release!: () => void
    const entered = new Promise<void>(done => { enter = done }), held = new Promise<void>(done => { release = done })
    const oldAttempt = deploySite(scope, { ...network, probe: async () => { enter(); await held; throw new Error("Old failed check") } })
    await entered
    try { assert.equal((await deploySite(scope, network)).status, "live") }
    finally { release() }
    assert.equal((await oldAttempt).status, "live", "Late failed result cannot replace a newer live check")
    await db.query("UPDATE geo_premium_site_layouts SET revision=revision+1 WHERE site_id=$1", [input.siteId])
    assert.equal((await getSiteDeployment(scope)).status, "pending", "A new publication needs a fresh check")
    assert.equal((await deploySite(scope, network)).status, "live")
    process.env.PREMIUM_PLATFORM_GATEWAY_IPS = "8.8.8.8"
    assert.equal((await getSiteDeployment(scope)).status, "pending", "Config changes invalidate stored success")
    assert.equal((await deploySite(scope, network)).status, "live")
    passed.push("concurrent attempt ownership and publication/config changes prevent stale success")

    let enterDisabled!: () => void, releaseDisabled!: () => void
    const started = new Promise<void>(done => { enterDisabled = done }), paused = new Promise<void>(done => { releaseDisabled = done })
    const inFlight = deploySite(scope, { ...network, probe: async () => { enterDisabled(); await paused } })
    await started
    try { await db.query("UPDATE geo_premium_public_sites_v1 SET enabled=false WHERE id=$1", [input.siteId]) }
    finally { releaseDisabled() }
    assert.equal((await inFlight).status, "unpublished")
    assert.equal(await siteForCustomHostname(ready.hostname!), null)
    await db.query("UPDATE geo_premium_public_sites_v1 SET enabled=true WHERE id=$1", [input.siteId])
    await db.query(`UPDATE geo_premium_subscriptions SET terms_version='signed-supplement',
      started_at=statement_timestamp()-interval '1 day',expires_at=statement_timestamp()-interval '1 minute' WHERE id=$1`, [subscriptions[0].id])
    assert.equal(await siteForCustomHostname(ready.hostname!), null)
    await assert.rejects(deploySite(scope, network))
    await db.query("UPDATE geo_premium_subscriptions SET expires_at=$2,started_at=$3,terms_version=$4 WHERE id=$1",
      [subscriptions[0].id, subscriptions[0].expires_at, subscriptions[0].started_at, subscriptions[0].terms_version])
    passed.push("in-flight disable and subscription expiry revoke platform routing without resurrecting a live state")

    await deploySite(scope, badDns)
    process.env.PREMIUM_PLATFORM_RECONCILE_ENABLED = "false"
    assert.deepEqual(await reconcilePendingSiteDeployments(1, network), { checked: 0, live: 0, failed: 0 })
    process.env.PREMIUM_PLATFORM_RECONCILE_ENABLED = "true"
    await db.query("UPDATE geo_premium_site_deployments SET checked_at='1900-01-01T00:00:00Z' WHERE site_id=$1", [input.siteId])
    // Our intentionally old fixture must be the next candidate; never reconcile an existing demo site.
    const first = (await db.query(`SELECT d.site_id FROM geo_premium_site_deployments d
      JOIN geo_premium_public_sites_v1 p ON p.id=d.site_id AND p.enabled
      JOIN geo_premium_site_layouts l ON l.site_id=p.id AND l.revision>0
      JOIN geo_workspace_clients w ON w.user_id=p.owner_user_id AND w.id=p.client_id AND w.deleted_at IS NULL
      WHERE d.status='pending' AND d.checked_at<=statement_timestamp()-interval '5 minutes'
      AND EXISTS(SELECT 1 FROM geo_premium_subscriptions s WHERE s.owner_user_id=p.owner_user_id AND s.client_id=p.client_id
        AND (s.expires_at IS NULL OR s.expires_at>statement_timestamp()))
      ORDER BY d.checked_at,d.site_id LIMIT 1`)).rows[0]
    assert.equal(first?.site_id, input.siteId)
    assert.deepEqual(await reconcilePendingSiteDeployments(1, network), { checked: 1, live: 1, failed: 0 })
    assert.equal((await getSiteDeployment(scope)).status, "live")
    passed.push("worker opt-in and due pending reconciliation reach live without DNS writes or model calls")
    return passed
  } finally {
    await db.query("UPDATE geo_premium_public_sites_v1 SET enabled=$2 WHERE id=$1", [input.siteId, originalSite.enabled])
    await db.query("UPDATE geo_premium_site_layouts SET revision=$2 WHERE site_id=$1", [input.siteId, originalLayout.revision])
    for (const subscription of subscriptions) await db.query("UPDATE geo_premium_subscriptions SET expires_at=$2,started_at=$3,terms_version=$4 WHERE id=$1",
      [subscription.id, subscription.expires_at, subscription.started_at, subscription.terms_version])
    if (temporaryDomainId) await removeSiteDomain(scope, temporaryDomainId)
    await db.query("DELETE FROM geo_premium_site_deployments WHERE site_id=ANY($1::text[])", [[input.siteId, input.otherSiteId]])
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}
