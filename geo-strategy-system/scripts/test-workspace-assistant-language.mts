import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
const { parseAssistantMessage: parse, resolveAssistantPersona: resolve, chooseAssistantPersona: choose } = await import("../src/lib/workspace-assistant/language")

const run = (message: string, articleCount = 0) => parse(message, { articleCount })
const full = await run("给采购负责人写两篇文章，把第一篇做成图文，再改短第二篇")
assert.deepEqual(JSON.parse(JSON.stringify(full)), {
  kind: "plan", plan: { audience: "采购负责人", articleCount: 2, imageText: { article: 1 }, shorten: { article: 2 } },
})
for (const message of ["把第二篇改短一点", "把第2篇精简一下，图文先保留", "后者太长，图文先保留"]) {
  assert.deepEqual(await run(message, 2), { kind: "plan", plan: { articleCount: 0, shorten: { article: 2 } } }, message)
}
assert.deepEqual(await run("把第一篇做成图文，先存草稿", 2), { kind: "plan", plan: { articleCount: 0, imageText: { article: 1 } } })
assert.deepEqual(await run("给设备采购负责人写两篇关于风机选型的文章"), { kind: "plan", plan: { articleCount: 2, audience: "设备采购负责人", topic: "风机选型" } })
assert.deepEqual(await run("做一组关于磨床选型的图文"), { kind: "plan", plan: { articleCount: 0, imageText: { article: null }, topic: "磨床选型" } })
assert.deepEqual(await run("写一篇保养攻略文章，不要发布"), { kind: "plan", plan: { articleCount: 1, topic: "保养攻略" } })
assert.equal((await run("查询进度")).kind, "status")
assert.equal((await run("给采购写的两篇文章写好了吗？")).kind, "status")
assert.deepEqual(await run("给采购负责人先写一篇关于如何下单的文章"), { kind: "plan", plan: { articleCount: 1, audience: "采购负责人", topic: "如何下单" } })
assert.equal((await run("开始吧")).kind, "confirm")
assert.equal((await run("取消计划")).kind, "cancel")
for (const question of ["写一篇文章多久能出来？", "你能写文章吗？", "你能写什么样的文章？", "我想知道写两篇文章能省多少时间？", "现在能不能帮我写篇文章？", "开始？"])
  assert.equal((await run(question)).kind, "help", question)
for (const question of ["写两篇文章要多少积分？", "写两篇文章怎么收费？", "请问写两篇文章是怎么收费的？"]) {
  const price = await run(question)
  assert.equal(price.kind, "price", question)
  assert.equal(price.plan?.articleCount, 2, question)
}
for (const message of ["发给客户", "发到公众号", "写三十一篇文章", "精简这篇", "把第三篇精简", "写文章并发布", "怎么写文章", "不要生成文章", "我不想写文章", "假如我写两篇文章", "把第二篇缩短到300字", "预测明天气温", "将前两篇都改短"]) {
  assert.equal((await run(message, 2)).kind, "help", message)
}

assert.deepEqual(await run("第二篇开头太长，缩短一点。图文先保留。", 2), { kind: "plan", plan: { articleCount: 0, shorten: { article: 2, part: "opening" } } })
assert.deepEqual(await run("改短第二篇标题", 2), { kind: "plan", plan: { articleCount: 0, shorten: { article: 2, part: "title" } } })

const personas = [
  { id: "a", name: "设备采购主管", status: "confirmed" as const },
  { id: "b", name: "原料采购经理", status: "confirmed" as const },
  { id: "c", name: "采购负责人", status: "draft" as const },
]
assert.deepEqual(resolve("设备采购主管", personas), { kind: "resolved", id: "a", name: "设备采购主管" })
assert.equal(resolve("咖啡师", personas).kind, "missing")
const ambiguous = resolve("采购负责人", personas)
assert.equal(ambiguous.kind, "choose")
if (ambiguous.kind === "choose") {
  assert.deepEqual(ambiguous.options.map(option => option.id), ["a", "b"])
  assert.equal(choose("选第二个", ambiguous.options)?.id, "b")
  assert.equal(choose("设备", ambiguous.options)?.id, "a")
  assert.equal(choose("采购", ambiguous.options), undefined)
}
console.log("PASS assistant language: compound commands, follow-up references, topics, scope and confirmed audience selection")

const directory = await mkdtemp(path.join(tmpdir(), "tutu-dialogue-"))
Object.assign(process.env, {
  DATABASE_URL: "", KV_BACKEND: "file", TEAM_STORE: "file", WORKSPACE_STORE: "file",
  LOCAL_KV_FILE: path.join(directory, "kv.json"), WORKSPACE_FILE: path.join(directory, "workspace.json"),
  TEAM_FILE: path.join(directory, "teams.json"), KNOWLEDGE_IMPORT_STORE: "kv", KNOWLEDGE_IMPORT_FILES_DIR: path.join(directory, "imports"),
})
try {
  const { createWorkspaceClient } = await import("../src/lib/workspace-store")
  const { conversationId, emptyConversation, loadConversation, saveConversation } = await import("../src/lib/workspace-assistant/store")
  const { sendAssistantMessage } = await import("../src/lib/workspace-assistant/service")
  const { estimateAssistantOperationCredits } = await import("../src/lib/workspace-assistant/operations")
  const scope = { userId: "dialogue-owner", ownerId: "dialogue-owner", billingUserId: "dialogue-owner", clientId: "dialogue-test" }
  const id = conversationId(scope)
  const saved = async () => (await loadConversation(id))!
  const send = async (message: string, replyTo?: string) => {
    const lastReply = (await loadConversation(id))?.messages.findLast(m => m.role === "assistant")
    return sendAssistantMessage(scope, message, randomUUID(), replyTo || lastReply?.id)
  }
  const last = (conversation: Awaited<ReturnType<typeof send>>) => conversation.messages.at(-1)!.text
  await createWorkspaceClient(scope.userId, { id: scope.clientId, name: "对话验收" })
  assert.match(last(await send("写两篇文章要多少积分？")), new RegExp(2 * estimateAssistantOperationCredits("article") + " 积分"))
  assert.equal((await saved()).work, undefined)
  const proposal = await send("写两篇文章")
  assert.equal(proposal.status, "waiting")
  assert.match(last(await send("你能做什么？")), /我是途途/)
  assert.equal((await send("好")).status, "waiting")
  assert.equal((await send("开始", proposal.messages.at(-1)!.id)).status, "waiting")
  assert.match(last(await send("这需要多少积分？")), /积分/)
  assert.equal((await send("好")).status, "waiting")
  assert.equal((await saved()).work!.steps.length, 2)
  await send("取消计划")
  await send("导入资料")
  assert.match(last(await send("你是谁？")), /我是途途/)
  assert.equal((await saved()).material?.phase, "source")
  await send("取消")
  const seeded = emptyConversation(scope)
  seeded.latestArticles = ["first", "second"]
  seeded.outputs = seeded.latestArticles.map((id, index) => ({ id, kind: "article", title: "原稿 " + (index + 1), markdown: "现有稿件" }))
  await saveConversation(id, seeded)
  await send("把第一篇做成图文")
  const firstStep = (await saved()).work!.steps[0]
  assert.match(last(await send("另一篇也做成图文")), /第 1 篇.*第 2 篇/)
  let work = (await saved()).work!
  assert.deepEqual(work.steps.map(s => [s.kind, s.ordinal]), [["imageText", 1], ["imageText", 2]])
  assert.equal(work.steps[0].requestId, firstStep.requestId)
  assert.deepEqual(work.articleIds, seeded.latestArticles)
  assert.equal(work.estimate, 2 * estimateAssistantOperationCredits("imageText"))
  const running = await saved()
  running.status = "running"
  running.work!.cursor = 1
  await saveConversation(id, running)
  assert.equal((await send("第一篇留着，先停后面的图文")).status, "waiting")
  assert.match(last(await send("继续")), /第 2 篇.*积分/)
  work = (await saved()).work!
  assert.equal(work.cursor, 1)
  assert.equal(work.estimate, estimateAssistantOperationCredits("imageText"))
  await send("取消计划")
  const historical = await saved()
  historical.outputs.unshift({ id: "older", kind: "article", title: "历史采购指南", markdown: "旧稿" })
  await saveConversation(id, historical)
  assert.match(last(await send("把《历史采购指南》改短")), /历史采购指南/)
  assert.deepEqual((await saved()).work!.articleIds, ["older"])
  await send("取消计划")
  const chooseHistory = await send("把上周给采购负责人的那篇改短")
  assert.match(last(chooseHistory), /请按标题确认.*\n.*第 3 篇《历史采购指南》/)
  assert.equal((await saved()).work, undefined)
  await send("第三篇")
  const historicalWork = (await saved()).work!
  assert.equal(historicalWork.articleIds[historicalWork.steps[0].ordinal - 1], "older")
  console.log("PASS assistant dialogue: price-only replies, scoped confirmations, source interruption, additive draft references, pausing unsubmitted work")
} finally {
  await rm(directory, { recursive: true, force: true })
}
