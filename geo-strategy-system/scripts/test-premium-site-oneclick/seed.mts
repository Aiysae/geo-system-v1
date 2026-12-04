import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"

const privateDir = process.env.LIVE_SITE_PRIVATE_DIR!
const root = path.resolve(process.cwd(), "..")
assert.equal(privateDir, path.join(root, "private"))
assert.equal(process.cwd(), path.join(root, "app"))
assert.equal(new URL(process.env.DATABASE_URL!).hostname, "127.0.0.1")
assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/geo_site_oneclick_live")
assert.equal(new URL(process.env.REDIS_URL!).hostname, "127.0.0.1")
assert.ok(!existsSync(".env.local"))
const save = (name: string, value: unknown) => {
  const file = path.join(privateDir, name)
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 })
  chmodSync(file, 0o600)
}

if (process.argv.includes("--worker-ready")) {
  const { getDurableTaskWorkerHeartbeats } = await import("../../src/lib/task-queue")
  let ready = false
  for (let attempt = 0; attempt < 120; attempt++) {
    const heartbeats = await getDurableTaskWorkerHeartbeats()
    if (heartbeats.length) { save("worker-heartbeat.json", { checkedAt: new Date().toISOString(), heartbeats }); ready = true; break }
    await delay(500)
  }
  assert.ok(ready, "Independent BullMQ worker did not report a heartbeat")
  console.log("Independent BullMQ worker heartbeat verified.")
  process.exit(0)
}

const { createUser, getUserByEmail, authenticateUser, createSession } = await import("../../src/lib/auth")
const { createWorkspaceClient } = await import("../../src/lib/workspace-store")
const { activatePremiumSubscription } = await import("../../src/lib/premium/store")
const { adjustCreditsByAdmin, getCredits } = await import("../../src/lib/credits")
const { listCreditLedgerForUser } = await import("../../src/lib/credit-ledger")
const accountFile = path.join(privateDir, "account.json")
const account = existsSync(accountFile) ? JSON.parse(readFileSync(accountFile, "utf8")) : {
  email: "site-demo@local-real-model.invalid", operatorEmail: "operator@local-real-model.invalid", password: `LiveSite-${randomBytes(24).toString("base64url")}!9`,
}
save("account.json", account)
const operator = await getUserByEmail(account.operatorEmail) || await createUser({ email: account.operatorEmail, password: account.password, name: "本机演示管理员", emailVerifiedAt: new Date().toISOString() })
const owner = await getUserByEmail(account.email) || await createUser({ email: account.email, password: account.password, name: "势途 GEO 本机验收", emailVerifiedAt: new Date().toISOString() })
await authenticateUser(account.email, account.password)
const source = JSON.parse(readFileSync(path.join(privateDir, "mingkang-snapshot.json"), "utf8"))
const brand = { id: "mingkang-oneclick-local", name: "浙江明康工程咨询有限公司", legalEntity: "浙江明康工程咨询有限公司" }
if (!existsSync(path.join(privateDir, "baseline.json"))) {
  const ordinary = await getCredits(owner.id)
  if (ordinary) await adjustCreditsByAdmin({ userId: owner.id, operatorUserId: operator.id, operationId: "LOCAL-REAL-MODEL-DEMO-BASELINE", delta: -ordinary })
  await createWorkspaceClient(owner.id, { ...source.core, ...Object.assign({}, ...source.sections.map((s: {data: object}) => s.data)), id: brand.id, name: brand.name, website: "https://zjmkgczx.com" })
  const subscription = await activatePremiumSubscription({ scope: { ownerUserId: owner.id, clientId: brand.id },
    contractRef: "LOCAL-REAL-MODEL-DEMO-CONTRACT", paymentReference: "LOCAL-REAL-MODEL-DEMO-NO-REAL-PAYMENT",
    termsVersion: "signed-9300", paidCents: 930000, verifiedByUserId: operator.id })
  assert.equal(await getCredits(owner.id), 0)
  assert.deepEqual(subscription.balances.credits, { granted: 60000, available: 60000, held: 0, spent: 0, expired: 0 })
  save("baseline.json", { createdAt: new Date().toISOString(), mode: "LOCAL-REAL-MODEL-DEMO", realPayment: false,
    note: "本机演示开通：paidCents 是现有订阅接口所需的演示数据，不表示真实付款或到账。",
    ownerUserId: owner.id, operatorUserId: operator.id, brand, ordinary: await getCredits(owner.id), ordinaryLedger: await listCreditLedgerForUser(owner.id),
    subscription, knowledgeAssets: source.sections.find((s: {section:string}) => s.section === "knowledgeBase")?.data.knowledgeBase.assets.length })
}
const session = await createSession(owner.id)
const origin = process.env.PUBLIC_APP_URL!
save("browser.json", { origin, evidence: path.join(root, "evidence"), brand, ownerUserId: owner.id, cookies: { owner: "geo_session=" + session.cookieValue }, expiresAt: session.expiresAt.toISOString() })
save("storage-state.json", { cookies: [{ name: "geo_session", value: session.cookieValue, domain: "127.0.0.1", path: "/", expires: Math.floor(session.expiresAt.getTime() / 1000), httpOnly: true, secure: false, sameSite: "Lax" }], origins: [] })
console.log("Local demo account ready; initial ordinary credits 0, premium credits 60000, no real payment. Private browser state saved.")
process.exit(0)
