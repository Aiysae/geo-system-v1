import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { unlink, writeFile } from "node:fs/promises"
import { evidence, save, until, type Fixture } from "./harness.mjs"
import type { GeoWorkflowInput, GeoWorkflowRun, GeoWorkflowStepKind } from "../../src/lib/geo-workflow/types"
import type { BuilderView } from "../../src/lib/premium-site/builder-types"
import type { ImageTextItem } from "../../src/types/image-text-production"

const step = (run: GeoWorkflowRun, id: GeoWorkflowStepKind) => run.steps.find(item => item.id === id)!
const calls = () => existsSync("workflow-provider.jsonl")
  ? readFileSync("workflow-provider.jsonl", "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : []

export async function runExtensionScenarios(f: Fixture, base: GeoWorkflowInput, pass: (message: string) => void) {
  // Optional branches also start from fresh web/worker processes with the
  // same persisted customer, knowledge and account records.
  await f.stopService("worker")
  await f.stopService("web")
  await f.startWeb()
  f.startWorker()
  const get = async (id: string) => {
    const run = (await f.api("/api/geo-workflows/" + id, { cookie: f.ownCookie })).data.run as GeoWorkflowRun
    await save("run-" + id, run)
    return run
  }
  const wait = (id: string, predicate: (run: GeoWorkflowRun) => boolean, label: string) =>
    until(async () => { const run = await get(id); return predicate(run) ? run : false }, label, 240_000)
  const change = (id: string) => f.api("/api/geo-workflows/" + id, { cookie: f.ownCookie, method: "PATCH", body: { action: "resume" } })
  const ledger = async (requestIds: string[]) => (await f.db.query(
    "SELECT id,request_id,action,credits,status FROM geo_premium_operations WHERE owner_user_id=$1 AND client_id=$2 AND request_id=ANY($3::text[]) ORDER BY action,request_id",
    [f.scope.ownerUserId, f.scope.clientId, requestIds])).rows
  const before = await f.wallet()
  const failedPageNumber = calls().filter(call => call.name === "image-page").length + 2
  await writeFile("workflow-fail-image-at", String(failedPageNumber))
  await writeFile("workflow-fail-site", "hold failure until explicit real retry")
  try {
    const run = (await f.api("/api/geo-workflows", { cookie: f.ownCookie, statuses: [200, 202], body: {
      ...base, requestId: randomUUID(), knowledge: { mode: "reuse" }, publishMode: "drafts", accountIds: [],
      publishAuthorized: false, extensions: { imageText: true, site: { enabled: true } },
    } satisfies GeoWorkflowInput })).data.run as GeoWorkflowRun
    const imageBlocked = await wait(run.id, current => {
      assert.notEqual(current.status, "failed", current.error)
      if (current.status === "blocked") assert.equal(step(current, "imageText").status, "blocked", current.error)
      return step(current, "imageText").status === "blocked"
    }, "failed second image page")
    const imageStep = step(imageBlocked, "imageText")
    const itemId = String(imageStep.data.itemId)
    const imagePath = "/api/image-text/" + itemId
    const imageGet = async () => (await f.api(imagePath, { cookie: f.ownCookie })).data.item as ImageTextItem
    const partial = await imageGet()
    assert.equal(partial.document?.pages.length, 4)
    assert.match(partial.source?.markdown || "", /FIXTURE-SIGNED-4731/, "Actual article must feed the image plan")
    const firstAsset = partial.document!.pages[0].renderedAssetId
    assert.ok(firstAsset)
    assert.ok(!partial.document!.pages[1].renderedAssetId)
    assert.equal(partial.imageTasks.length, 2)
    assert.equal(partial.imageTasks[1].status, "failed")
    const partialLedger = await ledger(imageStep.children.map(child => child.requestId))
    assert.equal(partialLedger.find(row => row.action === "imageTextGeneration")?.credits, 5)
    assert.equal(partialLedger.find(row => row.action === "imageTextGeneration")?.status, "settled")
    assert.deepEqual(partialLedger.filter(row => row.action === "imageTextImage").map(row => [row.credits, row.status]).sort(), [[1, "released"], [1, "settled"]])
    assert.equal((await f.wallet()).credits.held, 0)
    await save("image-partial-refund", { run: imageBlocked, item: partial, ledger: partialLedger, wallet: await f.wallet() })
    await unlink("workflow-fail-image-at")
    const retryRequestId = randomUUID()
    await f.api(imagePath + "/images", { cookie: f.ownCookie, statuses: [200, 202], body: {
      requestId: retryRequestId, pageId: partial.document!.pages[1].id, version: partial.version,
    } })
    await change(run.id)
    const siteBlocked = await wait(run.id, current => {
      assert.notEqual(current.status, "failed", current.error)
      if (current.status === "blocked") assert.equal(step(current, "site").status, "blocked", current.error)
      return step(current, "site").status === "blocked"
    }, "site draft invalid source refund")
    const item = await imageGet()
    assert.equal(step(siteBlocked, "imageText").status, "succeeded")
    assert.equal(item.document!.pages[0].renderedAssetId, firstAsset, "Repair must retain the completed first page")
    assert.ok(item.document!.pages.every(page => page.renderedAssetId && page.renderHash))
    const { getOwnedArticleMediaAsset, readArticleMediaAssetBuffer } = await import("../../src/lib/article-media/assets")
    const assets = []
    for (const [index, page] of item.document!.pages.entries()) {
      const asset = await getOwnedArticleMediaAsset(page.renderedAssetId!, f.owner.id)
      assert.equal(asset?.clientId, f.scope.clientId)
      assert.ok(asset?.storagePath.startsWith(process.env.ARTICLE_MEDIA_ASSETS_DIR!))
      const bytes = await readArticleMediaAssetBuffer(asset!)
      assert.ok(bytes.length > 100)
      await writeFile(evidence + "/workflow-image-page-" + (index + 1) + (asset!.mimeType === "image/png" ? ".png" : ".jpg"), bytes)
      assets.push({ ...asset, bytes: bytes.length })
    }
    const imageRows = await ledger([...step(siteBlocked, "imageText").children.map(child => child.requestId), retryRequestId])
    assert.equal(imageRows.filter(row => row.action === "imageTextImage" && row.status === "settled").length, 4)
    assert.equal(imageRows.filter(row => row.status === "released").length, 1)
    assert.equal(imageRows.filter(row => row.status === "settled").reduce((sum, row) => sum + row.credits, 0), 9)
    await save("image-recovery", { item, assets, ledger: imageRows })
    pass("Actual 4-page image branch costs 5+4 credits; failed page releases 1, real page retry retains the first asset, all four images persist with source article")

    const sitePath = "/api/account/premium/" + f.scope.clientId + "/site/builder"
    const failedSite = (await f.api(sitePath, { cookie: f.ownCookie })).data as BuilderView
    const failedJob = failedSite.jobs.find(job => job.id === step(siteBlocked, "site").children.find(child => child.kind === "siteBuild")?.id)!
    assert.equal(failedJob.status, "failed")
    assert.equal(failedJob.receipt.status, "released")
    assert.equal(failedJob.receipt.credits, 20)
    assert.equal(failedSite.draft, null)
    assert.equal((await f.wallet()).credits.held, 0)
    await save("site-failure-refund", { run: siteBlocked, view: failedSite, wallet: await f.wallet() })
    await unlink("workflow-fail-site")
    const siteRetryId = randomUUID()
    const regenerated = (await f.api(sitePath, { cookie: f.ownCookie, body: {
      action: "builderGenerate", requestId: siteRetryId, version: 0, brief: base.goal,
    } })).data as BuilderView
    const newJob = regenerated.jobs.find(job => job.requestId === siteRetryId)!
    assert.equal(newJob.status, "succeeded", newJob.issue)
    assert.equal(newJob.receipt.status, "settled")
    assert.equal(newJob.receipt.credits, 20)
    assert.ok(regenerated.draft?.sources.length)
    assert.match(JSON.stringify(regenerated.draft!.layout), /FIXTURE-SIGNED-4731/)
    assert.equal(regenerated.draft!.layout.pages?.length, 4)
    assert.equal(regenerated.draft!.publishedVersion, null, "Workflow only creates preview, never domain launch")
    await change(run.id)
    const completed = await wait(run.id, current => {
      assert.ok(!["failed", "blocked"].includes(current.status), current.error)
      return current.status === "succeeded"
    }, "repaired optional branches finish drafts workflow")
    assert.equal(completed.completedScope, "prepared")
    const { getStoredWorkflow } = await import("../../src/lib/geo-workflow/store")
    const stored = (await getStoredWorkflow(completed.id))!
    assert.equal(step(stored, "site").data.recoveredDraftVersion, regenerated.draft!.version)
    assert.ok(!completed.steps.some(entry => entry.id === "publishing" && entry.status !== "skipped"))
    assert.equal(await f.getCredits(f.owner.id), 0)
    assert.equal((await f.wallet()).credits.held, 0)
    assert.deepEqual((await f.wallet()).news, before.news)
    assert.deepEqual((await f.wallet()).commercial, before.commercial)
    await save("extensions-complete", { run: completed, site: regenerated, wallet: await f.wallet() })
    pass("Actual site builder rejects unsupported source and releases 20; a real builder retry settles 20, saves sourced preview, workflow resumes it without another charge or domain publication")
    Object.assign(process.env, { AGENT_API_ENABLED: "true", AGENT_ACCESS_MIN_TIER: "all" })
    const { createAgentToken } = await import("../../src/lib/agent/store")
    const { NextRequest } = await import("next/server")
    const route = await import("../../src/app/api/agent/v1/actions/[action]/route")
    const limited = await createAgentToken({ ownerUserId: f.owner.id, name: "工作流官网只读验收", scopes: ["client.view"],
      clientMode: "selected", clientGrants: [{ clientId: f.scope.clientId }], maxTaskCredits: 0, dailyCreditLimit: 0 })
    const response = await route.POST(new NextRequest(f.origin + "/api/agent/v1/actions/site.get", {
      method: "POST", headers: { Authorization: "Bearer " + limited.token, "Content-Type": "application/json" },
      body: JSON.stringify({ clientId: f.scope.clientId, requestId: "workflow-site-read-" + randomUUID() }),
    }), { params: Promise.resolve({ action: "site.get" }) })
    const body = await response.json()
    assert.equal(response.status, 200, JSON.stringify(body))
    assert.deepEqual(body.data.result.outputs, [])
    assert.deepEqual(body.data.result.leads, [])
    assert.equal(body.data.result.domain, null)
    assert.equal(body.data.result.domainDnsTarget, null)
    await save("agent-site-limited-token", { status: response.status, result: body.data.result })
    pass("Real PostgreSQL site.get via client.view-only Agent token hides article outputs, leads and domain controls")
  } finally {
    await unlink("workflow-fail-image-at").catch(() => {})
    await unlink("workflow-fail-site").catch(() => {})
  }
}
