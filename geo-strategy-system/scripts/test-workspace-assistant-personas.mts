import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type { AssistantPersonaCandidate } from "../src/lib/workspace-assistant/personas"

const directory = await mkdtemp(path.join(tmpdir(), "assistant-personas-"))
Object.assign(process.env, { DATABASE_URL: "", KV_BACKEND: "file", TEAM_STORE: "file", WORKSPACE_STORE: "file",
  LOCAL_KV_FILE: path.join(directory, "kv.json"), WORKSPACE_FILE: path.join(directory, "workspace.json"),
  TEAM_FILE: path.join(directory, "teams.json"), KNOWLEDGE_IMPORT_STORE: "kv", KNOWLEDGE_IMPORT_FILES_DIR: path.join(directory, "imports") })
try {
  const { normalizeClientKnowledgeBase } = await import("../src/lib/client-knowledge-base")
  const { createWorkspaceClient, getWorkspaceClientSections, mutateWorkspaceClientLatest } = await import("../src/lib/workspace-store")
  const { parsePersonaTurn, resolvePersonaSelection } = await import("../src/lib/workspace-assistant/persona-language")
  const { parseAssistantMessage, resolveAssistantPersona } = await import("../src/lib/workspace-assistant/language")
  const { loadAssistantPersonaCandidates, saveAssistantPersonaSelection, buildAssistantPersonaCandidates } = await import("../src/lib/workspace-assistant/personas")

  const scope = { userId: "owner", ownerId: "owner", billingUserId: "owner", clientId: "fixture-personas" }
  const subject = { subjectType: "brand", subjectName: "夹具企业" } as const
  const source = { kind: "other", title: "用户画像", status: "reviewed", sourceFileName: "设备访谈.docx", sourceLocator: "第2页",
    subjectName: subject.subjectName, sourceUrls: [], evidenceLevel: "primary" }
  const kb = normalizeClientKnowledgeBase({ ...subject, assets: [
    { ...source, id: "batch", content: "采购负责人看重交期，企业主关注总成本。技术工程师关心维护" },
    { ...source, id: "other", content: "门店店长关注补货" },
    { ...source, id: "unreviewed", content: "律师", status: "pendingReview" },
    { ...source, id: "foreign", content: "游客", subjectName: "另一个品牌" },
  ], audiencePersonas: [{ id: "manual", name: "手工画像", needs: "已人工补充", status: "draft" }] }, subject)
  const scoped = buildAssistantPersonaCandidates(kb, [kb.assets[0]])
  assert.deepEqual(scoped.map(card => [card.name, card.needs, card.avatar]), [
    ["采购负责人", "交期", "procurement"], ["企业主", "总成本", "executive"], ["技术工程师", "维护", "engineer"],
  ])
  assert.ok(scoped.every(card => card.source.includes("设备访谈.docx · 第2页")))
  const [buyer, boss, engineer] = scoped

  const match = (message: string, reviewing: boolean, cards = scoped) => {
    const turn = parsePersonaTurn(message, reviewing)
    assert.ok(turn && turn.kind !== "help" && turn.selection, message)
    return { turn, result: resolvePersonaSelection(turn.selection, cards) }
  }
  const compound = match("从这份资料整理客群，保留采购和老板两类，再给采购写一篇", false)
  assert.deepEqual(match("从这份资料整理客群，保留采购和老板两类再给采购写一篇", false), compound)
  assert.equal(compound.turn.kind, "organize")
  assert.deepEqual(compound.result, { ok: true, ids: [buyer.id, boss.id] })
  assert.equal(compound.turn.writing, "给采购写一篇")
  const writing = await parseAssistantMessage(compound.turn.writing!, { articleCount: 0 })
  assert.ok(writing.kind === "plan" && writing.plan.articleCount === 1 && writing.plan.audience === "采购")
  assert.deepEqual(match("保留第1个和第3个，再给采购写一篇", true).result, { ok: true, ids: [buyer.id, engineer.id] })
  assert.equal(parsePersonaTurn("帮我看看资料里有哪些客户群体", false)?.kind, "organize")
  assert.deepEqual(match("我要前两类", true).result, { ok: true, ids: [buyer.id, boss.id] })
  const colloquial = match("把采购这张留下，接着写篇给采购看的文章", true)
  assert.deepEqual(colloquial.result, { ok: true, ids: [buyer.id] })
  assert.equal(colloquial.turn.writing, "给采购写一篇文章")
  assert.deepEqual(match("确认画像", true).result, { ok: true, ids: scoped.map(item => item.id) })
  assert.deepEqual(match("确认第一和第三张", true).result, { ok: true, ids: [buyer.id, engineer.id] })
  assert.equal(match("第2张存草稿", true).turn.selection?.status, "draft")
  assert.equal(match("丢弃第2个", true).turn.kind, "discard")
  assert.equal(match("只保留采购，其他都不要", true).turn.selection?.only, true)
  for (const m of ["取消", "不保存", "不要确认", "确认除采购外的画像", "别丢弃采购", "怎么确认画像", "写一篇文章"]) {
    const parsed = parsePersonaTurn(m, true)
    assert.ok(!parsed || parsed.kind === "help", m)
  }
  assert.equal(match("保留采购、旅行者", true).result.ok, false)
  assert.equal(match("保留第二十一张", true).result.ok, false)
  assert.equal(match("保留采购", true, [buyer, { ...buyer, id: "another", name: "原料采购主管" }]).result.ok, false)

  await createWorkspaceClient(scope.ownerId, { id: scope.clientId, name: subject.subjectName, knowledgeBase: kb })
  const { createKnowledgeImportRecord, patchKnowledgeImportRecord } = await import("../src/lib/knowledge-import/store")
  const record = await createKnowledgeImportRecord({ ownerUserId: scope.userId, workspaceOwnerUserId: scope.ownerId, clientId: scope.clientId, requestId: "duplicate-review-fixture", files: [] })
  await patchKnowledgeImportRecord(record.id, current => {
    current.status = "review"
    current.candidates = [kb.assets[0], kb.assets[1]].map((asset, index) => ({
      id: "candidate-" + index, kind: asset.kind, title: asset.title, content: index ? "已改变的内容" : asset.content,
      evidenceLevel: asset.evidenceLevel, status: "pendingReview", sourceUrls: [], tags: [], duplicateOf: asset.id, selected: false,
    }))
  })
  const duplicateCards = await loadAssistantPersonaCandidates(scope, record.id)
  assert.deepEqual(duplicateCards.map(card => card.id), scoped.map(card => card.id))
  const cards = await loadAssistantPersonaCandidates(scope)
  assert.deepEqual(cards.map(card => card.name), ["采购负责人", "企业主", "技术工程师", "门店店长", "手工画像"])
  assert.deepEqual(match("确认已存草稿", false, cards).result, { ok: true, ids: ["manual"] })
  await assert.rejects(saveAssistantPersonaSelection(scope, scoped, [buyer.id, "foreign"], "confirmed"), /不在本轮/)
  const [a, b] = await Promise.all([
    saveAssistantPersonaSelection(scope, cards, [buyer.id], "confirmed"), saveAssistantPersonaSelection(scope, cards, [boss.id], "draft"),
  ])
  assert.deepEqual(a.map(card => [card.name, card.status]), [["采购负责人", "confirmed"]])
  assert.equal(b[0].status, "draft")
  assert.equal(resolveAssistantPersona("采购", a).kind, "resolved")
  const confirmed = await saveAssistantPersonaSelection(scope, cards, [boss.id], "confirmed")
  assert.equal(resolveAssistantPersona("老板", confirmed).kind, "resolved")
  const version = async () => (await getWorkspaceClientSections(scope.ownerId, scope.clientId, ["knowledgeBase"]))!.versions.knowledgeBase
  const revision = await version()
  assert.deepEqual(await saveAssistantPersonaSelection(scope, cards, [buyer.id], "draft"), a)
  assert.equal(await version(), revision)
  await assert.rejects(saveAssistantPersonaSelection({ ...scope, ownerId: "other" }, cards, [buyer.id], "confirmed"), /权限/)
  const latest = await loadAssistantPersonaCandidates(scope)
  const manual = latest.find(card => card.id === "manual") as AssistantPersonaCandidate
  assert.equal(manual.existing, true)
  await mutateWorkspaceClientLatest({ userId: scope.ownerId, clientId: scope.clientId, mutate: client => ({
    patch: { knowledgeBase: { ...client.knowledgeBase!, audiencePersonas: client.knowledgeBase!.audiencePersonas!
      .map(card => card.id === "manual" ? { ...card, needs: "其他编辑已更新" } : card) } },
  }) })
  await assert.rejects(saveAssistantPersonaSelection(scope, [engineer, manual], [engineer.id, manual.id], "confirmed"), /已被编辑/)
  const after = (await loadAssistantPersonaCandidates(scope)).filter(card => card.existing)
  assert.ok(!after.some(card => card.id === engineer.id))
  assert.equal(after.find(card => card.id === "manual")?.needs, "其他编辑已更新")
  console.log("PASS workspace assistant personas: scoped evidence, role/ordinal selections, atomic saves, concurrent editing, replay and creation handoff")
} finally { await rm(directory, { recursive: true, force: true }) }
