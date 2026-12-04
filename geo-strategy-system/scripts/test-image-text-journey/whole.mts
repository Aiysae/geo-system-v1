import assert from "node:assert/strict"
import { randomUUID, createHash } from "node:crypto"
import { createServer } from "node:http"
import { once } from "node:events"
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import sharp from "sharp"
import JSZip from "jszip"
import type { BackgroundJobRecord } from "../../src/types"
import type { ImageTextItem } from "../../src/types/image-text-production"
import type { ImageTextDocument } from "../../src/types/image-text"

type ItemResponse = { item: ImageTextItem; job: BackgroundJobRecord | null }
type ProviderCall = { kind: string; model?: string; generationMode?: string; prompt?: string; topic?: string; size?: string }
type Request = <T = ItemResponse>(route: string, body?: unknown, method?: string, statuses?: number[]) => Promise<T>
type Options = { origin: string; cookie: string; ownerId: string; evidence: string; request: Request; pass: (message: string) => void }
const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex")
const providerCalls = (): ProviderCall[] => existsSync("image-text-provider.jsonl")
  ? readFileSync("image-text-provider.jsonl", "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : []
const wholeCalls = () => providerCalls().filter(call => call.kind === "image" && call.generationMode === "whole-image")

// A private Unix-socket receiver checks the actual handoff payload and copied
// bytes. It accepts library imports only; no publishing task can be submitted.
async function publishingFixture() {
  const socket = process.env.LOCAL_PUBLISHER_SOCKET!
  assert.ok(socket && path.dirname(socket) === process.cwd())
  type Asset = { id: string; owner: string; name: string; sha256: string }
  type Article = { id: string; title: string; markdown: string; metadata: Record<string, unknown> }
  const assets = new Map<string, Asset>()
  const articles = new Map<string, { article: Article; status: string; sourceKey: string }>()
  const actions: Array<{ owner: string; action: string }> = []
  const server = createServer(async (request, response) => {
    try {
      if (request.url === "/health") { response.end(JSON.stringify({ ok: true, data: { ready: true } })); return }
      assert.equal(request.url, "/command")
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
      const { owner, action, input } = JSON.parse(Buffer.concat(chunks).toString())
      actions.push({ owner, action })
      let data: unknown
      if (action === "asset.register") {
        const root = process.env.LOCAL_PUBLISHER_DATA_DIR || path.join(process.cwd(), ".data/local-publishing")
        const bytes = readFileSync(path.join(root, "incoming", sha(owner).slice(0, 20), input.uploadId))
        const asset = { id: `offline-publish-asset-${assets.size + 1}`, owner, name: input.name, sha256: sha(bytes) }
        assets.set(asset.id, asset); data = asset
      } else if (action === "asset.path") {
        const asset = assets.get(input.id)
        assert.equal(asset?.owner, owner); data = asset
      } else if (action === "article.import.lookup" || action === "article.import") {
        const sourceKey = sha(JSON.stringify([owner, input.source.kind, input.source.id, input.source.version]))
        const existing = articles.get(sourceKey)
        if (existing) data = { ...existing, status: "existing" }
        else if (action === "article.import.lookup") data = null
        else {
          const article = { id: `offline-publish-article-${articles.size + 1}`, title: input.title, markdown: input.markdown,
            metadata: { ...input.metadata, source: input.source } }
          const result = { article, status: "created", sourceKey }
          articles.set(sourceKey, result); data = result
        }
      } else throw new Error("The offline receiver rejects publishing execution: " + action)
      response.setHeader("Content-Type", "application/json")
      response.end(JSON.stringify({ ok: true, data }))
    } catch (error) { response.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) })) }
  })
  server.listen(socket)
  await once(server, "listening")
  return { assets, articles, actions, close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) }
}

export async function verifyWholeImageJourney({ origin, cookie, ownerId, evidence, request, pass }: Options) {
  const { createWorkspaceClient } = await import("../../src/lib/workspace-store")
  const { activatePremiumSubscription, getPremiumSubscription } = await import("../../src/lib/premium/store")
  const { getCredits } = await import("../../src/lib/credits")
  const { listCreditLedgerForUser } = await import("../../src/lib/credit-ledger")
  const { paymentStorePool } = await import("../../src/lib/payment-store")
  const scope = { ownerUserId: ownerId, clientId: "whole-image-fixture" }
  await createWorkspaceClient(ownerId, { id: scope.clientId, name: "隔离整页验收咨询", ourBrand: "隔离整页验收咨询", industry: "咨询",
    knowledgeBase: { assets: [{ id: "whole-fact", kind: "product", title: "虚构交付清单", content: "虚构验收资料：整理需求、协调实施、核验交付清单。未提供客户案例或效果数据。", status: "verified", evidenceLevel: "primary" }] } })
  await activatePremiumSubscription({ scope, contractRef: "WHOLE-IMAGE-FIXTURE", paymentReference: "NO-ACTUAL-PAYMENT",
    termsVersion: "signed-9300", paidCents: 930000, verifiedByUserId: "fixture-operator" })
  const journal = await listCreditLedgerForUser(ownerId)
  const receipt = async (requestId: string) => (await paymentStorePool().query(
    "SELECT action,status,credits FROM geo_premium_operations WHERE owner_user_id=$1 AND client_id=$2 AND request_id=$3", [ownerId, scope.clientId, requestId])).rows
  const balance = async (spent: number, held = 0) => {
    assert.deepEqual((await getPremiumSubscription(scope))!.balances.credits, { granted: 60000, available: 60000 - spent - held, spent, held, expired: 0 })
    assert.equal(await getCredits(ownerId), 0)
    assert.deepEqual(await listCreditLedgerForUser(ownerId), journal)
  }
  const waitJob = async (jobId: string, expected: "succeeded" | "failed") => {
    const deadline = Date.now() + 180_000
    while (true) {
      const job = await request<BackgroundJobRecord>(`/api/background-jobs/${jobId}`)
      if (!["queued", "running"].includes(job.status) && job.creditsRefunded !== undefined) {
        assert.equal(job.status, expected, JSON.stringify(job)); return job
      }
      assert.ok(Date.now() < deadline, "Whole-image task or settlement timeout")
      await delay(200)
    }
  }
  const report: Record<string, unknown> = { realProviderCalls: 0, syntheticFixtures: true, checks: [], jobs: [], startedAt: new Date().toISOString() }
  const checks = report.checks as string[]
  const jobs = report.jobs as BackgroundJobRecord[]
  let item!: ImageTextItem
  let publisher: Awaited<ReturnType<typeof publishingFixture>> | undefined
  const folder = path.join(evidence, "whole-image")
  mkdirSync(folder, { recursive: true })
  const save = (name: string, data: unknown) => writeFileSync(path.join(folder, name), JSON.stringify(data, null, 2))
  const record = (message: string) => { checks.push(message); pass("whole-image: " + message) }
  const assertNoCalls = async (before: number, spent: number) => { assert.equal(wholeCalls().length, before); await balance(spent) }
  const current = async () => { item = (await request(`/api/image-text/${item!.id}`)).item; return item }
  const edit = async (change: (document: ImageTextDocument) => void) => {
    const document = structuredClone(item!.document!)
    change(document)
    item = (await request(`/api/image-text/${item!.id}`, { version: item!.version, document }, "PATCH")).item
    return item
  }
  const image = async (pageId: string, expected: "succeeded" | "failed" = "succeeded") => {
    const requestId = randomUUID()
    const result = await request(`/api/image-text/${item!.id}/images`, { version: item!.version, pageId, requestId }, "POST", [202])
    jobs.push(await waitJob(result.job!.id, expected))
    await current()
    assert.deepEqual(await receipt(requestId), [{ action: "imageTextImage", status: expected === "succeeded" ? "settled" : "released", credits: 1 }])
    return { requestId, jobId: result.job!.id }
  }
  try {
    writeFileSync("image-text-whole-phase", "whole-image")
    // The text itself is a fixture; image bytes vary per call so export/cover
    // ordering can be checked against saved assets rather than source strings.
    for (let index = 1; index <= 10; index++) writeFileSync(`provider-whole-${index}.png`, await sharp({
      create: { width: 1080, height: 1440, channels: 3, background: { r: 35 + index * 16, g: 70 + index * 9, b: 150 - index * 8 } },
    }).png().toBuffer())
    await balance(0)
    const requestId = randomUUID()
    const input = { clientId: scope.clientId, mode: "single", topic: "五页介绍咨询项目交付核验的步骤", requestId,
      source: { title: "虚构咨询交付资料", markdown: "整理需求、协调实施、核验交付清单。用于隔离验收，无真实客户案例。", articleId: "fictional-whole-source" } }
    const [planned, duplicate] = await Promise.all([request("/api/image-text", input, "POST", [200, 202]), request("/api/image-text", input, "POST", [200, 202])])
    assert.equal(planned.item.id, duplicate.item.id)
    assert.equal(planned.job?.id, duplicate.job?.id)
    jobs.push(await waitJob(planned.job!.id, "succeeded"))
    item = (await request(`/api/image-text/${planned.item.id}`)).item
    assert.equal(item.settings.generationMode, "whole-image")
    assert.equal(item.document?.generationMode, "whole-image")
    assert.equal(item.document?.pages.length, 5)
    assert.equal(item.status, "succeeded")
    assert.equal(item.assetIds.length, 0)
    assert.ok(item.document!.pages.every(page => !page.renderedAssetId && !page.backgroundAssetId))
    assert.equal(wholeCalls().length, 0)
    assert.equal(providerCalls().filter(call => call.kind === "text" && call.generationMode === "whole-image").length, 1)
    assert.equal(item.source?.markdown, input.source.markdown)
    await balance(5)
    assert.deepEqual(await receipt(requestId), [{ action: "imageTextGeneration", status: "settled", credits: 5 }])
    await request("/api/image-text", input, "POST", [200])
    await balance(5)
    await request(`/api/image-text/${item.id}/render`, { version: item.version }, "POST", [409])
    await request(`/api/image-text/${item.id}/download?version=${item.version}`, undefined, "GET", [409])
    await request(`/api/image-text/${item.id}/publish`, { version: item.version }, "POST", [409])
    record("default whole mode saves a five-page plan with zero assets; concurrent/terminal plan replays debit 5 once; incomplete export/handoff is blocked")

    const firstPage = item.document!.pages[0]
    const firstRequestId = randomUUID()
    const firstBody = { version: item.version, pageId: firstPage.id, requestId: firstRequestId }
    writeFileSync("image-text-hold-image", "hold")
    const [firstImage, replayImage] = await Promise.all([
      request(`/api/image-text/${item.id}/images`, firstBody, "POST", [200, 202]),
      request(`/api/image-text/${item.id}/images`, firstBody, "POST", [200, 202]),
    ])
    assert.equal(firstImage.job?.id, replayImage.job?.id)
    for (let attempt = 0; wholeCalls().length === 0; attempt++) { assert.ok(attempt < 300); await delay(100) }
    await balance(5, 1)
    await request(`/api/image-text/${item.id}/images`, { ...firstBody, requestId: randomUUID() }, "POST", [409])
    unlinkSync("image-text-hold-image")
    jobs.push(await waitJob(firstImage.job!.id, "succeeded"))
    await current()
    assert.ok(item.document!.pages[0].renderedAssetId && item.document!.pages[0].renderHash)
    assert.equal(item.document!.pages[0].backgroundAssetId, undefined)
    assert.equal(wholeCalls().length, 1)
    assert.ok(wholeCalls()[0].prompt!.includes(firstPage.title), "Whole image request must carry the page text")
    await balance(6)
    assert.deepEqual(await receipt(firstRequestId), [{ action: "imageTextImage", status: "settled", credits: 1 }])
    const finishedReplay = await request(`/api/image-text/${item.id}/images`, firstBody, "POST", [200])
    assert.equal(finishedReplay.job?.id, firstImage.job?.id)
    await assertNoCalls(1, 6)

    writeFileSync("image-text-fail-next-whole-image", "one failure")
    await image("page-2", "failed")
    assert.equal(item.document!.pages[1].renderedAssetId, undefined)
    await balance(6)
    await image("page-3"); await balance(7)
    await image("page-4"); await balance(8)
    await image("page-5"); await balance(9)
    await request(`/api/image-text/${item.id}/render`, { version: item.version }, "POST", [409])
    await request(`/api/image-text/${item.id}/download?version=${item.version}`, undefined, "GET", [409])
    const beforeRetry = Object.fromEntries(item.document!.pages.map(page => [page.id, page.renderedAssetId]))
    await image("page-2"); await balance(10)
    for (const page of item.document!.pages.filter(page => page.id !== "page-2")) assert.equal(page.renderedAssetId, beforeRetry[page.id])
    item = (await request(`/api/image-text/${item.id}/render`, { version: item.version })).item
    assert.equal(item.renderedVersion, item.version)
    await assertNoCalls(6, 10)
    record("five full-page assets cost 5; a failed page releases 1; only that page is retried; completed render validation calls no image model")

    const savedPages = item.document!.pages.map(page => ({ id: page.id, asset: page.renderedAssetId, hash: page.renderHash }))
    await edit(document => { document.caption += "\n发布文案的免费人工修改。"; document.tags = ["整页验收", "本地虚构"] })
    assert.deepEqual(item.document!.pages.map(page => ({ id: page.id, asset: page.renderedAssetId, hash: page.renderHash })), savedPages)
    assert.equal(item.renderedVersion, item.version)
    await assertNoCalls(6, 10)
    await edit(document => { document.pages[1].title = "人工修改：先明确交付清单" })
    assert.equal(item.document!.pages[1].renderedAssetId, undefined)
    assert.equal(item.document!.pages[1].renderHash, undefined)
    for (const [index, page] of item.document!.pages.entries()) if (index !== 1) assert.equal(page.renderedAssetId, savedPages[index].asset)
    await request(`/api/image-text/${item.id}/render`, { version: item.version }, "POST", [409])
    await request(`/api/image-text/${item.id}/publish`, { version: item.version }, "POST", [409])
    await assertNoCalls(6, 10)
    record("caption/tags edits preserve every asset for free; editing one page invalidates only its image and blocks incomplete handoff")

    writeFileSync("image-text-hold-image", "hold stale image")
    const staleRequestId = randomUUID()
    const stale = await request(`/api/image-text/${item.id}/images`, { version: item.version, pageId: "page-2", requestId: staleRequestId }, "POST", [202])
    for (let attempt = 0; wholeCalls().length < 7; attempt++) { assert.ok(attempt < 300); await delay(100) }
    await balance(10, 1)
    await edit(document => { document.pages[1].title = "再次修改：核验最新交付范围" })
    unlinkSync("image-text-hold-image")
    jobs.push(await waitJob(stale.job!.id, "failed"))
    await current()
    assert.equal(item.document!.pages[1].renderedAssetId, undefined)
    assert.deepEqual(await receipt(staleRequestId), [{ action: "imageTextImage", status: "released", credits: 1 }])
    await balance(10)
    await image("page-2"); await balance(11)
    item = (await request(`/api/image-text/${item.id}/render`, { version: item.version })).item
    assert.equal(item.renderedVersion, item.version)
    record("an image finishing after its page text changes is rejected and refunded; explicit fresh regeneration costs exactly 1")

    const imageByPage = new Map(item.document!.pages.map(page => [page.id, { asset: page.renderedAssetId, hash: page.renderHash }]))
    await edit(document => { document.pages = [document.pages[3], document.pages[1], document.pages[0], document.pages[2], document.pages[4]]; document.coverPageId = "page-1" })
    for (const page of item.document!.pages) assert.deepEqual({ asset: page.renderedAssetId, hash: page.renderHash }, imageByPage.get(page.id))
    assert.equal(item.renderedVersion, item.version)
    await assertNoCalls(8, 11)
    const changedMode = { ...item.document!, generationMode: "template" }
    await request(`/api/image-text/${item.id}`, { version: item.version, document: changedMode }, "PATCH", [400, 409])
    await request(`/api/image-text/${item.id}`, { version: item.version, document: { ...item.document!, mode: "top3" } }, "PATCH", [400, 409])
    await request(`/api/image-text/${item.id}/download?scale=2&version=${item.version}`, undefined, "GET", [409])
    await current()
    assert.equal(item.document!.generationMode, "whole-image")
    record("ordering and cover changes preserve assets and hashes without charges; PATCH cannot switch generation/mode; synthetic 2x export is rejected")

    const response = await fetch(`${origin}/api/image-text/${item.id}/download?version=${item.version}`, { headers: { cookie } })
    assert.equal(response.status, 200)
    const archive = Buffer.from(await response.arrayBuffer())
    writeFileSync(path.join(folder, "whole-pages.zip"), archive)
    const zip = await JSZip.loadAsync(archive)
    const entries = Object.keys(zip.files).filter(name => /\.(png|jpg)$/.test(name)).sort()
    assert.equal(entries.length, 5)
    const assetHashes = new Map<string, string>()
    const thumbs: Array<{ input: Buffer; left: number; top: number }> = []
    for (const [index, page] of item.document!.pages.entries()) {
      const assetResponse = await fetch(`${origin}/api/image-text/assets/${page.renderedAssetId}?clientId=${scope.clientId}`, { headers: { cookie } })
      assert.equal(assetResponse.status, 200)
      const bytes = Buffer.from(await assetResponse.arrayBuffer())
      assert.deepEqual(await zip.file(entries[index])!.async("nodebuffer"), bytes, "Whole-image export must use the actual saved image without a template or resizing")
      const metadata = await sharp(bytes).metadata()
      assert.deepEqual([metadata.width, metadata.height], [1080, 1440])
      const name = `${String(index + 1).padStart(2, "0")}.${metadata.format === "png" ? "png" : "jpg"}`
      writeFileSync(path.join(folder, name), bytes)
      assetHashes.set(page.renderedAssetId!, sha(bytes))
      thumbs.push({ input: await sharp(bytes).resize(270, 360).png().toBuffer(), left: index % 3 * 270, top: Math.floor(index / 3) * 360 })
    }
    await sharp({ create: { width: 810, height: 720, channels: 3, background: "#ffffff" } }).composite(thumbs).png().toFile(path.join(folder, "overview.png"))
    assert.equal(new Set(assetHashes.values()).size, 5)
    assert.equal(await zip.file("发布文案.txt")!.async("string"), [item.document!.title, "", item.document!.caption, "", item.document!.tags.map(tag => `#${tag}`).join(" ")].join("\n"))
    record("ordered ZIP contains five byte-identical saved model images and current caption; no HTML overlay or resize is applied")

    publisher = await publishingFixture()
    const [handoff, duplicateHandoff] = await Promise.all([
      request<{ articleId: string; article: { markdown: string; metadata: { contentType: string; assetIds: string[]; coverAssetId: string; tags: string[]; source: { version: string } } }; status: string; publishUrl: string }>(`/api/image-text/${item.id}/publish`, { version: item.version }),
      request<{ articleId: string; status: string }>(`/api/image-text/${item.id}/publish`, { version: item.version }),
    ])
    assert.equal(handoff.articleId, duplicateHandoff.articleId)
    assert.deepEqual([handoff.status, duplicateHandoff.status].sort(), ["created", "existing"])
    const metadata = handoff.article.metadata
    assert.equal(metadata.contentType, "imageText")
    assert.equal(handoff.article.markdown, item.document!.caption)
    assert.deepEqual(metadata.tags, item.document!.tags)
    assert.equal(metadata.source.version, String(item.version))
    assert.deepEqual(metadata.assetIds.map(id => publisher!.assets.get(id)!.sha256), item.document!.pages.map(page => assetHashes.get(page.renderedAssetId!)))
    const coverPage = item.document!.pages.find(page => page.id === item.document!.coverPageId)!
    assert.equal(publisher.assets.get(metadata.coverAssetId)!.sha256, assetHashes.get(coverPage.renderedAssetId!))
    const target = new URL(handoff.publishUrl, origin)
    assert.equal(target.pathname, "/publishing")
    assert.equal(target.searchParams.get("compose"), "1")
    assert.equal(publisher.articles.size, 1)
    assert.ok(publisher.actions.every(action => ["asset.register", "asset.path", "article.import.lookup", "article.import"].includes(action.action)))
    await assertNoCalls(8, 11)
    save("handoff.json", { ...handoff, receiverActions: publisher.actions, copiedAssets: [...publisher.assets.values()], submittedPlatformTasks: 0 })
    record("handoff copies ordered image bytes and chosen cover, preserves caption/tags/version, deduplicates simultaneous imports, and creates no publishing task")

    const failedPlanId = randomUUID()
    const failedPlan = await request("/api/image-text", { clientId: scope.clientId, mode: "single", topic: "模型失败整页规划", requestId: failedPlanId }, "POST", [202])
    jobs.push(await waitJob(failedPlan.job!.id, "failed"))
    assert.deepEqual(await receipt(failedPlanId), [{ action: "imageTextGeneration", status: "released", credits: 5 }])
    await balance(11)
    assert.equal(wholeCalls().length, 8)
    assert.ok(wholeCalls().every(call => call.model === "qwen-image-2.1-turbo"))
    assert.equal(providerCalls().filter(call => call.kind === "text" && call.generationMode === "whole-image").length, 2)
    report.accepted = true
    record("invalid plan releases 5; final premium spend is 5 planning + 6 saved images = 11, all holds zero, ordinary credits and journal unchanged")
  } catch (error) {
    report.accepted = false
    report.error = error instanceof Error ? error.message : String(error)
    throw error
  } finally {
    for (const file of ["image-text-hold-image", "image-text-fail-next-whole-image", "image-text-whole-phase"]) if (existsSync(file)) unlinkSync(file)
    await publisher?.close()
    report.finishedAt = new Date().toISOString()
    report.balance = (await getPremiumSubscription(scope))?.balances.credits
    report.receipts = (await paymentStorePool().query("SELECT action,status,credits,request_id FROM geo_premium_operations WHERE owner_user_id=$1 AND client_id=$2 ORDER BY created_at", [ownerId, scope.clientId])).rows
    report.ordinaryCredits = await getCredits(ownerId)
    report.providerCalls = providerCalls().filter(call => call.generationMode === "whole-image")
    if (item) save("item.json", item)
    save("acceptance.json", report)
  }
}
