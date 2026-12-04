import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { gzipSync } from "node:zlib"

const directory = await mkdtemp(path.join(tmpdir(), "tutu-native-"))
Object.assign(process.env, { DATABASE_URL: "", KV_BACKEND: "file", TEAM_STORE: "file", WORKSPACE_STORE: "file",
  LOCAL_KV_FILE: path.join(directory, "kv.json"), WORKSPACE_FILE: path.join(directory, "workspace.json"),
  TEAM_FILE: path.join(directory, "team.json"), SYSTEM_OUTPUT_STORE: "file", SYSTEM_OUTPUT_FILE: path.join(directory, "outputs.json"),
  PENETRATION_HISTORY_STORE: "file", PENETRATION_HISTORY_FILE: path.join(directory, "history.json") })
try {
  const { emptyConversation } = await import("../src/lib/workspace-assistant/store")
  const { parseNativeRequest } = await import("../src/lib/workspace-assistant/native-language")
  const { handleNativeTurn, refreshNativeTasks, hasActiveNativeTasks } = await import("../src/lib/workspace-assistant/native-actions")
  const { createWorkspaceClient } = await import("../src/lib/workspace-store")
  const { listClientFeedbackReports } = await import("../src/lib/client-feedback/store")
  const { answer } = await import("../src/lib/workspace-assistant/plans")
  const { estimateFeatureCredits } = await import("../src/lib/pricing")
  const scope = { clientId: "native-fixture", userId: "user", ownerId: "user", billingUserId: "user" }
  await createWorkspaceClient(scope.userId, { id: scope.clientId, name: "演示企业", ourBrand: "演示品牌", industry: "泵",
    questions: ["采购泵怎么选？", "泵怎么维护？"], competitors: ["甲企业"], selectedModels: ["doubao"], penetrationSamplesPerQuestion: 2 })
  const { interpretNativeRequest } = await import("../src/lib/workspace-assistant/native-semantic")
  let calls = 0
  const pick = async () => { calls++; return {kind:"competitors",names:["竞品甲"]} }
  const phrase = "帮我看看我们和竞品甲在采购决策上差在哪里"
  assert.equal(parseNativeRequest(phrase),undefined)
  assert.deepEqual(await interpretNativeRequest(phrase,scope.userId,pick), {kind:"competitors",names:["竞品甲"],decisionFocus:true})
  for (const query of ["帮我看看上周在豆包的品牌表现","帮我看看这轮用了哪些关键词","怎么做竞品分析","帮我看看以前的竞品对比","帮我查查上轮结果","帮我盘点关键词，然后把报告发布出去","帮我写一篇关于竞品差异的文章","帮我看看要多少积分"])
    assert.equal(await interpretNativeRequest(query,scope.userId,pick),undefined,query)
  assert.equal(calls,1)
  assert.equal((await interpretNativeRequest(phrase,scope.userId, async()=>({kind:"competitors",names:["另一个客户"]})))?.kind,"help")
  assert.equal((await interpretNativeRequest(phrase,scope.userId, async()=>({kind:"delete",ids:["*"]})))?.kind,"help")
  assert.equal((await interpretNativeRequest(phrase,scope.userId, async()=>{throw Error("model offline")}))?.kind,"help")
  const state = emptyConversation(scope)
  const pending = () => state.native?.pending
  const send = async (text: string, replyTo?: string) => {
    const prev = state.messages.findLast(m => m.role === "assistant")
    state.messages.push({ role: "user", text, id: randomUUID() })
    return handleNativeTurn(state, text, replyTo ?? prev?.id)
  }
  for (const s of ["写一篇关于竞品分析的文章","对比上周和本周两轮的品牌提及率","把第二篇改成图文","这轮有哪些发布回执","不要生成关键词策略"]) assert.equal(parseNativeRequest(s), undefined, s)
  assert.equal(await send("单独测一下我们在豆包上的品牌提及率，只检测。"), true)
  assert.equal(state.native?.pending?.credits, estimateFeatureCredits("penetrationSlot",4))
  assert.deepEqual(state.native?.pending?.plan.payload.models, ["doubao"])
  assert.equal(await send("确认对比"), true)
  assert.equal(state.native?.tasks?.length || 0, 0)
  assert.ok(await send("生成竞品对比"))
  assert.deepEqual(state.native?.pending?.plan.payload.selectedCompetitors, ["甲企业"])
  assert.ok(await send("生成关键词策略要多少积分？"))
  assert.match(state.messages.at(-1)!.text, /本次是询价/u)
  assert.equal(pending(), undefined)
  assert.equal(await send("好"), false)
  assert.ok(await send("生成上周周报"))
  const original = state.native!.pending!
  assert.equal(original.credits, 0)
  answer(state, "我是途途。")
  assert.equal(await send("好"), false)
  assert.equal(await send("确认执行"), false)
  assert.deepEqual(await listClientFeedbackReports(scope.ownerId, scope.clientId), [])
  assert.ok(await send("生成上周周报"))
  const preview = state.messages.at(-1)!.id
  assert.ok(await send("确认执行","outdated"))
  assert.notEqual(state.messages.at(-1)!.id, preview)
  assert.deepEqual(await listClientFeedbackReports(scope.ownerId, scope.clientId), [])
  assert.ok(await send("确认执行"))
  assert.match(state.messages.at(-1)!.text, /已保存为草稿/u)
  const reports = await listClientFeedbackReports(scope.ownerId, scope.clientId)
  assert.equal(reports.length, 1)
  assert.equal(reports[0].status, "draft")
  assert.match(state.messages.at(-1)!.text, new RegExp(reports[0].id))
  assert.equal(await send("确认执行"), false)
  assert.equal((await listClientFeedbackReports(scope.ownerId, scope.clientId)).length, 1)
  const { buildBackgroundSystemOutputRecord } = await import("../src/lib/system-output/builders")
  const { saveSystemOutputRecord } = await import("../src/lib/system-output/store")
  const now = new Date().toISOString()
  for (let i = 1; i <= 2; i++) {
    const job = "bgjob_fixture_" + i
    const markdown = "# 泵选型指南 " + i + "\n\n请保留报价 880 元。"
    const saved = buildBackgroundSystemOutputRecord({ ownerUserId: scope.ownerId, actorUserId: scope.userId, clientId: scope.clientId,
      clientName: "演示企业", taskId: job, kind: "articleGeneration", createdAt: now, completedAt: now,
      request: { promptKey: "selectionPitfallGuide" }, result: { article: markdown } })
    await saveSystemOutputRecord(scope.ownerId, saved)
    state.outputs.push({ kind: "article", id: job, jobId: job, markdown, title: "泵选型指南 " + i, version: 1 })
    state.latestArticles.push(job)
  }
  assert.ok(await send("把第二篇改得口语一点，保留报价"))
  assert.equal(state.native!.pending!.plan.sourceJob, "bgjob_fixture_2")
  assert.equal(state.native!.pending!.plan.payload.assistantRevisionInstruction, "把第二篇改得口语一点,保留报价")
  const { kv } = await import("../src/lib/kv")
  const draft = "bgjob_fixture_result"
  state.native!.tasks = [{ kind: "rewrite", id: draft, label: "把第二篇改得口语一点", sourceId: "bgjob_fixture_2", sourceJob: "bgjob_fixture_2" }]
  await kv.set("geo:background-jobs:" + draft, { id:draft, kind:"articleGeneration", ownerUserId:scope.userId,
    workspaceOwnerUserId:scope.ownerId, clientId:scope.clientId, requestId:randomUUID(), status:"succeeded", createdAt:now, updatedAt:now,
    reservation:{}, payloadGzip:gzipSync("{}").toString("base64"), outputSavedAt:now, progressPercent:100, stage:"完成", result:{article:"# 改写后的第二篇\n\n这台泵报价 880 元。"} })
  assert.equal(hasActiveNativeTasks(state),true)
  const countBeforePoll = state.messages.length
  assert.equal(await refreshNativeTasks(state),true)
  assert.equal(await refreshNativeTasks(state),false)
  assert.equal(state.messages.length,countBeforePoll+1)
  assert.equal(hasActiveNativeTasks(state),false)
  assert.match(state.messages.at(-1)!.text, /这台泵报价 880 元/u)
  assert.equal(state.outputs[1].jobId,draft)
  assert.equal(state.outputs[1].version,2)
  assert.equal(state.outputs[0].version,1)
  const { sendAssistantMessage } = await import("../src/lib/workspace-assistant/service")
  const submit = (text: string, previous?: string) => sendAssistantMessage(scope, text, randomUUID(), previous)
  let response = await submit("生成周报")
  assert.match(response.messages.at(-1)!.text, /预计 0 积分/u)
  response = await submit("这需要多少积分？", response.messages.at(-1)!.id)
  assert.match(response.messages.at(-1)!.text, /0 积分/u)
  response = await submit("好", response.messages.at(-1)!.id)
  assert.equal((await listClientFeedbackReports(scope.ownerId, scope.clientId)).length, 1, "询价后说好不能生成周报")
  response = await submit("生成周报", response.messages.at(-1)!.id)
  response = await submit("确认执行", response.messages.at(-1)!.id)
  assert.match(response.messages.at(-1)!.text, /已保存为草稿/u)
  assert.equal((await listClientFeedbackReports(scope.ownerId, scope.clientId)).length, 2)
  const other = emptyConversation({ ...scope, ownerId: "foreign" })
  assert.ok(await handleNativeTurn(other, "生成关键词策略")); assert.equal(other.native?.pending, undefined)
  assert.match(other.messages.at(-1)!.text, /权限/u)
  console.log("PASS native assistant: scoped estimates, saved inputs, isolated report execution, replays, stale confirmations, incidental mentions")
} finally { await rm(directory, { recursive: true, force: true }) }
