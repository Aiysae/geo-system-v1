import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { unlink, writeFile } from "node:fs/promises"
import { setTimeout as delay } from "node:timers/promises"
import { evidence, save, startFixture, until, type Fixture } from "./harness.mjs"
import type { GeoWorkflowInput, GeoWorkflowRun, GeoWorkflowStepKind } from "../../src/lib/geo-workflow/types"

const passed: string[] = []
function pass(message: string) { passed.push(message); console.log("PASS", message) }
function step(run: GeoWorkflowRun, id: GeoWorkflowStepKind) {
  const value = run.steps.find(item => item.id === id)
  assert.ok(value, "Missing step: " + id)
  return value
}
function providerCalls(file = "workflow-provider.jsonl") {
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : []
}
const fixture = await startFixture()
let success = false
try {
  const { api, ownCookie, scope, account } = fixture
  const savedRevisions = new Map<string, string>()
  const get = async (id: string, cookie = ownCookie) => {
    const run = (await api("/api/geo-workflows/" + id, { cookie })).data.run as GeoWorkflowRun
    if (savedRevisions.get(id) !== run.updatedAt) { await save("run-" + id, run); savedRevisions.set(id, run.updatedAt) }
    return run
  }
  const change = async (id: string, action: "pause" | "resume" | "cancel", cookie = ownCookie) =>
    (await api("/api/geo-workflows/" + id, { cookie, method: "PATCH", body: { action } })).data.run as GeoWorkflowRun
  const submit = async (input: GeoWorkflowInput, cookie = ownCookie, statuses = [200, 202]) =>
    (await api("/api/geo-workflows", { cookie, body: input, statuses })).data as { run: GeoWorkflowRun; reused: boolean }
  const waitRun = async (id: string, check: (run: GeoWorkflowRun) => boolean, label: string, timeout = 180_000, cookie = ownCookie) =>
    until(async () => { const run = await get(id, cookie); return check(run) ? run : false }, label, timeout)
  const input: GeoWorkflowInput = {
    clientId: scope.clientId, requestId: randomUUID(), goal: "核验探针随箱校准记录，形成可追溯的发布与复测报告",
    questions: ["采购探针校准码时怎样核验随箱记录？"], questionCount: 1, models: ["qwen"],
    modelProvider: "qwen", model: "qwen-plus", platforms: ["csdn"], articleCount: 1,
    publishMode: "owned", accountIds: [account.id], publishAuthorized: true,
    maxCredits: 200, retestDelayHours: 0.0005,
    knowledge: { mode: "import", text: "探针独有已核实的校准码 FIXTURE-SIGNED-4731。", name: "workflow-facts.txt", autoCommit: true },
  }
  if (process.argv.includes("--mandate")) {
    await (await import("./mandate.mjs")).verifyMandate(fixture, input)
    await save("summary", { mode: "mandate", completedAt: new Date().toISOString(), evidence })
    success = true
  } else if (process.argv.includes("--writing-only")) {
    fixture.startWorker()
    const seed = await submit({ ...input, publishMode: "drafts", accountIds: [], publishAuthorized: false })
    await waitRun(seed.run.id, run => {
      assert.ok(!["failed", "blocked"].includes(run.status), run.error)
      return run.status === "succeeded"
    }, "writing scenarios bootstrap", 240_000)
    const { runWritingScenarios } = await import("./writing.mjs")
    await runWritingScenarios(fixture, input, pass)
    await save("summary", { mode: "writing-only", completedAt: new Date().toISOString(), passed, evidence,
      notExecuted: ["real external media publishing", "public-domain deployment", "real customer acceptance", "paid model calls"] })
    success = true
    if (process.argv.includes("--ui-handoff")) {
      await save("ui-session", { origin: fixture.origin, cookie: ownCookie, clientId: scope.clientId, runId: seed.run.id })
      console.log("UI fixture ready:", fixture.origin, "session:", evidence + "/ui-session.json")
      await until(() => existsSync(evidence + "/ui-complete"), "UI handoff completion", 600_000)
    }
  } else if (process.argv.includes("--remaining")) {
    // Focused reruns still create/commit knowledge through the real workflow.
    fixture.startWorker()
    const seeded = await submit({ ...input, publishMode: "drafts", accountIds: [], publishAuthorized: false })
    await waitRun(seeded.run.id, run => {
      assert.ok(!["failed", "blocked"].includes(run.status), run.error)
      return step(run, "knowledge").status === "succeeded"
    }, "remaining scenarios knowledge bootstrap")
    await change(seeded.run.id, "cancel")
    await waitRun(seeded.run.id, run => run.status === "cancelled", "bootstrap cancellation")
    const { runRecoveryScenarios } = await import("./scenarios.mjs")
    await runRecoveryScenarios(fixture, input, pass)
    const { runExtensionScenarios } = await import("./extensions.mjs")
    await runExtensionScenarios(fixture, input, pass)
    await save("summary", { mode: "remaining", completedAt: new Date().toISOString(), passed, evidence })
    success = true
  } else {
  const preview = (await api("/api/geo-workflows", { cookie: ownCookie, body: { ...input, dryRun: true } })).data.preview
  assert.equal(preview.billing, "premium")
  assert.equal(preview.questionWalletCredits || 0, 0)
  const generatedInput = { ...input, questions: [], questionCount: 3, requestId: randomUUID() }
  const generated = (await api("/api/geo-workflows", { cookie: ownCookie, body: { ...generatedInput, dryRun: true } })).data.preview
  assert.equal(generated.canStart, false)
  assert.equal(generated.questionWalletCredits, generated.steps.find((entry: {id:string}) => entry.id === "questions").estimatedCredits)
  assert.ok(generated.questionWalletCredits > 0)
  assert.ok(generated.warnings.some((warning: string) => warning.includes("普通积分")))
  const declined = await api("/api/geo-workflows", { cookie: ownCookie, body: generatedInput, statuses: [400] })
  assert.match(declined.data.error, /普通积分/u)
  assert.equal(await fixture.getCredits(fixture.owner.id), 0)
  assert.equal((await fixture.wallet()).credits.held, 0)
  pass("Automatic detection questions require ordinary credits; provided questions use no ordinary credits")
  assert.equal(preview.canStart, true, JSON.stringify(preview))
  assert.equal(await fixture.getCredits(fixture.owner.id), 0)
  await save("preview", preview)
  const walletBeforeUnavailable = await fixture.wallet()
  const unavailable = (await api("/api/geo-workflows", { cookie: ownCookie, body: { ...input, models: ["qwen", "zhipu"], dryRun: true } })).data.preview
  assert.equal(unavailable.canStart, false)
  assert.match(unavailable.warnings.join(" "), /智谱|就绪/)
  assert.deepEqual(await fixture.wallet(), walletBeforeUnavailable)
  await save("unavailable-model-preview", unavailable)
  const copies = await Promise.all(Array.from({ length: 5 }, () => submit(input)))
  assert.equal(copies.filter(copy => !copy.reused).length, 1)
  assert.equal(new Set(copies.map(copy => copy.run.id)).size, 1)
  const mainId = copies[0].run.id
  await submit({ ...input, goal: "同一请求更换配置" }, ownCookie, [400, 409])
  await api("/api/geo-workflows/" + mainId, { cookie: fixture.ordinaryCookie, statuses: [403, 404] })
  await change(mainId, "pause")
  fixture.startWorker()
  await delay(1_200)
  const paused = await get(mainId)
  assert.equal(paused.status, "paused")
  assert.equal(paused.steps.flatMap(item => item.children).length, 0)
  await save("paused-before-work", paused)
  pass("5 identical HTTP submissions create one workflow; conflicting input and foreign owner are rejected; paused workflow creates no children")

  // A real child task commits its draft checkpoint before the process is killed.
  await writeFile("workflow-hold-article-judge", "hold")
  fixture.demo.fault(account.id, "expire")
  await change(mainId, "resume")
  await until(async () => {
    const run = await get(mainId)
    assert.ok(!["blocked", "failed"].includes(run.status), JSON.stringify(run, null, 2).slice(-5000))
    return providerCalls().some(call => call.name === "article-judge")
  }, "real article checkpoint before worker restart", 240_000)
  const beforeRestart = await get(mainId)
  const beforeChildren = step(beforeRestart, "content").children.map(child => child.id)
  assert.equal(beforeChildren.length, 1)
  const beforeLedger = await fixture.db.query("SELECT id,request_id,action,credits,status FROM geo_premium_operations WHERE owner_user_id=$1 AND client_id=$2 ORDER BY request_id,action", [scope.ownerUserId, scope.clientId])
  const draftCalls = providerCalls("billing-provider.jsonl").filter(call => call.name === "article-draft").length
  assert.equal(draftCalls, 1)
  await save("before-worker-kill", { run: beforeRestart, ledger: beforeLedger.rows, wallet: await fixture.wallet(), draftCalls })
  await fixture.stopService("worker", "SIGKILL")
  await unlink("workflow-hold-article-judge")
  fixture.startWorker()
  const waitingAccount = await waitRun(mainId, run => {
    assert.ok(run.status !== "failed", JSON.stringify(run))
    const publishing = step(run, "publishing").children.find(child => child.kind === "publishingBatch")
    if (!publishing || !["waiting", "blocked"].includes(run.status)) return false
    const tasks = fixture.publisherStore.snapshot(fixture.owner.id).tasks.filter((task: { batch_id: string }) => task.batch_id === publishing.id)
    return tasks.length > 0 && tasks.every((task: { state: string }) => task.state === "waiting_login")
  }, "expired publisher account preserved for login", 240_000)
  assert.deepEqual(step(waitingAccount, "content").children.map(child => child.id), beforeChildren)
  assert.equal(providerCalls("billing-provider.jsonl").filter(call => call.name === "article-draft").length, draftCalls,
    "Restart must reuse the article draft checkpoint")
  const beforeLogin = fixture.publisherStore.snapshot(fixture.owner.id)
  const mainPublishing = step(waitingAccount, "publishing").children.find(child => child.kind === "publishingBatch")
  assert.ok(mainPublishing)
  const pendingTasks = beforeLogin.tasks.filter((task: { batch_id: string }) => task.batch_id === mainPublishing.id)
  assert.ok(pendingTasks.length > 0)
  assert.ok(pendingTasks.every((task: { state: string }) => task.state === "waiting_login"), JSON.stringify(pendingTasks))
  await save("expired-account", { run: waitingAccount, tasks: pendingTasks, wallet: await fixture.wallet() })
  await fixture.loginDemo(account.id)
  if (waitingAccount.status === "blocked") await change(mainId, "resume")
  const completed = await waitRun(mainId, run => {
    assert.ok(!["failed", "blocked"].includes(run.status), JSON.stringify(run).slice(-5000))
    return run.status === "succeeded"
  }, "full background workflow", 240_000)
  assert.equal(completed.completedScope, "closed_loop")
  assert.equal(await fixture.getCredits(fixture.owner.id), 0)
  await assertArtifactChain(fixture, completed)
  const afterLedger = await fixture.db.query("SELECT id,request_id,action,credits,status FROM geo_premium_operations WHERE owner_user_id=$1 AND client_id=$2 ORDER BY request_id,action", [scope.ownerUserId, scope.clientId])
  assert.equal(afterLedger.rows.filter(row => row.action.startsWith("article")).length, 1)
  assert.ok(afterLedger.rows.every(row => row.status === "settled"))
  const stable = await fixture.wallet()
  assert.equal(stable.credits.held, 0)
  assert.equal(stable.credits.spent, afterLedger.rows.reduce((sum, row) => sum + row.credits, 0))
  assert.deepEqual(stable.commercial, { granted: 7200, available: 7200, held: 0, spent: 0, expired: 0 })
  assert.equal((await submit(input)).run.id, mainId)
  await delay(500)
  assert.deepEqual(await fixture.wallet(), stable)
  await save("closed-loop", { run: completed, ledger: afterLedger.rows, wallet: stable,
    restartedWorker: true, articleDraftCalls: draftCalls, browserConnections: 0, externalAgentConnections: 0 })
  pass("Independent worker resumes after SIGKILL with the same article child/draft and one charge; expired demo account resumes; committed knowledge, baseline, reused writing inputs, plan, article, receipt, retest and report are linked")

  if (process.argv.includes("--writing") || process.argv.includes("--full")) {
    const { runWritingScenarios } = await import("./writing.mjs")
    await runWritingScenarios(fixture, input, pass)
  }
  if (process.argv.includes("--full")) {
    const { runRecoveryScenarios } = await import("./scenarios.mjs")
    await runRecoveryScenarios(fixture, input, pass)
    const { runExtensionScenarios } = await import("./extensions.mjs")
    await runExtensionScenarios(fixture, input, pass)
  }
  await save("summary", { completedAt: new Date().toISOString(), passed, evidence,
    notExecuted: ["real external media publishing", "public-domain deployment", "real customer acceptance", "paid model calls"] })
  success = true
  if (process.argv.includes("--ui-handoff")) {
    await save("ui-session", { origin: fixture.origin, cookie: ownCookie, clientId: scope.clientId, runId: mainId })
    console.log("UI fixture ready:", fixture.origin, "session:", evidence + "/ui-session.json")
    await until(() => existsSync(evidence + "/ui-complete"), "UI handoff completion", 600_000)
  }
  }
} catch (error) {
  success = false
  console.error(error)
  await save("failure", { message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined, passed })
} finally {
  await fixture.cleanup()
  process.exit(success ? 0 : 1)
}

async function assertArtifactChain(fixture: Fixture, run: GeoWorkflowRun) {
  const { api, ownCookie, owner, scope } = fixture
  const { getOwnedStoredArticleBatch } = await import("../../src/lib/article-batches/store")
  const { listWorkspaceClients } = await import("../../src/lib/workspace-store")
  const client = (await listWorkspaceClients(owner.id)).find(row => row.client.id === scope.clientId)!.client
  const imported = client.knowledgeBase?.assets.find(asset => asset.content.includes("FIXTURE-SIGNED-4731"))
  assert.ok(imported, "Workflow must commit actual imported knowledge")
  assert.ok(step(run, "knowledge").children.some(child => child.kind === "knowledgeImport"))
  const content = step(run, "content").children.find(child => child.kind === "articleBatch")
  assert.ok(content)
  const batch = await getOwnedStoredArticleBatch(content.id, owner.id)
  assert.ok(batch && batch.items.length === 1)
  assert.match(batch.items[0].markdown || "", /FIXTURE-SIGNED-4731/)
  assert.equal(batch.items[0].topic, run.input.questions![0], "Single-article path must preserve the selected question")
  assert.equal(batch.items[0].status, "succeeded")
  assert.equal(batch.basePayload.keywords, "", "Batch defaults must not mix unrelated strategy keywords")
  assert.equal(step(run, "strategy").status, "skipped")
  assert.equal(step(run, "strategy").children.length, 0)
  assert.equal(step(run, "strategy").estimatedCredits, 0)
  assert.equal(step(run, "planning").data.sourceStrategyId, undefined)
  const snapshot = fixture.publisherStore.snapshot(owner.id)
  const publishing = step(run, "publishing").children.find(child => child.kind === "publishingBatch")!
  const tasks = snapshot.tasks.filter((task: { batch_id: string }) => task.batch_id === publishing.id)
  assert.equal(tasks.length, 1)
  assert.equal(tasks[0].state, "published")
  assert.ok(tasks[0].remote_url)
  const transferred = step(run, "transfer").data.imported as Array<{ batchId: string; articleIds: string[] }>
  assert.equal(transferred[0].batchId, batch.id)
  assert.ok(transferred[0].articleIds.includes(tasks[0].article_id))
  const saved = fixture.publisherStore.task(owner.id, tasks[0].id)
  assert.match(saved.snapshot.markdown, /FIXTURE-SIGNED-4731/)
  const refs = run.outputRefs
  for (const id of ["baseline", "planning", "content", "transfer", "publishing", "retest", "report"] as const)
    assert.ok(step(run, id).outputRefs.length, "Output reference missing: " + id)
  const baselineId = step(run, "baseline").children.find(child => child.kind === "penetration")?.id
  const retestId = step(run, "retest").children.find(child => child.kind === "penetration")?.id
  assert.ok(baselineId && retestId && baselineId !== retestId)
  for (const id of [baselineId, retestId]) {
    const data = (await api("/api/penetration/jobs/" + id, { cookie: ownCookie })).data
    assert.ok(JSON.stringify(data).includes("隔离探针"), "Detection output must contain the fixture response")
  }
  const reportStep = step(run, "report")
  assert.equal(reportStep.data.baselineJobId, baselineId)
  assert.equal(reportStep.data.retestJobId, retestId)
  assert.ok(JSON.stringify(reportStep.data.receipts).includes(tasks[0].remote_url))
  const reportRef = reportStep.outputRefs.find(ref => ref.kind === "report")!
  const report = await fetch(fixture.origin + reportRef.url, { headers: { cookie: ownCookie } })
  assert.equal(report.status, 200)
  assert.match(report.headers.get("content-type") || "", /application\/pdf/)
  const pdf = Buffer.from(await report.arrayBuffer())
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-")
  assert.ok(pdf.length > 1_000)
  await writeFile(evidence + "/closed-loop-report.pdf", pdf)
  await save("artifact-chain", { importedKnowledge: imported, articleBatch: batch, publishingTasks: tasks,
    publishedSnapshot: saved.snapshot, baselineId, retestId, outputs: refs, reportBytes: pdf.length, reportData: reportStep.data })
}
