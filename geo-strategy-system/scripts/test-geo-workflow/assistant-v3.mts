import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { chromium, expect } from "@playwright/test"
import { openTutu } from "./assistant-browser.cjs"
import { evidence, save, startFixture, until } from "./harness.mjs"
import type { GeoWorkflowRun } from "../../src/lib/geo-workflow/types"
import type { AssistantConversation } from "../../src/lib/workspace-assistant/types"

const f = await startFixture()
const endpoint = "/api/workspace-assistant"
const draftCommand = "给当前企业跑一轮完整 GEO 运营，写一篇文章，预算 100 积分，只存草稿"
const question = "采购探针校准码时怎样核验随箱记录？"
const { ordinaryScope, ordinaryCookie, ownCookie } = f

function chat(clientId: string, cookie: string) {
  const query = "?clientId=" + encodeURIComponent(clientId)
  return {
    send: async (message: string, requestId: string = randomUUID(), replyTo?: string): Promise<AssistantConversation> =>
      (await f.api(endpoint, { cookie, body: { clientId, message, requestId, replyTo } })).data.conversation,
    get: async (): Promise<AssistantConversation> => (await f.api(endpoint + query, { cookie })).data.conversation,
    runs: async (): Promise<GeoWorkflowRun[]> => (await f.api("/api/geo-workflows" + query, { cookie })).data.runs,
    run: async (id: string): Promise<GeoWorkflowRun> => (await f.api("/api/geo-workflows/" + id, { cookie })).data.run,
  }
}

function lastReply(state: AssistantConversation) {
  return state.messages.filter(message => message.role === "assistant").at(-1)?.text || ""
}
async function seedBrand(clientId: string, cookie: string) {
  await f.api("/api/workspace/clients/" + clientId, { cookie, method: "PATCH", body: { force: true, patch: {
    questions: [question], articleGeneration: { modelProvider: "qwen", model: "qwen-plus" },
    knowledgeBase: { schemaVersion: 2, subjectType: "brand", subjectName: "隔离探针", products: ["仪器探针"], assets: [{
      id: "probe-calibration", kind: "product", title: "探针随箱记录与验收校准码", content: "采购方可在随箱记录中核验交付批次。探针独有已核实的校准码 FIXTURE-SIGNED-4731。",
      status: "reviewed", evidenceLevel: "ownedRecord", subjectName: "隔离探针", tags: ["探针", "采购", "随箱记录", "验收"],
    }] },
  } } })
}

async function waitForCompletion(clientChat: ReturnType<typeof chat>, id: string) {
  return until(async () => {
    let run: GeoWorkflowRun
    try { run = await clientChat.run(id) }
    catch (error) {
      // The real task keeps running if the isolated DB briefly stalls during a read.
      if (!(error instanceof Error) || !error.message.includes("timeout exceeded when trying to connect")) throw error
      await delay(1500)
      return false
    }
    assert.ok(!["failed", "cancelled", "blocked"].includes(run.status),
      "Workflow interrupted: " + JSON.stringify({ stage: run.stage, error: run.error, steps: run.steps.map(s => [s.id, s.status, s.message]) }))
    if (run.status === "succeeded") return run
    await delay(800)
    return false
  }, "complete workflow " + id, 360000)
}

async function verifyArticle(run: GeoWorkflowRun, ownerId: string) {
  const ref = run.outputRefs.find(ref => ref.kind === "article_batch")
  assert.ok(ref, "Expected a durable article batch")
  const { getOwnedStoredArticleBatch } = await import("../../src/lib/article-batches/store")
  const batch = await getOwnedStoredArticleBatch(ref.id, ownerId)
  assert.equal(batch?.items.length, 1)
  assert.equal(batch.items[0].status, "succeeded")
  assert.match(batch.items[0].markdown || "", /FIXTURE-SIGNED-4731/)
  return ref
}

async function verifyReport(run: GeoWorkflowRun, cookie: string) {
  const ref = run.outputRefs.find(ref => ref.kind === "report")
  assert.ok(ref)
  const url = new URL(ref.url, f.origin)
  assert.equal(url.origin, f.origin)
  const result = await fetch(url, { headers: { cookie } })
  assert.equal(result.status, 200)
  const file = Buffer.from(await result.arrayBuffer())
  assert.equal(file.subarray(0, 5).toString(), "%PDF-")
  assert.ok(file.length > 1000)
  return { id: ref.id, label: ref.label, fileBytes: file.length }
}

async function exerciseDraftInBrowser() {
  const clientId = ordinaryScope.clientId
  const c = chat(clientId, ordinaryCookie)
  const before = await f.getCredits(f.ordinary.id)
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, headless: true })
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" })
  const page = await context.newPage()
  context.setDefaultTimeout(45000)
  context.setDefaultNavigationTimeout(150000)
  try {
    const separator = ordinaryCookie.indexOf("=")
    await context.addCookies([{ name: ordinaryCookie.slice(0, separator), value: ordinaryCookie.slice(separator + 1), url: f.origin, httpOnly: true }])
    await page.goto(f.origin + "/workspace?clientId=" + clientId + "&view=overview", { waitUntil: "domcontentloaded" })
    const chatView = await openTutu(page, clientId, "打开途途")
    const composer = chatView.getByRole("textbox", { name: "给途途发消息", exact: true })
    async function submit(message: string) {
      await composer.fill(message)
      await expect(chatView.getByRole("button", { name: "发送消息", exact: true })).toBeEnabled({ timeout: 45000 })
      const received = page.waitForResponse(res => res.url() === f.origin + endpoint && res.request().method() === "POST", { timeout: 150000 })
      await composer.press("Enter")
      const response = await received
      const json = await response.json()
      assert.equal(response.status(), 200, json.error)
      return json.conversation as AssistantConversation
    }

    const preview = await submit(draftCommand)
    assert.equal(preview.status, "waiting", lastReply(preview))
    await expect(chatView).toContainText(/预计.{0,15}积分/)
    await expect(chatView).toContainText(/预算.{0,12}100/)
    await expect(chatView).toContainText("基线检测")
    assert.equal((await c.runs()).length, 0)
    assert.equal(await f.getCredits(f.ordinary.id), before)
    await page.screenshot({ path: path.join(evidence, "v3-draft-preview.png") })
    await submit("你能做什么？")
    const reconfirm = await submit("好")
    assert.equal((await c.runs()).length, 0)
    assert.match(lastReply(reconfirm), /预计.*积分/u)
    const created = await submit("开始")
    const [started] = await c.runs()
    assert.ok(started && created.workflow?.id === started.id, lastReply(created))
    assert.equal(started.input.publishMode, "drafts")
    assert.equal(started.maxCredits, 100)
    assert.equal(started.input.articleCount, 1)
    assert.deepEqual(started.input.questions, [question])
    const receipt = created.messages.filter(m => m.role === "user").at(-1)!
    await c.send(receipt.text, receipt.id)
    assert.equal((await c.runs()).length, 1)
    await submit("暂停 GEO 运营")
    assert.equal((await c.run(started.id)).status, "paused")
    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload({ waitUntil: "domcontentloaded" })
    await openTutu(page, clientId, "打开途途")
    await expect(chatView).toContainText("暂停")
    assert.equal((await c.get()).workflow?.id, started.id)
    assert.equal(await chatView.evaluate(element => element.scrollWidth <= element.clientWidth), true)
    await submit("继续 GEO 运营")
    assert.equal((await c.run(started.id)).id, started.id)
    f.startWorker()
    const done = await waitForCompletion(c, started.id)
    assert.equal(done.completedScope, "prepared")
    assert.equal(done.steps.find(s => s.id === "strategy")?.status, "succeeded")
    assert.ok(!done.steps.some(s => s.id === "publishing" || s.id === "retest"))
    const article = await verifyArticle(done, f.ordinary.id)
    const report = await verifyReport(done, ordinaryCookie)
    const pdf = (await submit("下载这轮 GEO 运营报告")).messages.at(-1)?.links
    assert.ok(pdf?.some(link => link.href === "/api/reports/jobs/" + report.id + "/download"))
    const shown = (await submit("查看 GEO 进度")).workflow
    assert.equal(shown?.id, started.id)
    assert.equal(shown.status, "succeeded")
    assert.equal(shown.detections.length, 1)
    assert.ok(shown.detections.every(item => item.slots === 1 && item.mentions === 1))
    assert.ok(shown.outputRefs.some(output => output.id === article.id))
    assert.ok(shown.outputRefs.some(output => output.id === report.id))
    await expect(chatView.getByRole("link", { name: article.label, exact: true }).last()).toBeVisible()
    await expect(chatView.getByRole("link", { name: report.label, exact: true }).last()).toBeVisible()
    await page.screenshot({ path: path.join(evidence, "v3-draft-result-mobile.png") })
    const allocations = done.steps.find(s => s.id === "planning")?.data.allocations as { questions: string[]; plannedDate: string }[]
    assert.ok(allocations[0].questions[0] && allocations[0].plannedDate)
    const keywords = lastReply(await submit("这轮选了哪些关键词"))
    assert.ok(keywords.includes(allocations[0].questions[0]), keywords)
    const schedule = lastReply(await submit("本轮怎么排稿"))
    assert.ok(schedule.includes(allocations[0].plannedDate) && schedule.includes(allocations[0].questions[0]), schedule)
    assert.ok(lastReply(await submit("本轮检测了哪些问题")).includes(question))
    const displayed = lastReply(await submit("查看第一篇运营稿件"))
    assert.match(displayed, /FIXTURE-SIGNED-4731/)
    await expect(chatView).toContainText("FIXTURE-SIGNED-4731")
    const sourceTitle = displayed.match(/^#\s+(.+)$/mu)?.[1]
    assert.ok(sourceTitle, "当前运营稿应含真实标题")
    const planFromRun = await submit("把这篇改短一点")
    assert.equal(planFromRun.status, "waiting")
    assert.ok(lastReply(planFromRun).includes(sourceTitle), "修改预览应绑定刚查看的运营稿件")
    const settled = before - await f.getCredits(f.ordinary.id)
    assert.ok(settled > 0 && settled <= done.maxCredits)
    assert.equal(settled, done.admittedCredits)
    const selected = planFromRun.outputs.find(item => item.kind === "article" && item.title === sourceTitle)
    assert.ok(selected?.markdown && selected.id.startsWith("batch:"), "改稿必须使用运营批次的原文")
    assert.equal((await submit("开始")).status, "running")
    const revision = await until(async () => {
      const current = await c.get()
      assert.notEqual(current.status, "failed", current.progress)
      return current.status === "idle" && (current.outputs.find(item => item.id === selected.id && item.version === 2) || false)
    }, "selected GEO article revision")
    assert.equal(revision.sourceId, selected.id)
    assert.ok(revision.markdown && revision.markdown.length < selected.markdown.length)
    assert.match(revision.markdown, /FIXTURE-SIGNED-4731/u)
    await f.api(endpoint + "?clientId=" + clientId, { cookie: f.memberCookie, statuses: [403] })
    await f.api("/api/geo-workflows/" + started.id, { cookie: f.memberCookie, statuses: [403, 404] })
    return { id: started.id, scope: done.completedScope, asked: draftCommand, quoted: started.estimatedCredits, settled,
      articleBatch: article.id, revisedArticle: revision.id, revisedVersion: revision.version, report,
      initialRuns: 0, replayRuns: 1, pausedResumed: true, survivesReload: true,
      resultQueries: { question, strategyTopic: allocations[0].questions[0], plannedDate: allocations[0].plannedDate } }
  } catch (error) {
    await page.screenshot({ path: path.join(evidence, "v3-browser-failure.png"), timeout: 4000 }).catch(() => {})
    throw error
  } finally { await browser.close() }
}

async function exerciseOwnedPublishing() {
  const c = chat(f.scope.clientId, ownCookie)
  const before = await f.wallet()
  const second = (await f.api("/api/local-publishing", { cookie: ownCookie, body: {
    action: "account.add", input: { platform: "DEMO_CSDN", label: "另一个演示账号" },
  } })).data
  await f.loginDemo(second.id)
  const prompted = await c.send("给当前企业跑一轮完整 GEO 运营，预算 100 积分，写一篇文章，发到自有账号，发布后立即复测")
  assert.match(lastReply(prompted), /账号/)
  assert.equal((await c.runs()).length, 0)
  const scoped = await c.send("选择工作流演示账号")
  assert.match(lastReply(scoped), /确认发布/)
  assert.match(lastReply(scoped), /工作流演示账号/)
  await c.send("开始")
  assert.equal((await c.runs()).length, 0, "A generic start cannot authorize external publication")
  assert.deepEqual(await f.wallet(), before)
  await c.send("你是谁？")
  const refreshed = await c.send("确认发布")
  assert.equal((await c.runs()).length, 0)
  assert.match(lastReply(refreshed), /工作流演示账号/u)
  const confirmed = await c.send("确认发布")
  const [created] = await c.runs()
  assert.equal(confirmed.workflow?.id, created?.id, lastReply(confirmed))
  assert.deepEqual(created.input.accountIds, [f.account.id])
  assert.equal(created.input.retestDelayHours, 0)
  assert.equal(created.input.publishAuthorized, true)
  const run = await waitForCompletion(c, created.id)
  assert.equal(run.completedScope, "closed_loop")
  const publication = run.steps.find(s => s.id === "publishing")!.children.find(child => child.kind === "publishingBatch")!
  const tasks = f.publisherStore.snapshot(f.owner.id).tasks.filter((task: { batch_id: string }) => task.batch_id === publication.id)
  assert.equal(tasks.length, 1)
  assert.equal(tasks[0].state, "published")
  assert.equal(tasks[0].account_id, f.account.id)
  const baseline = run.steps.find(s => s.id === "baseline")?.children[0]?.id
  const retest = run.steps.find(s => s.id === "retest")?.children[0]?.id
  assert.ok(baseline && retest && baseline !== retest)
  const reportStep = run.steps.find(s => s.id === "report")!
  assert.equal(reportStep.data.baselineJobId, baseline)
  assert.equal(reportStep.data.retestJobId, retest)
  assert.ok(tasks[0].remote_url && JSON.stringify(reportStep.data.receipts).includes(tasks[0].remote_url))
  const receiptReply = lastReply(await c.send("有哪些发布回执"))
  assert.ok(receiptReply.includes(tasks[0].remote_url), receiptReply)
  await verifyArticle(run, f.owner.id)
  const report = await verifyReport(run, ownCookie)
  const shown = (await c.send("查看 GEO 进度")).workflow
  assert.equal(shown?.id, run.id)
  assert.equal(shown.completedScope, "closed_loop")
  assert.equal(shown.detections.length, 2)
  assert.ok(shown.detections.every(item => item.slots === 1 && item.mentions === 1))
  assert.ok(shown.outputRefs.some(output => output.id === report.id))
  const after = await f.wallet()
  assert.equal(after.credits.held, 0)
  const settled = after.credits.spent - before.credits.spent
  assert.equal(settled, run.admittedCredits)
  return { id: run.id, scope: run.completedScope, quoted: run.estimatedCredits, settled, baseline, retest,
    account: f.account.label, publishedCount: tasks.length, report, receipt: tasks[0].id, receiptVerifiedInChat: true, explicitPublishConfirmed: true }
}

async function exerciseCancellation() {
  const c = chat(f.ordinaryScope.clientId, ordinaryCookie)
  await f.stopService("worker")
  const before = await f.getCredits(f.ordinary.id)
  await c.send(draftCommand)
  const runId = (await c.send("开始")).workflow?.id
  assert.ok(runId)
  assert.equal((await c.run(runId)).status, "queued")
  const prompted = await c.send("取消 GEO 运营")
  assert.match(lastReply(prompted), /确认取消/)
  assert.equal((await c.run(runId)).status, "queued")
  await c.send("确认取消")
  f.startWorker()
  await until(async () => (await c.run(runId)).status === "cancelled", "Workflow cancellation before any child task")
  const run = await c.run(runId)
  assert.equal(run.steps.flatMap(s => s.children).length, 0)
  assert.equal(await f.getCredits(f.ordinary.id), before)
  return { id: runId, finalStatus: run.status, confirmedInTwoTurns: true, settled: 0 }
}

async function exerciseNewsSelection() {
  const c = chat(f.scope.clientId, ownCookie)
  const before = await f.wallet()
  const initialRuns = (await c.runs()).length
  const offered = await c.send("给当前企业跑一轮完整 GEO 运营，预算 100 积分，写一篇文章，新闻投放 1 次")
  const firstPage = lastReply(offered)
  assert.match(firstPage, /具体名称或序号/)
  assert.match(firstPage, /发名称查找其他目标/)
  assert.equal(firstPage.split("\n").filter(line => /^\d+\. /u.test(line)).length, 20)
  assert.doesNotMatch(firstPage, /对话验收commercial/)
  const selected = await c.send("媒体：对话验收news")
  assert.match(lastReply(selected), /对话验收news/)
  assert.doesNotMatch(lastReply(selected), /对话验收commercial/)
  assert.match(lastReply(selected), /新闻次数上限\s*1/)
  assert.match(lastReply(selected), /确认发布/)
  await c.send("开始")
  await c.send("取消 GEO 运营")
  assert.equal((await c.runs()).length, initialRuns)
  assert.deepEqual(await f.wallet(), before)
  return { selected: "对话验收news", quota: 1, preliminaryCost: 0 }
}

try {
  await seedBrand(ordinaryScope.clientId, ordinaryCookie)
  await seedBrand(f.scope.clientId, ownCookie)
  await f.adjustCreditsByAdmin({ userId: f.ordinary.id, operatorUserId: f.admin.id, operationId: randomUUID(), delta: 200 })
  await chat(ordinaryScope.clientId, ordinaryCookie).get()
  const warm = await fetch(f.origin + "/workspace?clientId=" + ordinaryScope.clientId, { headers: { cookie: ordinaryCookie } })
  assert.equal(warm.status, 200)
  await warm.arrayBuffer()
  const draft = await exerciseDraftInBrowser()
  await save("v3-draft", draft)
  console.log("PASS chat preview, draft, progress, replay, pause/resume, mobile restore, actual article and baseline PDF")
  const publishing = await exerciseOwnedPublishing()
  await save("v3-owned", publishing)
  console.log("PASS scoped demo account and explicit publication, receipt, retest and linked report")
  const cancellation = await exerciseCancellation()
  const { checkGeoPublishCatalogs } = await import("./assistant-v3-targets.mjs")
  const publishCatalogs = await checkGeoPublishCatalogs(f)
  const newsPreview = await exerciseNewsSelection()
  const { checkGeoIntake } = await import("./assistant-v3-intake.mjs")
  const intake = await checkGeoIntake(f)
  const calls = (await readFile("billing-provider.jsonl", "utf8")).trim().split("\n").map(line => JSON.parse(line))
  assert.equal(calls.filter(call => call.name === "article-draft").length, 2)
  await save("assistant-v3-acceptance", { status: "passed", draft, publishing, cancellation, publishCatalogs, newsPreview, intake,
    services: ["Chromium", "Next.js", "PostgreSQL", "Redis", "task worker", "local demo publisher"], models: "isolated fixture" })
  console.log("PASS pending cancellation requires explicit confirmation and creates no extra charge")
} catch (error) {
  console.error(error)
  await save("v3-failure", { message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined })
  process.exitCode = 1
} finally { await f.cleanup() }
process.exit(process.exitCode || 0)
