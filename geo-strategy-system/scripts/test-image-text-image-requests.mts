import assert from "node:assert/strict"
import { AsyncLocalStorage } from "node:async_hooks"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { runInNewContext } from "node:vm"
import ts from "typescript"
import type { BackgroundJobRecord } from "../src/types"
import type { StoredImageTextItem } from "../src/lib/image-text/store"
import type { ImageTextImageTask } from "../src/types/image-text-production"
import type * as RouteModule from "../src/app/api/image-text/[itemId]/images/route"
import type * as FixtureModule from "./fixtures/image-text/documents"

const require = createRequire(import.meta.url)
const { singleDocumentFixture } = require("./fixtures/image-text/documents.ts") as typeof FixtureModule
const actorScope = new AsyncLocalStorage<string>()
const jobs = new Map<string, BackgroundJobRecord>()
const lookups: string[] = []
let item!: StoredImageTextItem
let created = 0
let failDuringCreation = false
let queue = Promise.resolve()
const previousId = "previous_image_request_0001"
const jobKey = (owner: string, requestId: string) => `${owner}:${requestId}`

class ImageTextError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

function fixture() {
  jobs.clear(); lookups.length = 0; created = 0; failDuringCreation = false
  item = {
    id: "iti_00000000000000000000000000000001", clientId: "fixture", topic: "fixture",
    settings: { mode: "single", modelProvider: "qwen", model: "fixture", imageModel: "z-image-turbo", extraRequirements: "" },
    status: "succeeded", document: structuredClone(singleDocumentFixture), version: 1,
    assetIds: [], imageTasks: [], imageActors: {}, createdAt: "fixture", updatedAt: "fixture",
    dataOwnerUserId: "owner", createdByUserId: "owner", billingUserId: "owner", requestId: "generation_request_fixture", inputDigest: "fixture",
  }
}

function existing(taskStatus: ImageTextImageTask["status"], jobStatus?: BackgroundJobRecord["status"], creditsRefunded?: boolean) {
  item.imageTasks.push({ requestId: previousId, pageId: "page-1", prompt: "fixture background", imageModel: "z-image-turbo", status: taskStatus, createdAt: "fixture" })
  item.imageActors[previousId] = { userId: "previous-actor", billingUserId: "owner" }
  if (jobStatus) jobs.set(jobKey("previous-actor", previousId), {
    id: "previous-job", kind: "imageTextImage", clientId: "fixture", requestId: previousId,
    status: jobStatus, progressPercent: 0, stage: "fixture", createdAt: "fixture", updatedAt: "fixture",
    ...(creditsRefunded === undefined ? {} : { creditsRefunded }),
  })
}

const modules: Record<string, unknown> = {
  "@/lib/image-text/generate": { imageTextPageHash: () => "fixture-hash" },
  "@/lib/image-text/whole-image": { imageTextWholeImagePrompt: () => "fixture-whole-prompt" },
  "@/lib/background-jobs": {
    getBackgroundJobByRequest: async (owner: string, _kind: string, requestId: string) => {
      lookups.push(owner)
      return structuredClone(jobs.get(jobKey(owner, requestId)) || null)
    },
    createBackgroundJob: async (input: { ownerUserId: string; requestId: string }) => {
      const key = jobKey(input.ownerUserId, input.requestId)
      if (jobs.has(key)) return { ok: true, reused: true, job: structuredClone(jobs.get(key)) }
      created++
      const job: BackgroundJobRecord = { id: `new-job-${created}`, kind: "imageTextImage", clientId: "fixture",
        requestId: input.requestId, status: "running", progressPercent: 0, stage: "fixture", createdAt: "fixture", updatedAt: "fixture" }
      jobs.set(key, job)
      if (failDuringCreation) item.imageTasks.find(task => task.requestId === input.requestId)!.status = "failed"
      return { ok: true, reused: false, job: structuredClone(job) }
    },
  },
  "@/lib/with-credits": { requireUserId: async () => ({ ok: true, userId: actorScope.getStore()! }) },
  "@/lib/video-production/options": { isVideoImageModel: (model: unknown) => model === "z-image-turbo" },
  "@/lib/image-text/access": {
    ImageTextError, NO_STORE_HEADERS: {}, validImageTextRequestId: (value: string) => value,
    imageTextFailure: (error: ImageTextError) => Response.json({ error: error.message }, { status: error.status || 500 }),
    reconcileImageTextItem: async (current: StoredImageTextItem) => current,
    requireImageTextAccess: async (_id: string, actor: string) => ({ item: structuredClone(item),
      access: { actorUserId: actor, billingUserId: "owner", dataOwnerUserId: "owner" } }),
  },
  "@/lib/image-text/edit": { completedImageTextJob: async () => {}, imageTextVersion: (version: number) => version },
  "@/lib/image-text/http": { readImageTextBody: (request: Request) => request.json() },
  "@/lib/image-text/store": {
    getImageTextItem: async () => structuredClone(item),
    publicImageTextItem: (current: StoredImageTextItem) => current,
    patchImageTextItem: async (_id: string, update: (current: StoredImageTextItem) => Partial<StoredImageTextItem>) => {
      item = { ...item, ...update(structuredClone(item)) }
      return structuredClone(item)
    },
    imageTextLock: async () => {
      const waiting = queue
      let release!: () => void
      queue = new Promise<void>(resolve => { release = resolve })
      await waiting
      return async () => release()
    },
  },
}

// Execute the complete real handler. Only authentication, storage and paid job dispatch are fixtures.
const compiled = ts.transpile(readFileSync(new URL("../src/app/api/image-text/[itemId]/images/route.ts", import.meta.url), "utf8"), {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
})
const route = { exports: {} as typeof RouteModule }
runInNewContext(compiled, { exports: route.exports, Response, Date,
  require: (id: string) => { assert.ok(id in modules, `unexpected dependency ${id}`); return modules[id] },
})
function post(requestId = "new_image_request_0001", actor = "new-actor", pageId = "page-1") {
  return actorScope.run(actor, () => route.exports.POST(new Request("http://fixture.invalid/images", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requestId, pageId, prompt: "fixture background", imageModel: "z-image-turbo", version: item.version }),
  }), { params: Promise.resolve({ itemId: item.id }) }))
}

for (const [taskStatus, jobStatus, refunded] of [
  ["failed", "running", undefined], ["failed", "queued", undefined],
  ["succeeded", "running", undefined], ["succeeded", "succeeded", undefined],
  ["failed", "failed", undefined], ["cancelled", "cancelled", undefined],
] as const) {
  fixture(); existing(taskStatus, jobStatus, refunded)
  const response = await post()
  assert.equal(response.status, 409, `${taskStatus} image / ${jobStatus} unsettled job must block a second charge`)
  assert.equal(created, 0)
  assert.equal(item.imageTasks.length, 1)
  assert.ok(lookups.includes("previous-actor"), "check the existing task's actor, including another team member")
}

for (const [taskStatus, jobStatus, refunded] of [["failed", "failed", true], ["cancelled", "cancelled", true], ["succeeded", "succeeded", false]] as const) {
  fixture(); existing(taskStatus, jobStatus, refunded)
  assert.equal((await post()).status, 202, "a settled terminal job permits an explicit new attempt")
  assert.equal(created, 1)
}

fixture(); existing("queued")
assert.equal((await post()).status, 409, "the task-to-job handoff also blocks a second request")
fixture(); existing("succeeded")
assert.equal((await post()).status, 202, "an expired historical job does not block a saved terminal task forever")

fixture(); existing("failed", "running")
assert.equal((await post(previousId, "previous-actor")).status, 200, "the original ID is replayable during retry")
assert.equal(created, 0)
assert.equal((await post("other_page_request_0001", "new-actor", "page-2")).status, 202, "other pages are independent")

fixture(); failDuringCreation = true
const concurrent = await Promise.all([post("actor_a_image_request_0001", "actor-a"), post("actor_b_image_request_0001", "actor-b")])
assert.deepEqual(concurrent.map(response => response.status).sort(), [202, 409])
assert.equal(created, 1, "the shared item lock and authoritative job guard allow one charge across tabs or actors")

for (const [status, refunded] of [["running", undefined], ["succeeded", false], ["failed", true]] as const) {
  fixture(); existing(status === "running" ? "succeeded" : status, status, refunded)
  item.document!.pages = item.document!.pages.filter(page => page.id !== "page-1")
  const response = await post(previousId, "previous-actor")
  assert.equal(response.status, 200, "a deleted page's original authorized request can still read its job")
  assert.equal((await response.json()).job.status, status)
  assert.equal(created, 0)
  assert.equal((await post(previousId, "new-actor")).status, 409, "deleted-page replay retains actor authorization")
  assert.equal((await post("new_deleted_page_request_0001", "previous-actor")).status, 404)
  assert.equal(created, 0, "deleted-page requests never call paid dispatch")
}
fixture(); existing("succeeded")
item.document!.pages = item.document!.pages.filter(page => page.id !== "page-1")
assert.equal((await post(previousId, "previous-actor")).status, 404, "an absent deleted-page job is reported without recreating it")
assert.equal(created, 0)
console.log("PASS image request route: transient failures and unsettled success/refund block new charges; settled retries and idempotent replays work; deleted-page replay only reads authorized existing jobs; concurrent actors create one same-page job")
