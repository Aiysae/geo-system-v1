import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type { GeoWorkflowRun } from "../src/lib/geo-workflow/types"
import type { ModelKey, PenetrationHistoryRequestSnapshot } from "../src/types"
import type { ClientFeedbackReport } from "../src/types/client-feedback"

const dir = await mkdtemp(path.join(tmpdir(), "tutu-history-"))
Object.assign(process.env, { DATABASE_URL: "", KV_BACKEND: "file", TEAM_STORE: "file", WORKSPACE_STORE: "file",
  LOCAL_KV_FILE: path.join(dir,"kv.json"), TEAM_FILE: path.join(dir,"team.json"), WORKSPACE_FILE: path.join(dir,"workspace.json"),
  ARTICLE_BATCH_STORE: "kv", TASK_CENTER_STORE: "kv", SYSTEM_OUTPUT_STORE: "file", SYSTEM_OUTPUT_FILE: path.join(dir, "outputs.json"),
  PENETRATION_HISTORY_STORE: "file", PENETRATION_HISTORY_FILE: path.join(dir,"history.json"), GEO_WORKFLOW_STORE: "file", GEO_WORKFLOW_FILE: path.join(dir,"geo.json") })
try {
  const { createWorkspaceClient } = await import("../src/lib/workspace-store")
  const { conversationId, emptyConversation, loadConversation, saveConversation } = await import("../src/lib/workspace-assistant/store")
  const { createStoredWorkflow } = await import("../src/lib/geo-workflow/store")
  const { readGeoHistory } = await import("../src/lib/workspace-assistant/geo-history")
  const { readAssistantHistory, calendarWeek } = await import("../src/lib/workspace-assistant/history")
  const { buildPenetrationHistoryRecord, savePenetrationHistoryRecord } = await import("../src/lib/penetration/history-store")
  const { saveClientFeedbackReport } = await import("../src/lib/client-feedback/store")
  const { aggregatePenetration } = await import("../src/lib/score-utils")
  const scope = { userId: "owner", ownerId: "owner", billingUserId: "owner", clientId: "device" }
  await createWorkspaceClient("owner", { id: "device", name: "设备甲" })
  const state = emptyConversation(scope)
  function createRun(id: string, clientId: string, at: string, question: string, actor = "owner", teamId?: string) {
    return createStoredWorkflow({ id, clientId, teamId, requestId: id, actorUserId: actor, ownerUserId: "owner", createdAt: at,
      stage: "完成", progressPercent: 100, input: { publishMode: "drafts" },
      steps: [{ id: "questions", label: "问题", data: { questions: [question] } }], outputRefs: [] } as unknown as GeoWorkflowRun)
  }
  const idA = "gw_" + "a".repeat(32), idB = "gw_" + "b".repeat(32), stranger = "gw_" + "e".repeat(32)
  await createRun(idA, "device", "2026-11-06T00:00:00Z", "A轮交期？")
  await createRun(idB, "device", "2026-11-18T00:00:00Z", "B轮效率？")
  await createRun("gw_" + "d".repeat(32), "device", "2026-11-10T00:00:00Z", "其他成员保密问题", "another")
  await createRun(stranger, "other-client", "2026-11-17T00:00:00Z", "其他客户保密问题")
  state.geo = { runId: idB, focus: true }
  assert.match((await readGeoHistory(state, "上一轮运营用了哪些检测问题", true))!.text, /A轮交期/u)
  assert.match((await readGeoHistory(state, "上一轮运营用了哪些检测问题", false))!.text, /A轮交期/u)
  assert.match((await readGeoHistory(state, "本轮用了哪些检测问题", true))!.text, /B轮效率/u)
  assert.match((await readGeoHistory(state, idA+"运营用了哪些检测问题", false))!.text, /A轮交期/u)
  assert.doesNotMatch((await readGeoHistory(state, stranger+"运营用了哪些检测问题", false))!.text, /其他客户保密问题/u)
  state.geo.runId = idA
  assert.match((await readGeoHistory(state, "上一轮运营用了哪些检测问题", true))!.text, /没有找到/u)
  const { createTeam, saveTeamMember, saveTeamClientShare } = await import("../src/lib/team-store")
  const team = await createTeam({ ownerUserId: "owner", name: "设备团队" })
  await saveTeamMember({ teamId: team.id, userId: "reader", role: "member", permissionKeys: ["client.view", "penetration.view"], operatorUserId: "owner" })
  await saveTeamClientShare({ teamId: team.id, clientOwnerUserId: "owner", clientId: "device", clientName: "设备甲", scope:"all", operatorUserId:"owner" })
  const teamId = "gw_" + "f".repeat(32), wrongTeam = "gw_" + "c".repeat(32)
  await createRun(teamId, "device", "2026-11-13T00:00:00Z", "团队协作者的问题", "teammate", team.id)
  await createRun(wrongTeam, "device", "2026-11-14T00:00:00Z", "别的组的资料", "owner", "other-team")
  const teamState = emptyConversation({ ...scope, userId: "reader", teamId: team.id })
  assert.match((await readGeoHistory(teamState, "本轮运营用了哪些检测问题", true))!.text, /团队协作者的问题/u)
  assert.doesNotMatch((await readGeoHistory(teamState, idA+"运营用了哪些检测问题", false))!.text, /A轮交期/u)
  assert.doesNotMatch((await readGeoHistory(teamState, wrongTeam+"运营用了哪些检测问题", false))!.text, /别的组的资料/u)
  assert.doesNotMatch((await readGeoHistory(state, teamId+"运营用了哪些检测问题", false))!.text, /团队协作者的问题/u)
  await assert.rejects(readGeoHistory(teamState, "本轮运营选了哪些关键词", true), /权限/u)
  const now = new Date("2026-11-22T14:00:00Z")
  assert.deepEqual(calendarWeek(0, new Date("2026-11-22T16:00:00Z")), { start: "2026-11-23", end: "2026-11-29" })
  const weak = "大型设备该怎么采购？", strong = "设备如何安装？"
  async function saveDetection(id: string, date: string, questions: string[], hits: boolean[], clientId = "device", model: ModelKey = "doubao") {
    const request: PenetrationHistoryRequestSnapshot = { clientId, clientName: "客户", operation: "replace", ourBrand: "设备甲", brandAliases: [],
      industry: "设备", website: "", competitors: [], questions, activeModels: [model], models: [model], skippedModels: [] }
    const byModel = { [model]: questions.map((question,i) => ({ question, answer: hits[i] ? "设备甲" : "其他产品", hitOur: hits[i],
      mentionedBrands: hits[i] ? ["设备甲"] : [], topRecommended: null })) }
    await savePenetrationHistoryRecord("owner", buildPenetrationHistoryRecord({ id, request, status: "succeeded", source: "job",
      completedSlots: hits.length, totalSlots: hits.length, createdAt: date, completedAt: date,
      result: { byModel, aggregated: aggregatePenetration(byModel,"设备甲"), generatedAt: date } }))
  }
  const prompt = "看看我们上周在豆包的提及情况，跟前一周比一下"
  assert.equal(await readAssistantHistory(scope, "请给我生成周报", now), null)
  assert.equal(await readAssistantHistory(scope, "单独测一下我们在豆包的品牌提及率", now), null)
  await saveDetection("b","2026-11-14T01:00:00Z",[weak,strong],[false,true])
  let reply = await readAssistantHistory(scope, prompt, now)
  assert.match(reply!.text, /缺少其中一期/u)
  assert.equal(reply!.weakQuestion, undefined)
  await saveDetection("other","2026-11-05T01:00:00Z",[weak,strong],[true,true],"other-client")
  await saveDetection("other-model","2026-11-06T01:00:00Z",[weak,strong],[true,true],"device","kimi")
  await saveDetection("different","2026-11-07T05:00:00Z",["不同问题？",strong],[true,true])
  reply = await readAssistantHistory(scope, prompt, now)
  assert.match(reply!.text, /口径不一致/u)
  assert.equal(reply!.weakQuestion, undefined)
  await saveDetection("a","2026-11-05T01:00:00Z",[weak,strong],[true,true])
  reply = await readAssistantHistory(scope, prompt, now)
  assert.match(reply!.text, /豆包[\s\S]*1\/2[\s\S]*2\/2[\s\S]*下降 50 个百分点/u)
  assert.equal(reply!.weakQuestion, weak)
  assert.deepEqual(reply!.links?.map(link => link.href), ["/workspace/results/penetration/b","/workspace/results/penetration/a"])
  const sharedDetection = await readAssistantHistory(teamState.scope, prompt, now)
  assert.equal(sharedDetection?.weakQuestion, weak)
  await assert.rejects(readAssistantHistory({ ...teamState.scope, teamId:"other-team" }, prompt, now), /共享|权限/u)
  const recent = await readAssistantHistory(scope, "列出最近两次豆包检测记录", now)
  assert.deepEqual(recent?.links?.map(link => link.href), ["/workspace/results/penetration/b","/workspace/results/penetration/different"])
  await saveClientFeedbackReport({ id:"r", clientId:"device", ownerUserId:"owner", type:"weekly", status:"draft",
    periodStart:"2026-11-09", periodEnd:"2026-11-15", version:2, createdAt:"2026-11-15", snapshot:{reportTitle:"设备周报",executiveSummary:["完成首次检测。"]} } as ClientFeedbackReport)
  assert.match((await readAssistantHistory(scope, "查上周的周报", now))!.text, /设备周报[\s\S]*第 2 版[\s\S]*完成首次检测/u)
  console.log("PASS Tutu historical GEO round, enterprise boundaries, Shanghai weeks, comparable samples, weak topic and saved reports")

  const { createUser } = await import("../src/lib/auth")
  const { createStoredArticleBatchInput, saveStoredArticleBatch } = await import("../src/lib/article-batches/store")
  const { batchArticleRef, readSource } = await import("../src/lib/workspace-assistant/article-source")
  const { sendAssistantMessage } = await import("../src/lib/workspace-assistant/service")
  const { requireOperationAccess } = await import("../src/lib/team-access")
  const user = await createUser({ email: "two-rounds@example.test", password: "Test-Two-Rounds-97" })
  const clientId = "two-rounds"
  const userScope = { userId: user.id, ownerId: user.id, billingUserId: user.id, clientId }
  const { client } = await createWorkspaceClient(user.id, { id: clientId, name: "两轮选稿测试" })
  const access = await requireOperationAccess({ userId: user.id, clientId, module: "article", action: "execute" })
  async function roundWithArticles(id: string, label: string, date: string, status: "running" | "succeeded" = "succeeded") {
    const batch = createStoredArticleBatchInput({
      id: "ab_" + label, ownerUserId: user.id, clientId, requestId: "batch_" + label,
      promptKey: "thirdPartyObservation", promptTitle: "观察", modelProvider: "article", model: "test",
      topicMode: "auto", similarityRetry: false, basePayload: {
        promptKey: "thirdPartyObservation", modelProvider: "article", model: "test", clientName: "设备", brandName: "设备", subjectType: "brand",
        subjectContext: "", industry: "设备", website: "", coreQuestion: "", keywords: "", region: "", business: "", advantages: "", audience: "", extraRequirements: "",
      },
      items: [1, 2].map(position => {
        const title = label + "第" + position + "篇设备选型"
        return { id: "item_" + position, requestId: label + "_" + position, position, title, topic: title, brief: "",
          status: "succeeded", stage: "已完成", progressPercent: 100, attempt: 1, updatedAt: date,
          markdown: "# " + title + "\n\n仅在" + label + "第" + position + "篇出现的原文。" }
      }),
    })
    batch.status = "succeeded"
    batch.completedCount = batch.items.length
    await saveStoredArticleBatch(batch)
    await createStoredWorkflow({ id, requestId: id, inputHash: id, actorUserId: user.id, ownerUserId: user.id, billingUserId: user.id,
      clientId, clientName: client.name, clientSnapshot: client, estimatedCredits: 0, admittedCredits: 0, maxCredits: 100, newsPublishes: 0,
      createdAt: date, updatedAt: date, stage: status === "running" ? "复测中" : "完成", progressPercent: status === "running" ? 80 : 100, status,
      input: { clientId, publishMode: "drafts", maxCredits: 100 },
      steps: [{ id: "questions", label: "检测问题", status: "succeeded", requestId: id, estimatedCredits: 0, admittedCredits: 0,
        data: { questions: [label + "采购交期？"] }, outputRefs: [], children: [] },
        { id: "content", label: "运营稿件", status: "succeeded", requestId: id, estimatedCredits: 0, admittedCredits: 0,
        data: {}, outputRefs: [], children: [{ kind: "articleBatch", id: batch.id, requestId: batch.requestId }] }], outputRefs: [],
    })
    return batch
  }
  const oldRun = "gw_" + "1".repeat(32), currentRun = "gw_" + "2".repeat(32)
  const previousBatch = await roundWithArticles(oldRun, "前轮", "2026-11-02T00:00:00Z")
  const chatId = conversationId(userScope)
  const send = async (text: string) => (await sendAssistantMessage(userScope, text, randomUUID())).messages.at(-1)!.text
  assert.match(await send("上次运营用了哪些检测问题"), /前轮采购交期/u)
  const currentBatch = await roundWithArticles(currentRun, "本轮", "2026-11-09T00:00:00Z", "running")
  assert.equal((await loadConversation(chatId))?.geo?.runId, undefined)
  assert.match(await send("上一轮运营用了哪些检测问题"), /前轮采购交期/u)
  assert.ok((await send("查看本轮第二篇运营稿件")).includes(currentBatch.items[1].markdown!))
  const chat = emptyConversation(userScope)
  chat.latestArticles = ["ordinary-1", "ordinary-2"]
  chat.outputs = chat.latestArticles.map((id, i) => ({ id, title: "普通旧稿" + (i + 1), kind: "article", version: 1, markdown: "普通稿件" }))
  chat.geo = { runId: currentRun, focus: true }
  await saveConversation(chatId, chat)
  await send("把第二篇改短")
  for (const [selector, batch, action, kind] of [
    ["查看上一轮运营第二篇稿件", previousBatch, "把第二篇改短", "shorten"],
    ["查看本轮运营第二篇稿件", currentBatch, "把这篇做成图文", "imageText"],
  ] as const) {
    const item = batch.items[1]
    const sourceId = batchArticleRef(batch.id, item.id, item.markdown!)
    assert.ok((await send(selector)).includes(item.markdown!), selector)
    const preview = await send(action)
    assert.ok(preview.includes("《" + item.title + "》"), preview)
    assert.doesNotMatch(preview, /普通旧稿/u)
    const saved = (await loadConversation(chatId))!
    assert.deepEqual(saved.work?.steps.map(step => [step.kind, step.ordinal]), [[kind, 2]])
    assert.equal(saved.work?.articleIds[1], sourceId)
    assert.deepEqual(await readSource(access, sourceId), { title: item.title, markdown: item.markdown })
  }
  const firstId = batchArticleRef(currentBatch.id, currentBatch.items[0].id, currentBatch.items[0].markdown!)
  // Viewing one article keeps its siblings as IDs until a follow-up actually selects them.
  assert.equal((await loadConversation(chatId))?.outputs.some(o => o.id === firstId), false)
  assert.ok((await send("另一篇也改短")).includes("《" + currentBatch.items[0].title + "》"))
  const added = (await loadConversation(chatId))!
  assert.deepEqual(added.work?.steps.map(step => [step.kind, step.ordinal]), [["imageText", 2], ["shorten", 1]])
  assert.equal(added.outputs.find(o => o.id === firstId)?.markdown, currentBatch.items[0].markdown)
  assert.ok(added.messages.at(-1)!.text.includes("《" + currentBatch.items[1].title + "》"))
  await send("查看上一轮运营第二篇稿件")
  const sibling = previousBatch.items[0]
  const siblingId = batchArticleRef(previousBatch.id, sibling.id, sibling.markdown!)
  assert.equal((await loadConversation(chatId))?.outputs.some(o => o.id === siblingId), false)
  assert.ok((await send("另一篇改成口语")).includes("《" + sibling.title + "》"))
  const rewritten = (await loadConversation(chatId))!
  assert.equal(rewritten.native?.pending?.plan.sourceJob, siblingId)
  assert.equal(rewritten.outputs.find(o => o.id === siblingId)?.markdown, sibling.markdown)
  const item = currentBatch.items[1]
  const selected = batchArticleRef(currentBatch.id, item.id, item.markdown!)
  for (const foreign of [{ clientId: "other-client" }, { actorUserId: "another" }, { dataOwnerUserId: "another" }, { teamId: "another" }]) {
    await assert.rejects(readSource({ ...access, ...foreign }, selected), /不在当前账号/u)
  }
  item.markdown += "\n正文已更新。"
  await saveStoredArticleBatch(currentBatch)
  await assert.rejects(readSource(access, selected), /原稿已更新/u)
  // An article already cached in chat must be checked again when a new plan uses its pinned version.
  assert.match(await send("把《" + item.title + "》改短"), /原稿已更新/u)
  console.log("PASS Tutu selects the viewed GEO article across two rounds and older ordinary work, and rejects stale or out-of-scope sources")
} finally { await rm(dir, { recursive:true, force:true }) }
