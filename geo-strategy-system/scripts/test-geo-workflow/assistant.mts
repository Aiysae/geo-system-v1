import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomUUID, createHash } from "node:crypto"
import { once } from "node:events"
import { readFile, writeFile, unlink } from "node:fs/promises"
import path from "node:path"
import { evidence, save, startFixture, until } from "./harness.mjs"
import type { AssistantConversation } from "../../src/lib/workspace-assistant/types"

const f = await startFixture()
const session = path.resolve("assistant-browser-session.json")
try {
  const scope = f.ordinaryScope
  const cookie = f.ordinaryCookie
  const endpoint = "/api/workspace-assistant"
  const query = endpoint + "?clientId=" + encodeURIComponent(scope.clientId)
  const fact = "探针独有已核实的校准码 FIXTURE-SIGNED-4731。"
  const personaId = "assistant-purchaser"
  await f.adjustCreditsByAdmin({ userId: f.ordinary.id, operatorUserId: f.admin.id, operationId: randomUUID(), delta: 200 })
  await f.api("/api/workspace/clients/" + scope.clientId, { cookie, method: "PATCH", body: { force: true, patch: {
    knowledgeBase: { schemaVersion: 2, subjectType: "brand", subjectName: "隔离探针", products: ["仪器探针"],
      assets: [{ id: "calibration-code", kind: "product", title: "探针验收校准码", content: fact, evidenceLevel: "ownedRecord",
        status: "provided", subjectName: "隔离探针", tags: ["仪器探针", "采购", "选型", "验收", "校准记录"] }],
      audiencePersonas: [{ id: personaId, name: "采购负责人", status: "confirmed", avatar: "procurement",
        context: "探针采购验收", needs: "核对仪器与随箱记录", criteria: "批次清晰且可追溯", source: "验收企业资料" }] },
  } } })
  const denied = await f.api(query, { cookie: f.memberCookie, statuses: [400, 403, 404] })
  await f.api(endpoint, { cookie: f.memberCookie, body: { clientId: scope.clientId, message: "写一篇文章", requestId: randomUUID() }, statuses: [400, 403, 404] })
  await f.api(query, { statuses: [401] })
  const before = await f.getCredits(f.ordinary.id)
  const otherClientId = "tutu-second-customer"
  await f.api("/api/workspace/clients", { cookie, statuses: [201], body: { client: {
    id: otherClientId, name: "途途隔离验收企业", ourBrand: "第二家企业", industry: "零售", questions: [], competitors: [],
  } } })
  await writeFile(session, JSON.stringify({ origin: f.origin, cookie, clientId: scope.clientId, otherClientId }), { mode: 0o600 })
  f.startWorker()
  // A fresh webpack fixture compiles the workspace on its first authorized page request.
  const page = await fetch(f.origin + "/workspace?clientId=" + scope.clientId, {
    headers: { cookie }, redirect: "manual", signal: AbortSignal.timeout(150000),
  })
  assert.equal(page.status, 200)
  await page.arrayBuffer()
  console.log("Assistant fixture ready; running the conversation in Chromium", f.origin)
  const browser = spawn(process.execPath, ["scripts/test-geo-workflow/assistant-browser.cjs", session, evidence], { stdio: "inherit" })
  const [code] = await once(browser, "exit")
  assert.equal(code, 0, "Browser acceptance failed. See browser-report.json and service logs.")
  const data = (await f.api(query, { cookie })).data.conversation as AssistantConversation
  assert.equal(data.status, "idle")
  const [first, second] = data.outputs.filter(item => item.kind === "article")
  const image = data.outputs.find(item => item.kind === "imageText")!
  const { systemOutputRecordId, getSystemOutputRecord } = await import("../../src/lib/system-output/store")
  const article = async (job: string) => {
    const record = await getSystemOutputRecord(f.ordinary.id, systemOutputRecordId(f.ordinary.id, "article", job))
    assert.equal(record?.status, "succeeded")
    const body = record?.result as { article: string }
    assert.match(body.article, /FIXTURE-SIGNED-4731/)
    return body.article
  }
  const firstOriginal = await article(first.id), secondOriginal = await article(second.id)
  const revised = await article(second.jobId!)
  assert.notEqual(firstOriginal, secondOriginal)
  assert.equal(first.markdown, firstOriginal)
  assert.equal(second.markdown, revised)
  assert.ok(revised.length < secondOriginal.length)
  const { getImageTextItem } = await import("../../src/lib/image-text/store")
  const item = await getImageTextItem(image.id)
  assert.equal(item?.source?.articleId, first.id)
  assert.equal(item.source.markdown, firstOriginal)
  assert.equal(item.settings.audiencePersonaId, personaId)
  const calls = async (file: string) => (await readFile(file, "utf8")).trim().split("\n").filter(Boolean).map(line => JSON.parse(line))
  const drafts = (await calls("billing-provider.jsonl")).filter(row => row.name === "article-draft")
  assert.equal(drafts.length, 2)
  for (const call of drafts) {
    assert.match(call.user, /采购负责人/)
    assert.match(call.user, /批次清晰且可追溯/)
    assert.match(call.user, /FIXTURE-SIGNED-4731/)
  }
  const callsBeforeReplay = await calls("workflow-provider.jsonl")
  const editing = callsBeforeReplay.filter(row => row.name === "assistant-shorten")
  assert.equal(editing.length, 1)
  assert.equal(editing[0].source, secondOriginal)
  assert.equal(editing[0].shorter, revised)
  const imagePlan = callsBeforeReplay.filter(row => row.name === "image-plan")
  assert.equal(imagePlan.length, 1)
  assert.equal(imagePlan[0].request.sourceArticle.markdown, firstOriginal)
  const balance = await f.getCredits(f.ordinary.id)
  const preview = data.messages.find(message => message.role === "assistant" && /预计共用/.test(message.text))
  const expectedCost = Number(preview?.text.match(/预计共用\s*(\d+)\s*积分/)?.[1])
  assert.ok(expectedCost > 0)
  assert.equal(before - balance, expectedCost)
  const userMessages = data.messages.filter(message => message.role === "user")
  assert.ok(userMessages.length >= 2)
  for (const message of userMessages) {
    const replayed = (await f.api(endpoint, { cookie, body: { clientId: scope.clientId, message: message.text, requestId: message.id } })).data
    assert.deepEqual(replayed.conversation, data)
  }
  await f.api(endpoint, { cookie, body: { clientId: scope.clientId, message: "写三篇文章", requestId: userMessages[0].id }, statuses: [400, 409] })
  assert.equal(await f.getCredits(f.ordinary.id), balance)
  assert.equal((await calls("workflow-provider.jsonl")).length, callsBeforeReplay.length)
  const hash = (s: string) => createHash("sha256").update(s).digest("hex")
  await save("assistant-acceptance", { result: "passed", role: "standard", realServices: ["web", "worker", "postgres", "redis"],
    simulated: ["external text and image providers", "credits seeded on isolated account"], foreignStatus: denied.status,
    userTurns: userMessages.map(message => message.text), outputs: data.outputs.map(({ id, jobId, sourceId, kind, version }) => ({ id, jobId, sourceId, kind, version })),
    firstArticleHash: hash(firstOriginal), imageSourceHash: hash(item.source.markdown), secondOriginalHash: hash(secondOriginal),
    revisionInputHash: hash(editing[0].source), secondBeforeChars: secondOriginal.length, secondAfterChars: revised.length,
    articleModelCalls: drafts.length, imagePlans: imagePlan.length, shortenCalls: editing.length, estimatedCredits: expectedCost,
    settledCredits: before - balance, replayAdditionalCredits: 0 })
  console.log("PASS conversation, source lineage, audience and knowledge use, permissions, credit settlement and idempotent replay")
  const send = async (message: string) => (await f.api(endpoint, { cookie,
    body: { clientId: scope.clientId, message, requestId: randomUUID() } })).data.conversation as AssistantConversation
  const draftCalls = async () => (await calls("billing-provider.jsonl")).filter(row => row.name === "article-draft").length
  await writeFile("billing-hold-article", "")
  try {
    assert.equal((await send("给采购负责人再写两篇文章")).status, "waiting")
    assert.equal((await send("开始")).status, "running")
    await until(async () => await draftCalls() > drafts.length, "first article submitted")
    const stopping = await send("暂停后面的步骤，已经提交的第一篇保留")
    assert.match(stopping.messages.at(-1)!.text, /已暂停后续步骤/)
    await unlink("billing-hold-article")
    const paused = await until(async () => {
      const current = (await f.api(query, { cookie })).data.conversation as AssistantConversation
      assert.notEqual(current.status, "failed", current.progress)
      return current.status === "waiting" && current
    }, "in-flight article finishes, later steps pause")
    assert.equal(paused.outputs.length, data.outputs.length + 1)
    assert.equal(await draftCalls(), drafts.length + 1)
    const resumed = await send("继续")
    assert.match(resumed.messages.at(-1)!.text, /写 1 篇文章/)
    const remainingPrice = Number(resumed.messages.at(-1)!.text.match(/预计共用\s*(\d+)/)?.[1])
    assert.ok(remainingPrice > 0)
    assert.equal(balance - await f.getCredits(f.ordinary.id), remainingPrice)
    await send("取消计划")
    assert.equal(await draftCalls(), drafts.length + 1)
    await save("assistant-pause-acceptance", { status: "passed", addedArticles: 1, settledCredits: remainingPrice,
      remainingAfterResume: 1, cancelledBeforeSecondSubmission: true })
    console.log("PASS pause during provider call, preserved output, exact remaining quote and single settlement")
  } finally { await unlink("billing-hold-article").catch(() => {}) }
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  await unlink(session).catch(() => {})
  await f.cleanup()
}
// Redis and application pools remain open after a successful check. The runner owns this process.
process.exit(process.exitCode || 0)
