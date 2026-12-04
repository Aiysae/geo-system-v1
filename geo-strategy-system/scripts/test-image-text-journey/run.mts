// Run only with: bash scripts/test-premium-journey.sh --image-text
import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import { closeSync, existsSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { randomUUID } from "node:crypto"
import { createRequire } from "node:module"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import sharp from "sharp"
import JSZip from "jszip"
import type { BackgroundJobRecord } from "../../src/types"
import type { ImageTextItem } from "../../src/types/image-text-production"
import type * as DocumentFixtures from "../fixtures/image-text/documents"
import { verifyWholeImageJourney } from "./whole.mjs"

const require = createRequire(import.meta.url)
const { singleDocumentFixture } = require("../fixtures/image-text/documents.ts") as typeof DocumentFixtures

assert.match(path.basename(process.cwd()), /^geo-premium-journey\./)
assert.equal(new URL(process.env.DATABASE_URL!).hostname, "127.0.0.1")
assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/geo_premium_journey")
assert.equal(new URL(process.env.REDIS_URL!).hostname, "127.0.0.1")
assert.equal(process.env.DASHSCOPE_API_KEY, "fixture-only")
assert.ok(!existsSync(".env.local") && !existsSync(".data"))
const evidence = process.env.PREMIUM_FIXTURE_EVIDENCE!
assert.ok(evidence && path.isAbsolute(evidence))
process.env.ARTICLE_MEDIA_ASSETS_DIR = path.join(process.cwd(), "fixture-assets")
const { createUser, createSession } = await import("../../src/lib/auth")
const { createWorkspaceClient } = await import("../../src/lib/workspace-store")
const { getCredits, adjustCreditsByAdmin } = await import("../../src/lib/credits")
const { listCreditLedgerForUser } = await import("../../src/lib/credit-ledger")
const { activatePremiumSubscription, getPremiumSubscription } = await import("../../src/lib/premium/store")
const { paymentStorePool } = await import("../../src/lib/payment-store")
const probe = createServer().listen(0, "127.0.0.1")
await once(probe, "listening")
const address = probe.address()
assert.ok(address && typeof address !== "string")
await new Promise<void>(resolve => probe.close(() => resolve()))
const origin = "http://127.0.0.1:" + address.port
let next: ChildProcess | undefined
const passed: string[] = []
const pass = (message: string) => { passed.push(message); console.log("PASS", message) }
type ItemResponse = { item: ImageTextItem; job: BackgroundJobRecord | null }
async function api<T = ItemResponse>(route: string, cookie: string, body?: unknown, method?: string, statuses = [200]) {
  const response = await fetch(origin + route, { method: method || (body === undefined ? "GET" : "POST"),
    headers: { cookie, origin, ...(body instanceof FormData ? {} : { "Content-Type": "application/json" }) },
    body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(300_000) })
  const raw = await response.text()
  assert.ok(statuses.includes(response.status), `${route}: ${response.status} ${raw.slice(0, 600)}`)
  return JSON.parse(raw) as T
}
async function stopNext() {
  if (!next?.pid || next.exitCode !== null || next.signalCode !== null) return
  const exited = once(next, "exit")
  process.kill(-next.pid, "SIGTERM")
  const timer = setTimeout(() => { try { process.kill(-next!.pid!, "SIGKILL") } catch { /* exited */ } }, 5000)
  try { await exited } finally { clearTimeout(timer) }
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { void stopNext().finally(() => process.exit(1)) })
const logs = () => existsSync("image-text-provider.jsonl")
  ? readFileSync("image-text-provider.jsonl", "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as { kind: string; topic?: string; size?: string }) : []

try {
  writeFileSync("provider-document.json", JSON.stringify(singleDocumentFixture))
  writeFileSync("provider-image.png", await sharp({ create: { width: 1080, height: 1440, channels: 3, background: "#aac6d1" } }).png().toBuffer())
  writeFileSync("provider-qr.jpg", readFileSync("scripts/fixtures/image-text/ai-background-with-qr.jpg"))
  const owner = await createUser({ email: "image-text-owner@fixture.invalid", password: "FixtureImageText42" })
  const foreign = await createUser({ email: "image-text-other@fixture.invalid", password: "FixtureImageText42" })
  const cookie = "geo_session=" + (await createSession(owner.id)).cookieValue
  const foreignCookie = "geo_session=" + (await createSession(foreign.id)).cookieValue
  const scope = { ownerUserId: owner.id, clientId: "image-text-fixture" }
  await createWorkspaceClient(owner.id, { id: scope.clientId, name: "隔离工程咨询", ourBrand: "隔离工程咨询", industry: "咨询",
    knowledgeBase: { assets: [{ id: "fixture-fact", kind: "product", title: "交付清单", content: "提供前期研究、实施协调与交付清单核验。", status: "verified", evidenceLevel: "primary" }] } })
  await activatePremiumSubscription({ scope, contractRef: "IMAGE-TEXT-FIXTURE", paymentReference: "IMAGE-TEXT-RECEIPT",
    termsVersion: "signed-9300", paidCents: 930000, verifiedByUserId: "fixture-operator" })
  await adjustCreditsByAdmin({ userId: owner.id, operatorUserId: "fixture-operator", operationId: randomUUID(), delta: -await getCredits(owner.id) })
  const journal = await listCreditLedgerForUser(owner.id)
  const balance = async (spent: number, held = 0) => {
    assert.deepEqual((await getPremiumSubscription(scope))!.balances.credits, { granted: 60000, available: 60000 - spent - held, held, spent, expired: 0 })
    assert.equal(await getCredits(owner.id), 0)
    assert.deepEqual(await listCreditLedgerForUser(owner.id), journal)
  }
  const log = openSync("fixture-next.log", "a")
  next = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--webpack", "-H", "127.0.0.1", "-p", String(address.port)], {
    detached: true, stdio: ["ignore", log, log], env: { ...process.env, NODE_ENV: "development", PORT: String(address.port),
      GEO_INTERNAL_BASE_URL: origin, NODE_OPTIONS: `--require ${JSON.stringify(path.resolve("scripts/test-image-text-journey/provider.cjs"))}` },
  })
  closeSync(log)
  for (let attempt = 0; ; attempt++) {
    assert.ok(attempt < 120 && next.exitCode === null, "Next startup failed")
    try { if ((await fetch(origin + "/api/desktop/health")).ok) break } catch { /* startup */ }
    await delay(500)
  }
  const waitItem = async (id: string, expected: string) => {
    const deadline = Date.now() + 300_000
    while (true) {
      const state = await api("/api/image-text/" + id, cookie)
      if (state.job && !["queued", "running"].includes(state.job.status)) {
        assert.equal(state.job.status, expected, JSON.stringify(state).slice(0, 700)); return state
      }
      assert.ok(Date.now() < deadline, "Image-text task timeout")
      await delay(300)
    }
  }
  const create = (topic: string, requestId = randomUUID()) => api("/api/image-text", cookie, { clientId: scope.clientId, topic, mode: "single", generationMode: "template", requestId }, "POST", [200, 202])
  await balance(0)
  const requestId = randomUUID()
  const [first, duplicate] = await Promise.all([create("如何核验工程咨询交付范围？", requestId), create("如何核验工程咨询交付范围？", requestId)])
  assert.equal(first.item.id, duplicate.item.id)
  assert.equal(first.job?.id, duplicate.job?.id)
  let completed = (await waitItem(first.item.id, "succeeded")).item
  assert.equal(completed.document?.pages.length, 8)
  assert.equal(completed.renderedVersion, completed.version)
  assert.equal(logs().filter(call => call.kind === "text").length, 1)
  await balance(5)
  await create("如何核验工程咨询交付范围？", requestId)
  await balance(5)
  await api("/api/image-text/" + completed.id, foreignCookie, undefined, "GET", [403, 404])
  await api("/api/background-jobs", cookie, { kind: "imageTextGeneration", clientId: scope.clientId, requestId: randomUUID(), payload: { itemId: completed.id } }, "POST", [400])
  await api("/api/image-text/run", cookie, { itemId: completed.id, requestId }, "POST", [403])
  pass("real API + Chromium: 8 images; simultaneous requests and completed replay charge 5 once; ordinary balance stays zero; direct worker/generic entry and foreign user denied")

  const firstAssets = completed.document!.pages.map(page => page.renderedAssetId)
  const edited = structuredClone(completed.document!)
  edited.pages[0].title = "先核对项目的交付范围"
  edited.caption += "\n这是已保存后的本地修改。"
  completed = (await api(`/api/image-text/${completed.id}`, cookie, { version: completed.version, document: edited }, "PATCH")).item
  await api(`/api/image-text/${completed.id}`, cookie, { version: completed.version - 1, document: edited }, "PATCH", [409])
  completed = (await api(`/api/image-text/${completed.id}/render`, cookie, { version: completed.version })).item
  assert.notEqual(completed.document!.pages[0].renderedAssetId, firstAssets[0])
  assert.deepEqual(completed.document!.pages.slice(1).map(page => page.renderedAssetId), firstAssets.slice(1))
  assert.equal(logs().filter(call => call.kind === "text").length, 1)
  await balance(5)
  const archiveResponse = await fetch(`${origin}/api/image-text/${completed.id}/download?version=${completed.version}`, { headers: { cookie } })
  assert.equal(archiveResponse.status, 200)
  const archive = Buffer.from(await archiveResponse.arrayBuffer())
  writeFileSync(path.join(evidence, "eight-pages.zip"), archive)
  const zip = await JSZip.loadAsync(archive)
  assert.equal(Object.keys(zip.files).filter(name => /\.(png|jpg)$/.test(name)).length, 8)
  assert.match(await zip.file("发布文案.txt")!.async("string"), /本地修改/)
  const cover = await zip.file(Object.keys(zip.files).find(name => name.startsWith("01-"))!)!.async("nodebuffer")
  assert.deepEqual(await sharp(cover).metadata().then(meta => [meta.width, meta.height]), [1080, 1440])
  writeFileSync(path.join(evidence, "edited-cover.jpg"), cover)
  pass("manual text edits enforce version conflicts; only changed page re-renders; ordered ZIP and caption download are free")

  const failed = await create("模型失败样本")
  await waitItem(failed.item.id, "failed")
  await balance(5)
  pass("invalid model document fails and returns the entire 5-credit hold")

  const imageRequestId = randomUUID()
  writeFileSync("image-text-hold-image", "hold")
  const imageCount = logs().filter(call => call.kind === "image").length
  const imageBody = { version: completed.version, pageId: "page-1", requestId: imageRequestId, prompt: "测试建筑背景" }
  const imageJob = await api(`/api/image-text/${completed.id}/images`, cookie, imageBody, "POST", [202])
  for (let attempt = 0; logs().filter(call => call.kind === "image").length === imageCount; attempt++) {
    assert.ok(attempt < 300, "Image provider did not start"); await delay(200)
  }
  await balance(5, 1)
  const removed = { ...completed.document!, coverPageId: "page-2", pages: completed.document!.pages.slice(1) }
  await api(`/api/image-text/${completed.id}`, cookie, { version: completed.version, document: removed }, "PATCH", [409])
  unlinkSync("image-text-hold-image")
  const waitImage = async (id: string, expected: string) => {
    for (let attempt = 0; ; attempt++) {
      const job = await api<BackgroundJobRecord>("/api/background-jobs/" + id, cookie)
      if (!["queued", "running"].includes(job.status)) { assert.equal(job.status, expected, JSON.stringify(job)); break }
      assert.ok(attempt < 600, "Image task timeout"); await delay(200)
    }
  }
  await waitImage(imageJob.job!.id, "succeeded")
  completed = (await api(`/api/image-text/${completed.id}`, cookie)).item
  const repeatedImage = await api(`/api/image-text/${completed.id}/images`, cookie, imageBody)
  assert.equal(repeatedImage.job!.id, imageJob.job!.id)
  await balance(6)
  const badImage = await api(`/api/image-text/${completed.id}/images`, cookie, { version: completed.version, pageId: "page-2", requestId: randomUUID(), prompt: "失败配图" }, "POST", [202])
  await waitImage(badImage.job!.id, "failed")
  await balance(6)
  assert.ok(logs().filter(call => call.kind === "image").every(call => call.size === "1080*1440"))
  pass("one saved background costs 1 once; failed background releases; pending page deletion is blocked")

  const imageCallsBeforeQr = logs().filter(call => call.kind === "image").length
  const assetCount = async () => (await paymentStorePool().query("SELECT count(*)::int AS n FROM geo_article_media_assets_v1 WHERE owner_user_id=$1", [owner.id])).rows[0].n
  const assetsBeforeQr = await assetCount()
  const qrRequestId = randomUUID()
  const qrJob = await api(`/api/image-text/${completed.id}/images`, cookie, { version: completed.version, pageId: "page-1", requestId: qrRequestId, prompt: "二维码背景样本" }, "POST", [202])
  await waitImage(qrJob.job!.id, "failed")
  const rejectedQr = (await api(`/api/image-text/${completed.id}`, cookie)).item
  assert.match(rejectedQr.imageTasks.find(task => task.requestId === qrRequestId)!.error!, /疑似二维码.*积分将退回/)
  assert.equal(rejectedQr.version, completed.version)
  assert.deepEqual(rejectedQr.document, completed.document)
  assert.deepEqual(rejectedQr.assetIds, completed.assetIds)
  assert.equal(await assetCount(), assetsBeforeQr, "QR output must not be stored as an orphan asset")
  assert.equal(logs().filter(call => call.kind === "image").length, imageCallsBeforeQr + 1, "QR rejection does not regenerate")
  await balance(6)
  const qrReceipt = (await paymentStorePool().query("SELECT status,credits FROM geo_premium_operations WHERE owner_user_id=$1 AND request_id=$2", [owner.id, qrRequestId])).rows
  assert.deepEqual(qrReceipt, [{ status: "released", credits: 1 }])
  const uploadForm = new FormData()
  uploadForm.set("clientId", scope.clientId)
  uploadForm.append("files", new Blob([readFileSync("provider-qr.jpg")], { type: "image/jpeg" }), "user-supplied-qr.jpg")
  const uploadedQr = await api<{ assets: Array<{ id: string }> }>("/api/image-text/assets", cookie, uploadForm, "POST", [201])
  assert.ok(uploadedQr.assets[0]?.id, "the AI-only check does not block manual uploads")
  const manualBackground = structuredClone(completed.document!)
  manualBackground.pages[1].backgroundAssetId = uploadedQr.assets[0].id
  completed = (await api(`/api/image-text/${completed.id}`, cookie, { version: completed.version, document: manualBackground }, "PATCH")).item
  completed = (await api(`/api/image-text/${completed.id}/render`, cookie, { version: completed.version })).item
  assert.equal(completed.document!.pages[1].backgroundAssetId, uploadedQr.assets[0].id)
  await balance(6)
  pass("real unreadable QR output fails before storage with one provider request and releases 1 credit; previous background/version remain intact; same image manually uploads and renders for free")

  const recovery = await create("排版恢复验收主题")
  const interrupted = (await waitItem(recovery.item.id, "failed")).item
  assert.ok(interrupted.document, "the text document survives a render failure")
  await balance(6)
  await api(`/api/image-text/${interrupted.id}/render`, cookie, { version: interrupted.version }, "POST", [409])
  const fixed = structuredClone(interrupted.document!)
  fixed.pages[2] = { ...singleDocumentFixture.pages[2], brandName: fixed.brandName }
  await api(`/api/image-text/${interrupted.id}`, cookie, { version: interrupted.version, document: fixed }, "PATCH")
  const textCallsBeforeRetry = logs().filter(call => call.kind === "text").length
  await api(`/api/image-text/${interrupted.id}`, cookie, { action: "retry", requestId: randomUUID() }, "PATCH", [202])
  const recovered = (await waitItem(interrupted.id, "succeeded")).item
  assert.equal(recovered.document!.pages.length, 8)
  assert.equal(recovered.renderedVersion, recovered.version)
  assert.equal(logs().filter(call => call.kind === "text").length, textCallsBeforeRetry)
  await balance(11)
  pass("render failure releases 5; retry reserves 5 once and resumes the saved document with zero new text-model calls")

  const onePage = { ...completed.document!, pages: [completed.document!.pages[0]], coverPageId: "page-1" }
  completed = (await api(`/api/image-text/${completed.id}`, cookie, { version: completed.version, document: onePage }, "PATCH")).item
  const highResponse = await fetch(`${origin}/api/image-text/${completed.id}/download?scale=2&version=${completed.version}`, { headers: { cookie } })
  assert.equal(highResponse.status, 200)
  const highZip = await JSZip.loadAsync(await highResponse.arrayBuffer())
  const highImage = await highZip.file(Object.keys(highZip.files).find(name => name.endsWith(".png"))!)!.async("nodebuffer")
  assert.deepEqual(await sharp(highImage).metadata().then(meta => [meta.width, meta.height]), [2160, 2880])
  writeFileSync(path.join(evidence, "high-resolution.png"), highImage)
  await balance(11)
  pass("2x export is 2160x2880 and does not write an upscaled asset or change credits")
  await verifyWholeImageJourney({ origin, cookie, ownerId: owner.id, evidence,
    request: <T,>(route: string, body?: unknown, method?: string, statuses?: number[]) => api<T>(route, cookie, body, method, statuses), pass })
  const receipts = (await paymentStorePool().query("SELECT action,status,credits,request_id FROM geo_premium_operations WHERE owner_user_id=$1 ORDER BY created_at", [owner.id])).rows
  writeFileSync(path.join(evidence, "acceptance.json"), JSON.stringify({ passed, receipts, modelCalls: logs(), balance: (await getPremiumSubscription(scope))!.balances.credits, ordinaryCredits: await getCredits(owner.id) }, null, 2))
  console.log("Evidence:", evidence)
} finally {
  if (existsSync("image-text-hold-image")) unlinkSync("image-text-hold-image")
  await stopNext()
  if (existsSync("fixture-next.log")) writeFileSync(path.join(evidence, "fixture-next.log"), readFileSync("fixture-next.log"))
  if (existsSync("image-text-provider.jsonl")) writeFileSync(path.join(evidence, "provider.jsonl"), readFileSync("image-text-provider.jsonl"))
  await paymentStorePool().end()
  const state = globalThis as typeof globalThis & { __geoSystemRedisClient?: { close(): Promise<void> }; __geoWorkspacePool?: { end(): Promise<void> } }
  await state.__geoSystemRedisClient?.close()
  await state.__geoWorkspacePool?.end()
}
