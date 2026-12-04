import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { NextRequest } from "next/server"
import type { Client, PenetrationResult } from "../src/types"

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "geo-publication-access-"))
process.env.KV_BACKEND = "file"
process.env.LOCAL_KV_FILE = path.join(directory, "kv.json")
for (const store of ["WORKSPACE", "TEAM", "PENETRATION_HISTORY", "SYSTEM_OUTPUT"]) {
  process.env[`${store}_STORE`] = "file"
  process.env[`${store}_FILE`] = path.join(directory, `${store.toLowerCase()}.json`)
}
process.env.AUTH_SECRET = "publication-access-test-secret-with-thirty-two-characters"
process.env.ADMIN_EMAILS = "publication-owner@example.com"
delete process.env.DATABASE_URL

const { createUser } = await import("../src/lib/auth")
const { runWithAgentActor } = await import("../src/lib/agent/actor-context")
const { saveClientAccountLink, setClientAccountPermissions } = await import("../src/lib/client-accounts")
const { createWorkspaceClient } = await import("../src/lib/workspace-store")
const { buildPenetrationBatchResult } = await import("../src/lib/penetration/result-merge")
const { buildPenetrationHistoryRecord, savePenetrationHistoryRecord } = await import("../src/lib/penetration/history-store")
const { getPenetrationHistoryViewerPolicy, requirePenetrationHistoryAccess } = await import("../src/lib/penetration/history-access")
const { createTeam, saveTeamMember, saveTeamClientShare } = await import("../src/lib/team-store")
const { penetrationHistoryActionId } = await import("../src/lib/client-feedback/publication")
const workspaceList = await import("../src/app/api/workspace/clients/route")
const workspaceClient = await import("../src/app/api/workspace/clients/[clientId]/route")
const calendar = await import("../src/app/api/client-feedback/[clientId]/route")
const publication = await import("../src/app/api/client-feedback/[clientId]/actions/publication/route")
const historyRoute = await import("../src/app/api/penetration/history/[historyId]/route")
const shares = await import("../src/app/api/penetration/shares/route")

function asUser<T>(userId: string, operation: () => T): T {
  return runWithAgentActor({ userId, tokenId: "publication-test", traceId: "publication-test" }, operation)
}

function request(url: string, method = "GET", body?: unknown): NextRequest {
  return new NextRequest(`http://localhost${url}`, {
    method,
    ...(body === undefined ? {} : {
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  })
}

async function json(response: Response, status = 200) {
  const body = await response.json()
  assert.equal(response.status, status, JSON.stringify(body))
  return body
}

const originalFetch = globalThis.fetch
globalThis.fetch = async () => { throw new Error("Unexpected network request in isolated publication test") }

try {
  const owner = await createUser({ email: "publication-owner@example.com", password: "PublicationTest123" })
  const customer = await createUser({ email: "publication-customer@example.com", password: "PublicationTest123" })
  const member = await createUser({ email: "publication-member@example.com", password: "PublicationTest123" })
  const generatedAt = "2026-11-01T00:00:00.000Z"
  const penetration = buildPenetrationBatchResult({
    operation: "replace",
    incomingByModel: { qwen: [{
      question: "企业服务怎么选？",
      answer: "PRIVATE_SAVED_ANSWER 推荐测试品牌。",
      mentionedBrands: ["测试品牌"],
      topRecommended: "测试品牌",
      hitOur: true,
      extraction: { status: "succeeded", attempts: 1, version: 2 },
    }] },
    ourBrand: "测试品牌",
    brandAliases: [],
    competitors: [],
    subjectType: "brand",
    generatedAt,
  })
  const client: Client = {
    id: "publication-client",
    name: "报告可见范围测试",
    subjectType: "brand",
    ourBrand: "测试品牌",
    brandAliases: [],
    industry: "企业服务",
    website: "https://example.com",
    questions: ["企业服务怎么选？"],
    competitors: [],
    selectedModels: ["qwen"],
    createdAt: generatedAt,
    updatedAt: generatedAt,
    penetration,
  }
  await createWorkspaceClient(owner.id, client)
  const customerLink = await saveClientAccountLink({
    userId: customer.id,
    ownerUserId: owner.id,
    clientId: client.id,
    clientName: client.name,
    operatorUserId: owner.id,
  })
  const team = await createTeam({ ownerUserId: owner.id, name: "内部交付团队" })
  await saveTeamMember({
    teamId: team.id,
    userId: member.id,
    role: "member",
    permissionKeys: ["client.view", "penetration.view", "penetration.execute", "penetration.edit", "feedback.view", "feedback.manage"],
    operatorUserId: owner.id,
  })
  await saveTeamClientShare({
    teamId: team.id,
    clientOwnerUserId: owner.id,
    clientId: client.id,
    clientName: client.name,
    operatorUserId: owner.id,
  })
  const record = buildPenetrationHistoryRecord({
    id: "history-publication-test",
    actorUserId: customer.id,
    request: {
      clientId: client.id,
      clientName: client.name,
      subjectType: "brand",
      ourBrand: client.ourBrand,
      brandAliases: [],
      industry: client.industry,
      website: client.website,
      questions: client.questions,
      competitors: [],
      models: ["qwen"],
      activeModels: ["qwen"],
      skippedModels: [],
      operation: "replace",
    },
    status: "succeeded",
    result: penetration,
    completedSlots: 1,
    totalSlots: 1,
    createdAt: generatedAt,
    completedAt: generatedAt,
  })
  await savePenetrationHistoryRecord(owner.id, record)
  const clientContext = { params: Promise.resolve({ clientId: client.id }) }
  const historyContext = { params: Promise.resolve({ historyId: record.id }) }
  const workspacePath = `/api/workspace/clients/${client.id}`
  const calendarPath = `/api/client-feedback/${client.id}`
  const actionId = penetrationHistoryActionId(record.id)
  const savedAnswer = penetration.byModel.qwen![0]!.answer

  const listResult = async (userId: string, query = "") => (
    await json(await asUser(userId, () => workspaceList.GET(request(`/api/workspace/clients${query}`))))
  ).clients[0]?.client.penetration as PenetrationResult | undefined
  const sectionResult = async (userId: string, query = "") => (
    await json(await asUser(userId, () => workspaceClient.GET(request(`${workspacePath}?sections=penetration${query}`), clientContext)))
  ).snapshot.sections.penetration?.penetration as PenetrationResult | undefined
  const readCalendar = async (userId: string, query = "") => json(await asUser(userId, () => calendar.GET(request(`${calendarPath}${query}`), clientContext)))
  const readHistory = (userId: string, view = "full") => asUser(userId, () => historyRoute.GET(
    request(`/api/penetration/history/${record.id}?view=${view}&model=qwen`), historyContext,
  ))
  const publish = (userId: string, value: string, defaults = false) => asUser(userId, () => publication.PATCH(
    request(`${calendarPath}/actions/publication`, "PATCH", {
      ...(defaults ? { action: "set-default" } : { actionIds: [actionId] }),
      publication: value,
      ...(userId === member.id ? { teamId: team.id } : {}),
    }), clientContext,
  ))
  const patchResult = (userId: string, result: PenetrationResult) => asUser(userId, () => workspaceClient.PATCH(
    request(workspacePath, "PATCH", { patch: { penetration: result }, force: true }), clientContext,
  ))
  const conflict = () => asUser(customer.id, () => workspaceClient.PATCH(
    request(workspacePath, "PATCH", { patch: { questions: ["冲突中的不同问题"] }, expectedVersions: {} }), clientContext,
  ))
  const viewerPolicy = async (userId: string) => {
    const access = await requirePenetrationHistoryAccess({ historyId: record.id, userId, action: "view" })
    assert.ok(access)
    return getPenetrationHistoryViewerPolicy({ userId, access: access.access, record })
  }

  assert.equal(await listResult(customer.id), undefined, "workspace list must hide unpublished results")
  assert.equal(await sectionResult(customer.id), undefined)
  assert.equal(await sectionResult(customer.id, `&teamId=${team.id}`), undefined, "teamId must not bypass client visibility")
  assert.equal(await listResult(customer.id, `?teamId=${team.id}`), undefined)
  assert.deepEqual((await readCalendar(customer.id)).actions, [], "a client's own detection stays internal")
  for (const view of ["full", "overview", "answers"]) await json(await readHistory(customer.id, view), 403)
  assert.deepEqual(await viewerPolicy(customer.id), { visible: false, canViewRawAnswers: false }, "SSR uses the same publication boundary")

  for (const actor of [owner, member]) {
    const query = actor.id === member.id ? `?teamId=${team.id}` : ""
    const internalCalendar = await readCalendar(actor.id, query)
    assert.equal(internalCalendar.canManageVisibility, true)
    assert.equal(internalCalendar.actions[0]?.publication, "internal")
    assert.equal((await json(await readHistory(actor.id))).result.byModel.qwen[0].answer, savedAnswer)
    assert.equal((await sectionResult(actor.id, query.replace("?", "&")))?.byModel.qwen?.[0]?.answer, savedAnswer)
  }
  await json(await publish(customer.id, "full"), 403)
  await json(await publish(customer.id, "full", true), 403)

  const privateLive = {
    ...penetration,
    byModel: { qwen: [{ ...penetration.byModel.qwen![0]!, answer: "PRIVATE_LIVE_ANSWER" }] },
  }
  assert.equal((await json(await patchResult(customer.id, privateLive))).snapshot.sections.penetration.penetration, undefined)
  assert.equal((await json(await conflict(), 409)).current.client.penetration, undefined, "conflict payload must also hide private results")

  await json(await publish(member.id, "summary", true))
  await json(await publish(member.id, "summary"))
  assert.equal((await readCalendar(customer.id)).actions[0]?.publication, "summary")
  await json(await readHistory(customer.id), 403)
  assert.equal((await viewerPolicy(customer.id)).visible, false)
  assert.equal(await sectionResult(customer.id), undefined)

  await json(await publish(owner.id, "full"))
  const fullCalendar = await readCalendar(customer.id)
  assert.equal(fullCalendar.actions[0]?.publication, "full")
  assert.equal(fullCalendar.actions[0]?.resultRef.resourceId, record.id)
  assert.equal((await json(await readHistory(customer.id))).result.byModel.qwen[0].answer, savedAnswer)
  assert.equal((await json(await readHistory(customer.id, "answers"))).items[0].answer, savedAnswer)
  assert.deepEqual(await viewerPolicy(customer.id), { visible: true, canViewRawAnswers: true })
  await json(await publish(member.id, "internal", true))
  assert.equal((await readCalendar(customer.id)).actions[0]?.publication, "full", "per-action approval survives a default change")
  assert.equal((await listResult(customer.id))?.byModel.qwen?.[0]?.answer, savedAnswer, "approved snapshots must not include newer live answers")
  assert.equal((await sectionResult(customer.id))?.byModel.qwen?.[0]?.answer, savedAnswer)
  const changedLive = { ...privateLive, byModel: { qwen: [{ ...privateLive.byModel.qwen[0]!, answer: "PRIVATE_LIVE_CHANGED" }] } }
  assert.equal((await json(await patchResult(customer.id, changedLive))).snapshot.sections.penetration.penetration.byModel.qwen[0].answer, savedAnswer)
  assert.equal((await json(await conflict(), 409)).current.client.penetration.byModel.qwen[0].answer, savedAnswer)

  await setClientAccountPermissions({ userId: customer.id, permissionKeys: customerLink.permissionKeys, penetrationResultDetail: "summary", operatorUserId: owner.id })
  assert.deepEqual((await listResult(customer.id))?.byModel, {})
  assert.deepEqual((await sectionResult(customer.id))?.byModel, {})
  await json(await readHistory(customer.id, "answers"), 403)
  const limited = (await json(await readHistory(customer.id))).result
  assert.deepEqual(limited.byModel, {})
  assert.equal(limited.aggregated.recommendation.hits, 1)
  assert.equal(limited.aggregated.recommendation.samples[0].top3[0].evidence, "")
  assert.doesNotMatch(JSON.stringify(await sectionResult(customer.id)), /PRIVATE_SAVED_ANSWER/)
  await setClientAccountPermissions({ userId: customer.id, permissionKeys: customerLink.permissionKeys, penetrationResultDetail: "full", operatorUserId: owner.id })

  await json(await publish(owner.id, "full", true))
  const unmatched = { ...changedLive, generatedAt: "2026-11-02T00:00:00.000Z" }
  assert.equal((await json(await patchResult(owner.id, unmatched))).snapshot.sections.penetration.penetration.generatedAt, unmatched.generatedAt)
  assert.equal(await listResult(customer.id), undefined, "default full does not approve unmatched live data")
  assert.equal(await sectionResult(customer.id), undefined)
  assert.equal((await json(await readHistory(customer.id))).result.byModel.qwen[0].answer, savedAnswer)

  await json(await publish(member.id, "internal"))
  await json(await publish(owner.id, "internal", true))
  assert.deepEqual((await readCalendar(customer.id)).actions, [])
  await json(await readHistory(customer.id), 403)
  await json(await readHistory(customer.id, "answers"), 403)
  assert.equal((await viewerPolicy(customer.id)).visible, false)
  assert.equal(await listResult(customer.id), undefined)
  assert.equal((await json(await conflict(), 409)).current.client.penetration, undefined)

  const share = (await json(await asUser(owner.id, () => shares.POST(request("/api/penetration/shares", "POST", { clientId: client.id }))), 201)).share
  const sharePath = `/api/penetration/shares?clientId=${client.id}&token=${share.token}`
  await json(await asUser(customer.id, () => shares.GET(request(sharePath))), 403)
  await json(await asUser(customer.id, () => shares.POST(request("/api/penetration/shares", "POST", { clientId: client.id }))), 403)
  await json(await asUser(customer.id, () => shares.DELETE(request(sharePath, "DELETE"))), 403)
  const internalShares = await json(await asUser(member.id, () => shares.GET(request(`${sharePath}&teamId=${team.id}`))))
  assert.equal(internalShares.shares[0]?.token, share.token)
  await json(await asUser(member.id, () => shares.DELETE(request(`${sharePath}&teamId=${team.id}`, "DELETE"))))

  console.log("Penetration publication access contract passed")
} finally {
  globalThis.fetch = originalFetch
  await fs.rm(directory, { recursive: true, force: true })
}
