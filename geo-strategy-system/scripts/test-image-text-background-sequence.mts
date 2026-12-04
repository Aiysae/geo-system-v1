import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import type { ImageTextItem, ImageTextImageTask } from "../src/types/image-text-production"
import type { BackgroundJobRecord } from "../src/types"
import type * as SequenceModule from "../src/components/image-text/image-text-background-sequence"
import type * as FixtureModule from "./fixtures/image-text/documents"

const require = createRequire(import.meta.url)
const { generateImageTextBackgroundSequence: run, hasImageTextAiBackground } = require("../src/components/image-text/image-text-background-sequence.ts") as typeof SequenceModule
const { singleDocumentFixture } = require("./fixtures/image-text/documents.ts") as typeof FixtureModule
const { imageTextRequest, imageTextJson } = require("../src/components/image-text/image-text-client.ts") as typeof import("../src/components/image-text/image-text-client")
const { createBackgroundRequestId } = require("../src/lib/background-job-client.ts") as typeof import("../src/lib/background-job-client")

// Execute the actual click handler with its browser/API bindings replaced, without mounting Next's router.
const editorSource = ts.createSourceFile("image-text-editor.tsx", readFileSync(new URL("../src/components/image-text/image-text-editor.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
let singlePageHandler = ""
function findHandler(node: ts.Node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === "generateImage") singlePageHandler = node.getText(editorSource)
  ts.forEachChild(node, findHandler)
}
findHandler(editorSource)
assert.ok(singlePageHandler, "the editor's single-page click handler must be present")
const singlePageCode = ts.transpileModule(singlePageHandler, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

// HTTP fixtures exercise the client orchestration only. Existing journey tests verify real ledger settlement.
const originalFetch = globalThis.fetch
type RequestBody = { requestId: string; pageId: string; prompt: string; imageModel: "z-image-turbo"; version: number }
function fixture(count = 3, wholeImage = false) {
  const document = structuredClone(singleDocumentFixture)
  if (wholeImage) document.generationMode = "whole-image"
  document.pages = document.pages.slice(0, count).map(page => ({ ...page, backgroundAssetId: undefined,
    renderedAssetId: undefined, renderHash: undefined }))
  let current: ImageTextItem = { id: "sequence-fixture", clientId: "fixture", topic: document.topic,
    settings: { mode: "single", modelProvider: "qwen", model: "fixture", imageModel: "z-image-turbo", extraRequirements: "", ...(wholeImage ? { generationMode: "whole-image" as const } : {}) },
    status: "succeeded", document, version: 1, assetIds: [], imageTasks: [], createdAt: "fixture", updatedAt: "fixture" }
  const records = new Map<string, string>()
  const storage = { getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => { records.set(key, value) }, removeItem: (key: string) => { records.delete(key) } }
  const posts: RequestBody[] = []
  const starts: string[] = []
  const jobs = new Map<string, BackgroundJobRecord>()
  let jobReads = 0
  const failedPages = new Set<string>()
  let finishImmediately = true
  let beforePost: ((body: RequestBody) => void) | undefined
  let afterPost: ((body: RequestBody) => void) | undefined
  let beforeGet: (() => void) | undefined
  let beforeJobGet: ((job: BackgroundJobRecord) => void) | undefined
  const complete = (task: ImageTextImageTask) => {
    if (task.status !== "queued" && task.status !== "running") return
    const job = jobs.get(task.requestId)!
    if (failedPages.has(task.pageId)) { task.status = "failed"; task.error = "fixture image failure"; job.status = "failed"; job.creditsRefunded = true; return }
    task.status = "succeeded"
    task.assetId = "asset_" + task.requestId
    job.status = "succeeded"
    job.creditsRefunded = false
    current.version += 1
    current.document!.pages = current.document!.pages.map(page => page.id === task.pageId
      ? { ...page, ...(wholeImage ? { renderedAssetId: task.assetId } : { backgroundAssetId: task.assetId }) } : page)
  }
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), "http://fixture.invalid")
    assert.equal(url.hostname, "fixture.invalid")
    if (!init?.method || init.method === "GET") {
      if (url.pathname.startsWith("/api/background-jobs/")) {
        const job = [...jobs.values()].find(job => url.pathname === "/api/background-jobs/" + job.id)
        assert.ok(job)
        jobReads += 1
        beforeJobGet?.(job)
        return Response.json(job)
      }
      assert.equal(url.pathname, "/api/image-text/sequence-fixture")
      beforeGet?.()
      return Response.json({ item: current })
    }
    assert.equal(init.method, "POST")
    assert.equal(url.pathname, "/api/image-text/sequence-fixture/images", "no text-generation, edit or other paid endpoint")
    const body = JSON.parse(String(init.body)) as RequestBody
    assert.deepEqual(Object.keys(body).sort(), ["imageModel", "pageId", "prompt", "requestId", "version"])
    posts.push(body)
    beforePost?.(body)
    let task = current.imageTasks.find(task => task.requestId === body.requestId)
    if (!current.document!.pages.some(page => page.id === body.pageId)) {
      const job = task && jobs.get(task.requestId)
      return job ? Response.json({ item: current, job }) : Response.json({ error: "图文页面不存在" }, { status: 404 })
    }
    if (!task) {
      if (current.version !== body.version) return Response.json({ error: "图文已有新修改，请刷新后再配图" }, { status: 409 })
      assert.ok(!current.imageTasks.some(task => task.status === "queued" || task.status === "running"), "only one page may be in flight")
      task = { ...body, status: "queued", createdAt: "fixture" }
      current.imageTasks.push(task)
      starts.push(body.requestId)
      jobs.set(body.requestId, { id: "job_" + body.requestId, kind: "imageTextImage", clientId: "fixture",
        requestId: body.requestId, status: "running", progressPercent: 10, stage: "fixture", createdAt: "fixture", updatedAt: "fixture" })
    }
    if (finishImmediately) complete(task)
    afterPost?.(body)
    return Response.json({ item: current, job: jobs.get(body.requestId) })
  }
  const options = (controller = new AbortController()) => ({ item: structuredClone(current), imageModel: "z-image-turbo" as const,
    signal: controller.signal, storage, onItem() {}, onProgress() {} })
  return { records, storage, posts, starts, jobs, failedPages, complete, options,
    get jobReads() { return jobReads },
    get item() { return current }, set item(value: ImageTextItem) { current = value },
    set finishImmediately(value: boolean) { finishImmediately = value },
    set beforePost(value: typeof beforePost) { beforePost = value },
    set afterPost(value: typeof afterPost) { afterPost = value },
    set beforeJobGet(value: typeof beforeJobGet) { beforeJobGet = value },
    set beforeGet(value: typeof beforeGet) { beforeGet = value } }
}
function textFields(item: ImageTextItem) {
  return JSON.stringify({ ...item.document, pages: item.document!.pages.map(({ backgroundAssetId: _background,
    renderedAssetId: _rendered, renderHash: _hash, ...content }) => content) })
}

try {
  {
    const f = fixture(1)
    const frozen = textFields(f.item)
    const generateImage = runInNewContext(singlePageCode + "\ngenerateImage", {
      save: async () => structuredClone(f.item), page: f.item.document!.pages[0], imageModel: "z-image-turbo",
      imageRequest: { current: null }, createBackgroundRequestId, imageTextRequest, imageTextJson,
      endpoint: "/api/image-text/sequence-fixture", accept() {}, setNotice() {},
    }) as () => Promise<void>
    f.afterPost = () => { throw new TypeError("paid response lost") }
    await assert.rejects(generateImage)
    assert.equal(f.item.version, 2, "the first paid request completed before its response was lost")
    const originalRequest = f.posts[0].requestId
    f.afterPost = undefined
    await generateImage() // The editor's error refresh now supplies the newer version.
    assert.equal(f.posts[1].version, 2)
    assert.equal(f.posts[1].requestId, originalRequest, "a version refresh must not turn an unknown response into a new charge")
    assert.equal(f.starts.length, 1)
    assert.equal(textFields(f.item), frozen)
    await generateImage() // After a successful acknowledgement, an intentional regeneration is a new request.
    assert.notEqual(f.posts[2].requestId, originalRequest)
    assert.equal(f.starts.length, 2)
  }
  {
    const f = fixture(1)
    f.failedPages.add("page-1")
    f.afterPost = body => { const job = f.jobs.get(body.requestId)!; job.status = "running"; delete job.creditsRefunded }
    f.beforeJobGet = job => {
      assert.equal(f.records.size, 1, "a failed attempt must retain its request while the job retries")
      f.failedPages.clear()
      const task = f.item.imageTasks.find(task => task.requestId === job.requestId)!
      task.status = "running"
      f.complete(task) // The original background job retries and succeeds with the same reservation.
    }
    const result = await run(f.options())
    assert.deepEqual(result.failed, [], "an attempt failure is not a terminal job failure")
    assert.equal(f.jobReads, 1)
    assert.equal(f.starts.length, 1)
    await run(f.options())
    assert.equal(f.starts.length, 1, "the completed retry never creates a second paid image task")
  }
  {
    const f = fixture(2)
    f.afterPost = body => {
      if (body.pageId === "page-1") { const job = f.jobs.get(body.requestId)!; job.status = "running"; delete job.creditsRefunded }
    }
    f.beforePost = body => {
      if (body.pageId === "page-2") assert.equal(f.jobs.get(f.posts[0].requestId)!.creditsRefunded, false, "next page waits for the previous job's settlement")
    }
    f.beforeJobGet = job => { job.status = "succeeded"; job.creditsRefunded = false }
    await run(f.options())
    assert.equal(f.jobReads, 1)
  }
  {
    const f = fixture(1)
    f.failedPages.add("page-1")
    f.afterPost = body => { delete f.jobs.get(body.requestId)!.creditsRefunded }
    f.beforeJobGet = job => { assert.equal(f.records.size, 1); job.creditsRefunded = true }
    const result = await run(f.options())
    assert.deepEqual(result.failed, ["page-1"])
    assert.equal(f.jobReads, 1, "failed status alone is insufficient until the refund is confirmed")
    assert.equal(f.records.size, 0)
  }
  {
    const f = fixture()
    const frozen = textFields(f.item)
    f.failedPages.add("page-2")
    const first = await run(f.options())
    assert.deepEqual(f.posts.map(post => [post.pageId, post.version]), [["page-1", 1], ["page-2", 2], ["page-3", 2]])
    assert.deepEqual(first.failed, ["page-2"])
    assert.equal(textFields(first.item), frozen)
    const failedRequest = f.posts[1].requestId
    f.failedPages.clear()
    const retried = await run(f.options())
    assert.deepEqual(f.posts.slice(3).map(post => [post.pageId, post.version]), [["page-2", 3]])
    assert.notEqual(f.posts[3].requestId, failedRequest, "a confirmed failed task can have one new attempt")
    assert.equal(f.starts.length, 4)
    assert.ok(retried.item.document!.pages.every(page => hasImageTextAiBackground(retried.item, page)))
    assert.deepEqual(Buffer.from(textFields(retried.item), "utf8"), Buffer.from(frozen, "utf8"))
    assert.equal(f.records.size, 0)
    await run(f.options())
    assert.equal(f.posts.length, 4, "completed pages never submit again")
  }
  {
    const f = fixture(2)
    f.finishImmediately = false
    f.afterPost = () => { throw new TypeError("network response lost") }
    await assert.rejects(() => run(f.options()), /请求|network|网络/)
    assert.equal(f.posts.length, 1)
    assert.equal(f.records.size, 1, "unknown outcome retains the request ID")
    const firstRequest = f.posts[0].requestId
    f.afterPost = undefined
    f.finishImmediately = true
    await run(f.options())
    assert.equal(f.posts[1].requestId, firstRequest, "a lost response replays the original request")
    assert.equal(f.starts.filter(id => id === firstRequest).length, 1)
    assert.equal(f.starts.length, 2)
  }
  {
    const f = fixture(1)
    f.beforePost = () => { throw new TypeError("request never reached server") }
    await assert.rejects(() => run(f.options()))
    const firstRequest = f.posts[0].requestId
    assert.equal(f.starts.length, 0)
    f.beforePost = undefined
    await run(f.options())
    assert.equal(f.posts[1].requestId, firstRequest)
    assert.equal(f.starts.length, 1)
  }
  {
    const f = fixture(2)
    const controller = new AbortController()
    f.finishImmediately = false
    f.afterPost = () => controller.abort()
    await assert.rejects(() => run(f.options(controller)), /暂停/)
    assert.equal(f.posts.length, 1, "leaving the editor never submits the second page")
    assert.equal(f.records.size, 1)
    assert.equal(JSON.parse([...f.records.values()][0]).jobId, f.jobs.get(f.posts[0].requestId)!.id, "pause retains the confirmed background job ID")
    f.complete(f.item.imageTasks[0]) // The already submitted server task can still complete.
    f.afterPost = undefined
    f.finishImmediately = true
    await run(f.options())
    assert.deepEqual(f.posts.map(post => post.pageId), ["page-1", "page-2"])
  }
  {
    const f = fixture(2)
    f.finishImmediately = false
    f.beforeGet = () => { for (const task of f.item.imageTasks) f.complete(task) }
    await run(f.options()) // Waits for each task to finish before the next POST.
    assert.deepEqual(f.posts.map(post => post.version), [1, 2])
  }
  {
    const f = fixture(2)
    const options = f.options()
    const frozen = textFields(options.item)
    f.afterPost = () => { f.beforeGet = () => { f.item.document!.caption = "other editor changed the caption" } }
    await assert.rejects(() => run(options), /其他页面修改/)
    assert.equal(f.posts.length, 1)
    assert.equal(textFields(options.item), frozen, "the caller's saved text snapshot stays unchanged")
  }
  {
    const f = fixture(1)
    f.beforePost = () => { f.item.version += 1; f.beforePost = undefined }
    await assert.rejects(() => run(f.options()), /原请求未创建/)
    assert.equal(f.starts.length, 0)
    const requestId = f.posts[0].requestId
    assert.equal(f.records.size, 0, "a confirmed rejected request does not leave the editor stuck")
    await run(f.options())
    assert.notEqual(f.posts[1].requestId, requestId)
    assert.equal(f.posts[1].version, 2)
  }
  for (const change of [
    (item: ImageTextItem) => { item.document!.pages[0].backgroundBrief = "新的画面方案" },
    (item: ImageTextItem) => { item.document!.pages[0].title = "新的展示文字" },
    (item: ImageTextItem) => { item.document!.topic = "新的整体主题" },
    (item: ImageTextItem) => { item.document!.brandName = "新的品牌名称" },
    (item: ImageTextItem) => { item.document!.accentColor = "#123456" },
  ]) {
    const f = fixture(1, true)
    f.beforePost = () => { throw new TypeError("request never reached server") }
    await assert.rejects(() => run(f.options()))
    const pending = JSON.parse([...f.records.values()][0])
    assert.equal(pending.version, 1)
    assert.deepEqual(Object.keys(JSON.parse(pending.pageSnapshot)).sort(), ["accentColor", "brandName", "generationMode", "page", "topic"])
    assert.ok(!("renderedAssetId" in JSON.parse(pending.pageSnapshot).page))
    change(f.item)
    f.item.version += 1
    f.beforePost = undefined
    await assert.rejects(() => run(f.options()), /原请求未创建.*再次点击/)
    assert.equal(f.posts[1].requestId, pending.requestId)
    assert.equal(f.posts[1].version, 1, "changed content must never resubmit an old prompt at the current version")
    assert.equal(f.starts.length, 0, "reconciliation creates no paid job when the old request never reached the server")
    assert.equal(f.records.size, 0)
    await run(f.options())
    assert.equal(f.starts.length, 1, "the next explicit click naturally resumes with the new content")
    assert.equal(f.posts[2].version, 2)
    assert.notEqual(f.posts[2].requestId, pending.requestId)
  }
  {
    const f = fixture(2, true)
    f.finishImmediately = false
    f.afterPost = () => { throw new TypeError("accepted response lost") }
    await assert.rejects(() => run(f.options()))
    const pending = JSON.parse([...f.records.values()][0])
    assert.equal(pending.jobId, undefined)
    f.afterPost = undefined
    f.failedPages.add("page-1")
    f.complete(f.item.imageTasks[0])
    f.item.document!.pages[0].title = "重开后修改文字"
    f.item.version += 1
    await assert.rejects(() => run(f.options()), /结算已核对.*再次点击/)
    assert.equal(f.starts.length, 1, "an accepted old request is reconciled without creating another attempt")
    assert.equal(f.posts[1].requestId, pending.requestId)
    assert.equal(f.posts[1].version, pending.version)
    assert.equal(f.records.size, 0)
    f.failedPages.clear()
    f.finishImmediately = true
    await run(f.options())
    assert.equal(f.starts.length, 3, "the next click generates the changed page and remaining page")
  }
  {
    const f = fixture(2, true)
    const controller = new AbortController()
    f.finishImmediately = false
    f.afterPost = () => controller.abort()
    await assert.rejects(() => run(f.options(controller)), /暂停/)
    assert.ok(JSON.parse([...f.records.values()][0]).jobId)
    f.afterPost = undefined
    f.failedPages.add("page-1")
    f.complete(f.item.imageTasks[0])
    f.item.document!.pages[0].backgroundBrief = "重开后的新画面"
    f.item.version += 1
    await assert.rejects(() => run(f.options()), /结算已核对.*再次点击/)
    assert.equal(f.posts.length, 1, "a known job is only read after the plan changed")
    assert.equal(f.records.size, 0)
  }
  {
    const f = fixture(1, true)
    f.records.set("geo:image-text:pending-background:sequence-fixture", JSON.stringify({
      requestId: "legacy_pending_request_123", pageId: "page-1", prompt: "旧版画面描述", imageModel: "z-image-turbo",
    }))
    await assert.rejects(() => run(f.options()), /原请求未创建.*再次点击/)
    assert.equal(f.posts[0].version, 0, "old records with no version use a reconciliation-only version")
    assert.equal(f.starts.length, 0)
    assert.equal(f.records.size, 0, "old records have a natural recovery path without deleting local storage")
    await run(f.options())
    assert.equal(f.starts.length, 1)
  }
  {
    const f = fixture(2, true)
    f.finishImmediately = false
    f.afterPost = () => { throw new TypeError("accepted response lost") }
    await assert.rejects(() => run(f.options()))
    f.item.document!.caption = "免费的发布文案修改"
    f.item.document!.pages.reverse()
    f.item.version += 1
    f.afterPost = undefined
    f.finishImmediately = true
    await run(f.options())
    assert.equal(f.starts.length, 2, "caption and page ordering do not invalidate a pending page snapshot")
    assert.ok(f.item.document!.pages.every(page => hasImageTextAiBackground(f.item, page)))
  }
  for (const knownJob of [true, false]) {
    const f = fixture(5, true)
    const controller = new AbortController()
    f.finishImmediately = false
    f.afterPost = () => {
      if (knownJob) controller.abort()
      else throw new TypeError("accepted response lost")
    }
    await assert.rejects(() => run(f.options(controller)))
    const originalRequest = f.posts[0].requestId
    f.afterPost = undefined
    f.complete(f.item.imageTasks[0])
    const job = f.jobs.get(originalRequest)!
    delete job.creditsRefunded
    f.beforeJobGet = job => {
      assert.equal(f.records.size, 1, "a deleted page keeps its request until settlement is confirmed")
      job.creditsRefunded = false
    }
    f.item.document!.pages = f.item.document!.pages.filter(page => page.id !== "page-1")
    f.item.document!.coverPageId = "page-2"
    f.item.version += 1
    await assert.rejects(() => run(f.options()), /已删除页面.*结算已核对.*再次点击/)
    assert.equal(f.starts.length, 1, "reconciling a removed page never creates an image task")
    assert.equal(f.posts.length, knownJob ? 1 : 2, "only a lost response needs to replay the original ID")
    assert.equal(f.records.size, 0)
    f.finishImmediately = true
    await run(f.options())
    assert.equal(f.starts.length, 5, "a fresh click generates exactly the four remaining pages")
    assert.ok(f.item.document!.pages.every(page => hasImageTextAiBackground(f.item, page)))
  }
  {
    const f = fixture(5, true)
    f.beforePost = () => { throw new TypeError("request never reached server") }
    await assert.rejects(() => run(f.options()))
    f.beforePost = undefined
    f.item.document!.pages = f.item.document!.pages.filter(page => page.id !== "page-1")
    f.item.document!.coverPageId = "page-2"
    f.item.version += 1
    await assert.rejects(() => run(f.options()), /已核对删除页.*原任务已不存在.*再次点击/)
    assert.equal(f.starts.length, 0)
    assert.equal(f.records.size, 0, "a removed page with no accepted task must not trap the browser's pending record")
    await run(f.options())
    assert.equal(f.starts.length, 4)
  }
  {
    const f = fixture(1)
    await run(f.options())
    const freeCheck = f.options()
    f.beforeGet = () => { f.item.document!.pages[0].backgroundAssetId = undefined }
    await assert.rejects(() => run(freeCheck), /确认配图数量/)
    assert.equal(f.starts.length, 1, "a free verification cannot create a new paid image after a concurrent background change")
  }
  {
    const f = fixture(1)
    await assert.rejects(() => run({ ...f.options(), storage: { ...f.storage, setItem() { throw new Error("storage blocked") } } }), /storage blocked/)
    assert.equal(f.posts.length, 0, "storage failure stops before charging")
  }
  {
    const f = fixture(2)
    f.item.imageTasks.push({ requestId: "existing_background_task", pageId: "page-2", prompt: "existing", imageModel: "z-image-turbo", status: "running", createdAt: "fixture" })
    await assert.rejects(() => run(f.options()), /已有配图任务/)
    assert.equal(f.posts.length, 0)
  }
  console.log("PASS image-text background sequence: sequential fresh versions; text frozen; failed pages retry alone; unknown responses reuse IDs; changed/deleted pages reconcile without new charges; old records recover; closed editor stops future pages; concurrent edits/tasks and storage failure stop safely")
} finally { globalThis.fetch = originalFetch }
