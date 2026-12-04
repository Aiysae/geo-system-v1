import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { readFile, writeFile, unlink } from "node:fs/promises"
import { startFixture, save } from "./harness.mjs"
import type { AssistantConversation } from "../../src/lib/workspace-assistant/types"

const f = await startFixture()
const session = "business-browser-session.json"
try {
  const { calendarWeek } = await import("../../src/lib/workspace-assistant/history")
  const { buildPenetrationHistoryRecord, savePenetrationHistoryRecord } = await import("../../src/lib/penetration/history-store")
  const { aggregatePenetration } = await import("../../src/lib/score-utils")
  const { clientId } = f.ordinaryScope
  const cookie = f.ordinaryCookie
  const brand = "隔离探针"
  const weak = "采购仪器如何验收校准码？"
  const questions = [weak, "探针仪器怎样安装？"]
  const subject = { subjectType: "brand", subjectName: brand }
  const fact = "探针独有已核实的校准码 FIXTURE-SIGNED-4731。"
  await f.adjustCreditsByAdmin({ userId: f.ordinary.id, operatorUserId: f.admin.id, operationId: randomUUID(), delta: 200 })
  await f.api("/api/workspace/clients/" + clientId, { cookie, method: "PATCH", body: { force: true, patch: {
    ourBrand: brand, knowledgeBase: { schemaVersion: 2, ...subject, products: ["仪器探针"],
      assets: [{ id: "fact", ...subject, kind: "product", title: "探针采购验收校准码", content: fact, status: "verified", evidenceLevel: "primary", tags: ["采购","验收","校准码"] },
        { id: "warranty", ...subject, kind: "service", title: "保修政策", content: "该仪器整机保修 24 个月。", status: "reviewed", evidenceLevel: "primary", sourceFileName: "产品手册.pdf", sourceLocator: "第 7 页" }],
      audiencePersonas: [{ id: "buyer", name: "采购负责人", status: "confirmed", avatar: "procurement", needs: "了解采购验收依据" }] },
  } } })
  for (const offset of [1, 2]) {
    const date = calendarWeek(offset).start + "T04:00:00.000Z"
    const byModel = { doubao: questions.map((question, index) => {
      const hitOur = offset === 2 || index === 1
      return { question, answer: hitOur ? brand : "其他品牌", hitOur, mentionedBrands: hitOur ? [brand] : [], topRecommended: null }
    }) }
    await savePenetrationHistoryRecord(f.ordinary.id, buildPenetrationHistoryRecord({ id: randomUUID(), actorUserId: f.ordinary.id,
      request: { clientId, clientName: brand, operation: "replace", ourBrand: brand, brandAliases: [], industry: "仪器", website: "", competitors: [], questions, models: ["doubao"], activeModels: ["doubao"], skippedModels: [] },
      result: { byModel, aggregated: aggregatePenetration(byModel, brand), generatedAt: date }, status: "succeeded", source: "job",
      totalSlots: 2, completedSlots: 2, createdAt: date, completedAt: date }))
  }
  const before = await f.getCredits(f.ordinary.id)
  await writeFile(session, JSON.stringify({ origin: f.origin, clientId, cookie, weak }), { mode: 0o600 })
  f.startWorker()
  const child = spawn("python3", ["scripts/test-geo-workflow/assistant-business.py", session], { stdio: "inherit" })
  assert.equal((await once(child, "exit"))[0], 0)
  const chat: AssistantConversation = (await f.api("/api/workspace-assistant?clientId=" + clientId, { cookie })).data.conversation
  assert.equal(chat.status, "idle")
  const articles = chat.outputs.filter(i => i.kind === "article")
  const images = chat.outputs.filter(i => i.kind === "imageText")
  assert.equal(articles.length, 2)
  assert.equal(images.length, 1)
  assert.equal(images[0].sourceId, articles[0].id)
  assert.ok(articles.every(item => item.audiencePersonaId === "buyer" && item.version === 1))
  const providerLog = await readFile("billing-provider.jsonl", "utf8")
  assert.ok(providerLog.includes(weak))
  const quote = chat.messages.find(m => m.role === "assistant" && m.text.includes(weak) && m.text.includes("预计共用"))!
  const credits = Number(quote.text.match(/预计共用 (\d+) 积分/)![1])
  assert.equal(before - await f.getCredits(f.ordinary.id), credits)
  const { createTeam, saveTeamMember, saveTeamClientShare } = await import("../../src/lib/team-store")
  const team = await createTeam({ ownerUserId: f.admin.id, name: "途途只读验收组" })
  const member = { teamId: team.id, userId: f.member.id, role: "member" as const, operatorUserId: f.admin.id }
  await saveTeamMember({ ...member, permissionKeys: ["client.view", "penetration.view"] })
  await saveTeamClientShare({ teamId: team.id, clientId, clientOwnerUserId: f.ordinary.id, clientName: brand, operatorUserId: f.ordinary.id })
  const askAsMember = async (message: string): Promise<AssistantConversation> => (await f.api("/api/workspace-assistant", {
    cookie: f.memberCookie, body: { message, teamId: team.id, clientId, requestId: randomUUID() } })).data.conversation
  const reading = await askAsMember("查上周豆包的提及情况")
  assert.match(reading.messages.at(-1)!.text, /50%/u)
  const denied = await askAsMember("写一篇文章")
  assert.equal(denied.status, "idle")
  assert.match(denied.messages.at(-1)!.text, /权限|只读|只能查看/u)
  await saveTeamMember({ ...member, permissionKeys: ["client.view"] })
  const revoked = await askAsMember("查上周豆包的提及情况")
  assert.ok(revoked.messages.every(message => !message.text.includes("50%")))
  await save("assistant-business", { passed: true, drafts: articles.length, downloadableImages: images.length, credits,
    weekComparison: "100% → 50%", topic: weak, downloadVersion: images[0].version, teamReadOnly: true, externalProviders: "simulated" })
} catch (error) { console.error(error); process.exitCode = 1 } finally { await unlink(session).catch(() => {}); await f.cleanup() }
process.exit(process.exitCode || 0)
