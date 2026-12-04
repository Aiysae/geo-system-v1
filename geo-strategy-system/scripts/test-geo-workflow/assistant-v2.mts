import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { writeFile, readFile, unlink } from "node:fs/promises"
import path from "node:path"
import type { AssistantConversation } from "../../src/lib/workspace-assistant/types"
import type { ClientKnowledgeBase } from "../../src/types/geo-methodology"
import { evidence, save, startFixture, until, type Fixture } from "./harness.mjs"

const calls = async (name: string) => (await readFile(name, "utf8")).trim().split("\n").filter(Boolean).map(line => JSON.parse(line))

async function checkPreviouslyPastedSource(f: Fixture, sourceText: string) {
  const clientId = "workflow-pasted-probe"
  const cookie = f.memberCookie
  const endpoint = "/api/workspace-assistant"
  const send = async (message: string): Promise<AssistantConversation> =>
    (await f.api(endpoint, { cookie, body: { clientId, message, requestId: randomUUID() } })).data.conversation
  const knowledge = async (): Promise<ClientKnowledgeBase> =>
    (await f.api("/api/workspace/clients/" + clientId + "?sections=knowledgeBase", { cookie })).data.snapshot.sections.knowledgeBase.knowledgeBase
  const extractionCount = async () => (await calls("workflow-provider.jsonl")).filter(call => call.name === "knowledge-extract").length
  await f.api("/api/workspace/clients", { cookie, statuses: [201], body: { client: {
    id: clientId, name: "隔离探针", ourBrand: "隔离探针", industry: "仪器", selectedModels: ["qwen"], questions: [], competitors: [],
    knowledgeBase: { schemaVersion: 2, subjectType: "brand", subjectName: "隔离探针", assets: [{
      id: "unrelated-audience", kind: "other", title: "目标客群", content: "财务总监关注结算周期。",
      evidenceLevel: "primary", status: "reviewed", subjectName: "隔离探针", sourceFileName: "此前的财务访谈.txt",
    }] },
  } } })
  await f.adjustCreditsByAdmin({ userId: f.member.id, operatorUserId: f.admin.id, operationId: randomUUID(), delta: 100 })
  const before = await f.getCredits(f.member.id)
  const initialJobs = await extractionCount()
  const plan = await send("导入这份资料\n资料如下：\n" + sourceText)
  assert.deepEqual(plan.messages.at(-2)?.files, ["粘贴资料.txt"])
  const quoted = Number(plan.messages.at(-1)?.text.match(/合计预计\s*(\d+)/u)?.[1])
  assert.ok(quoted > 0)
  assert.equal((await send("开始")).status, "running")
  await until(async () => {
    const state: AssistantConversation = (await f.api(endpoint + "?clientId=" + clientId, { cookie })).data.conversation
    assert.notEqual(state.status, "failed", state.progress)
    return state.status === "waiting" && state.messages.some(m => m.materials?.some(fact => fact.selectable && fact.content.includes("随箱校准记录")))
  }, "review facts extracted from pasted material")
  const committed = await send("确认资料")
  assert.equal(committed.status, "idle")
  const imported = await knowledge()
  assert.ok(imported.assets.some(a => a.sourceFileName === "粘贴资料.txt" && a.content.includes("FIXTURE-SIGNED-4731")))
  assert.ok(imported.assets.some(a => a.sourceFileName === "此前的财务访谈.txt"))
  assert.equal(imported.audiencePersonas?.length || 0, 0)
  const afterImport = await f.getCredits(f.member.id)
  assert.equal(before - afterImport, quoted)
  assert.equal(await extractionCount() - initialJobs, 1)

  const candidates = await send("从刚才的资料整理客群")
  assert.equal(candidates.status, "waiting")
  const cards = candidates.messages.at(-1)?.personas || []
  assert.deepEqual(cards.map(card => card.name), ["采购负责人", "企业老板", "生产主管"])
  assert.ok(cards.every(card => card.source.includes("粘贴资料.txt")))
  const completed = await send("只保留第一张存草稿")
  assert.equal(completed.status, "idle")
  const saved = (await knowledge()).audiencePersonas || []
  assert.deepEqual(saved.map(card => [card.id, card.name, card.status]), [[cards[0].id, cards[0].name, "draft"]])
  assert.equal(await f.getCredits(f.member.id), afterImport)
  assert.equal(await extractionCount() - initialJobs, 1)
  return { source: "粘贴资料.txt", importJobs: 1, settled: before - afterImport, draft: saved[0].name, additionalCredits: 0 }
}

const f = await startFixture()
const session = path.resolve("assistant-v2-session.json")
try {
  const { clientId } = f.ordinaryScope
  const cookie = f.ordinaryCookie
  const endpoint = "/api/workspace-assistant"
  const tenant = "/api/workspace/clients/" + clientId
  const query = endpoint + "?clientId=" + encodeURIComponent(clientId)
  const sourceName = "受众访谈.txt"
  const sourceText = "ASSISTANT-V2-INTAKE 隔离探针的受众访谈\n探针独有已核实的校准码 FIXTURE-SIGNED-4731。\n采购负责人关注探针的随箱校准记录；企业老板关注投入回报；生产主管关注产线兼容能力。"
  await f.adjustCreditsByAdmin({ userId: f.ordinary.id, operatorUserId: f.admin.id, operationId: randomUUID(), delta: 100 })
  const before = await f.getCredits(f.ordinary.id)
  await writeFile(session, JSON.stringify({ origin: f.origin, clientId, cookie, sourceName, sourceText }), { mode: 0o600 })
  f.startWorker()
  // Compile the authenticated chat routes before typing into a fresh webpack dev process.
  await f.api(query, { cookie })
  await f.api(endpoint + "/attachments", { method: "POST", statuses: [401] })
  const warm = await fetch(f.origin + "/workspace?clientId=" + clientId, { headers: { cookie } })
  assert.equal(warm.status, 200)
  await warm.arrayBuffer()
  const browser = spawn(process.execPath, ["scripts/test-geo-workflow/assistant-v2-browser.cjs", session, evidence], { stdio: "inherit" })
  assert.equal((await once(browser, "exit"))[0], 0, "Browser journey")
  const conversation = (await f.api(query, { cookie })).data.conversation as AssistantConversation
  const snap = (await f.api(tenant + "?sections=knowledgeBase", { cookie })).data.snapshot
  const kb = snap.sections.knowledgeBase.knowledgeBase as ClientKnowledgeBase
  const saved = kb.audiencePersonas || []
  assert.equal(saved.length, 2)
  assert.ok(saved.every(card => card.status === "confirmed" && card.source.includes(sourceName)))
  assert.ok(!saved.some(card => card.name.includes("生产")))
  const article = conversation.outputs.find(o => o.kind === "article")!
  const buyer = saved.find(card => card.name.includes("采购"))!
  assert.equal(article.audiencePersonaId, buyer.id)
  assert.ok(kb.assets.some(asset => asset.sourceFileName === sourceName && asset.content.includes("FIXTURE-SIGNED-4731")))
  assert.equal((await calls("workflow-provider.jsonl")).filter(e => e.name === "knowledge-extract").length, 1)
  const drafts = (await calls("billing-provider.jsonl")).filter(e => e.name === "article-draft")
  assert.equal(drafts.length, 1)
  assert.ok(drafts[0].user.includes(buyer.name) && drafts[0].user.includes("随箱校准记录") && drafts[0].user.includes("FIXTURE-SIGNED-4731"))
  const quote = conversation.messages.find(m => m.text.includes("合计预计"))!
  const expected = Number(quote.text.match(/合计预计\s*(\d+)/)?.[1])
  const cost = before - await f.getCredits(f.ordinary.id)
  assert.equal(cost, expected)
  const userTurns = conversation.messages.filter(m => m.role === "user")
  for (const m of userTurns.slice(1)) {
    const replay = await f.api(endpoint, { cookie, body: { clientId, message: m.text, requestId: m.id } })
    assert.deepEqual(replay.data.conversation, conversation)
  }
  await f.api(query, { cookie: f.memberCookie, statuses: [403] })
  assert.equal(before - await f.getCredits(f.ordinary.id), cost)
  // A separate pasted submission can be previewed and cancelled without starting extraction.
  const pasted = await f.api(endpoint, { cookie, body: { clientId, requestId: randomUUID(),
    message: "导入这份资料\n资料如下：\n客服主管关注故障处理响应。" } })
  assert.equal(pasted.data.conversation.status, "waiting")
  assert.deepEqual(pasted.data.conversation.messages.at(-2).files, ["粘贴资料.txt"])
  await f.api(endpoint, { cookie, body: { clientId, requestId: randomUUID(), message: "取消" } })
  assert.equal(before - await f.getCredits(f.ordinary.id), cost)
  const reusedPaste = await checkPreviouslyPastedSource(f, sourceText)
  await save("assistant-v2-acceptance", { status: "passed", confirmed: saved.map(p => ({ id: p.id, name: p.name, source: p.source })),
    article: { id: article.id, audiencePersonaId: article.audiencePersonaId }, importedFacts: kb.assets.length,
    importJobs: 1, articleJobs: 1, quoted: expected, settled: cost, replayExtraCredits: 0, pastedPreviewCancelled: true,
    reusedPaste, services: "Chromium, Next.js, PostgreSQL, Redis, worker", model: "isolated fixture" })
  console.log("PASS V2 file, source, review, selection, scoped writing, replay, pricing and pasted text")
} catch (error) { console.error(error); process.exitCode = 1 } finally {
  await unlink(session).catch(() => {})
  await f.cleanup()
}
process.exit(process.exitCode || 0)
