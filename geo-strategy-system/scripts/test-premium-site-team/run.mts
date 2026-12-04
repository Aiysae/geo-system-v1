// Loaded by the existing isolated site-builder runner; never accepts a database URL itself.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { Pool } from "pg"
import type { TeamPermissionKey } from "../../src/lib/team-permissions"
import type { BuilderView } from "../../src/lib/premium-site/builder-types"
import type { SourceOption } from "../../src/lib/premium-public/types"

const { createUser, createSession } = await import("../../src/lib/auth")
const { adjustCreditsByAdmin, getCredits } = await import("../../src/lib/credits")
const { listCreditLedgerForUser } = await import("../../src/lib/credit-ledger")
const { kv } = await import("../../src/lib/kv")
const { activatePremiumSubscription, getPremiumSubscription } = await import("../../src/lib/premium/store")
const { createTeam, saveTeamMember, saveTeamClientShare, deleteTeamClientShare } = await import("../../src/lib/team-store")
const { createWorkspaceClient, listWorkspaceClients } = await import("../../src/lib/workspace-store")

type User = { id: string; email: string }
type Api = (route: string, body?: unknown, statuses?: number[], actor?: string, method?: string) => ReturnType<Response["json"]>
type ProviderCall = { stage: string; input?: unknown }
const brand = "site-team-api", uiBrand = "site-team-ui", unsharedBrand = "site-team-unshared"
const fact = "晴堤探针的团队验收型号为TEAM-" + randomUUID().slice(0, 8).toUpperCase() + "，提供工业探针和规格核对服务。"
const uiFact = "晴堤探针的团队浏览器型号为TEAMUI-" + randomUUID().slice(0, 8).toUpperCase() + "，外壳厚度七毫米。"
const fullPermissions: TeamPermissionKey[] = ["client.edit", "article.execute"]

export async function seedTeamSite(input: {
  operator: User; owner: User; foreign: User; password: string; cookies: Record<string, string>; secret: string
}) {
  assert.match(path.basename(process.cwd()), /^geo-premium-journey\./)
  const users: Record<string, User> = { owner: input.owner }
  for (const name of ["teamOwner", "teamMember", "teamViewer", "teamEditor", "teamExecutor"]) {
    users[name] = await createUser({ email: name.toLowerCase() + "@fixture.invalid", password: input.password })
    input.cookies[name] = "geo_session=" + (await createSession(users[name].id)).cookieValue
    const credits = await getCredits(users[name].id)
    if (credits) await adjustCreditsByAdmin({ userId: users[name].id, operatorUserId: input.operator.id,
      operationId: "team-site-baseline-" + name, delta: -credits })
  }
  const membership = { version: 2, userId: users.teamOwner.id, tier: "vip4", status: "active", source: "admin",
    activatedAt: Date.now(), updatedAt: Date.now() }
  await kv.set("geo:membership:" + users.teamOwner.id, membership)
  const team = await createTeam({ ownerUserId: users.teamOwner.id, name: "官网验收团队" })
  const readOnlyTeam = await createTeam({ ownerUserId: input.foreign.id, name: "权益失效的官网验收团队" })
  for (const [name, permissionKeys] of [
    ["owner", fullPermissions], ["teamMember", fullPermissions], ["teamViewer", ["client.view", "article.view"]],
    ["teamEditor", ["client.edit"]], ["teamExecutor", ["client.view", "article.execute"]],
  ] as [string, TeamPermissionKey[]][]) {
    await saveTeamMember({ teamId: team.id, userId: users[name].id, role: "member", permissionKeys, operatorUserId: users.teamOwner.id })
  }
  await saveTeamMember({ teamId: readOnlyTeam.id, userId: users.teamMember.id, role: "member",
    permissionKeys: fullPermissions, operatorUserId: input.foreign.id })
  const activate = async (ownerUserId: string, clientId: string) => activatePremiumSubscription({ scope: { ownerUserId, clientId },
    contractRef: "TEAM-SITE-CONTRACT-" + ownerUserId + clientId, paymentReference: "TEAM-SITE-RECEIPT-" + ownerUserId + clientId,
    termsVersion: "signed-9300", paidCents: 930000, verifiedByUserId: input.operator.id })
  const asset = (id: string, content: string) => ({ id, title: id, content, kind: "product" as const,
    status: "verified" as const, evidenceLevel: "primary" as const })
  for (const id of [brand, uiBrand, unsharedBrand]) {
    await createWorkspaceClient(input.owner.id, { id, name: id === uiBrand ? "晴堤探针" : id, ourBrand: "晴堤探针", industry: "工业检测",
      knowledgeBase: { assets: id === uiBrand ? [] : [asset("team-private", input.secret)] } })
    await activate(input.owner.id, id)
    if (id !== unsharedBrand) await saveTeamClientShare({ teamId: team.id, clientOwnerUserId: input.owner.id, clientId: id,
      clientName: id === uiBrand ? "晴堤探针" : id, operatorUserId: input.owner.id })
  }
  for (const id of [brand, uiBrand]) await saveTeamClientShare({ teamId: readOnlyTeam.id, clientOwnerUserId: input.owner.id,
    clientId: id, clientName: id, operatorUserId: input.owner.id })
  // Same client ID in the actor's and default team payer's private workspaces catches accidental scope fallback.
  for (const name of ["teamOwner", "teamMember"]) {
    await createWorkspaceClient(users[name].id, { id: brand, name: name + "个人同编号客户", ourBrand: name,
      knowledgeBase: { assets: [asset(name + "-private", name + "个人资料专用哨兵")] } })
    await activate(users[name].id, brand)
  }
  const ordinary = Object.fromEntries(await Promise.all(Object.entries(users).map(async ([name, user]) => [name, await listCreditLedgerForUser(user.id)])))
  return { users, ordinary, teamId: team.id, readOnlyTeamId: readOnlyTeam.id, membership, brand, uiBrand, fact, uiFact, secret: input.secret }
}
type Fixture = Awaited<ReturnType<typeof seedTeamSite>>

export async function runTeamSite(input: {
  fixture: Fixture; api: Api; db: Pool; origin: string; evidence: string; calls: () => ProviderCall[]; pass: (name: string) => void
}) {
  const { fixture: f, api, db, pass } = input
  const suffix = "?teamId=" + f.teamId
  const builderPath = (id = brand, teamId = f.teamId) => "/api/account/premium/" + id + "/site/builder?teamId=" + teamId
  const settingsPath = (id = brand, teamId = f.teamId) => "/api/premium-public/manage/" + id + "?teamId=" + teamId
  const sitePath = "/api/account/premium/" + brand + "/site" + suffix
  const view = (actor = "teamMember"): Promise<BuilderView> => api(builderPath(), undefined, [200], actor)
  const work = (body: unknown, statuses = [200], actor = "teamMember"): Promise<BuilderView> => api(builderPath(), body, statuses, actor)
  const checkpoints: unknown[] = []
  async function balance(step: string, available: number, held: number, spent: number) {
    const expected = { granted: 60000, available, held, spent, expired: 0 }
    assert.deepEqual((await view()).credits, expected, step)
    for (const actor of ["owner", "teamOwner", "teamMember", "teamViewer"]) {
      const current = await api("/api/account/premium/" + brand + suffix, undefined, [200], actor)
      assert.deepEqual(current.subscription.balances.credits, expected, actor + " team quota")
      assert.equal((await api("/api/credits", undefined, [200], actor)).credits, 0)
    }
    checkpoints.push({ step, ...expected, ordinary: { dataOwner: 0, teamPayer: 0, actor: 0 } })
    writeFileSync(path.join(input.evidence, "team-balances.json"), JSON.stringify(checkpoints, null, 2))
  }
  async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, label: string) {
    for (let i = 0; i < 240; i++) { const value = await read(); if (done(value)) return value; await delay(250) }
    throw new Error("Timed out: " + label)
  }
  function upload(teamId = f.teamId) {
    const form = new FormData()
    form.set("clientId", brand); form.set("teamId", teamId); form.set("requestId", randomUUID())
    form.append("files", new Blob(["企业资料\n资料条目（团队产品简介）：" + fact + "\n"], { type: "text/plain" }), "团队官网验收资料.txt")
    return form
  }
  const rawSettings = await api(settingsPath(), undefined, [200], "teamMember")
  for (const actor of ["teamOwner", "teamMember", "teamViewer"]) {
    assert.equal((await view(actor)).draft, null)
    assert.equal((await api(settingsPath(), undefined, [200], actor)).config.siteId, rawSettings.config.siteId)
    await api(sitePath, undefined, [200], actor)
  }
  await balance("团队签约初始", 60000, 0, 0)
  for (const action of ["builderPrepare", "builderGenerate", "builderEdit", "builderPublish"]) {
    await work({ action, requestId: randomUUID(), version: 0 }, [403], "teamViewer")
  }
  for (const action of ["original", "generate", "layout", "leadStage", "domainBind"]) {
    await api(sitePath, { action }, [403], "teamViewer")
  }
  await api(settingsPath(), rawSettings.config, [403], "teamViewer", "PUT")
  await api("/api/knowledge-base/imports", upload(), [403], "teamViewer")
  await work({ action: "builderGenerate", requestId: randomUUID(), version: 0 }, [403], "teamEditor")
  await api(sitePath, { action: "generate" }, [403], "teamEditor")
  await work({ action: "builderGenerate", requestId: randomUUID(), version: 0 }, [403], "teamExecutor")
  await work({ action: "builderEdit", version: 0 }, [403], "teamExecutor")
  await work({ action: "builderPrepare" }, [403], "teamExecutor")
  await api(settingsPath(), { ...rawSettings.config, siteId: undefined, displayName: "团队官网" }, [200], "teamEditor", "PUT")
  pass("团队 owner/member/viewer 可读；viewer 直打官网写API拒绝，生成须同时具备客户编辑和文章执行权限")

  for (const route of [builderPath(brand, "team_missing"), settingsPath(brand, "team_missing"),
    sitePath.replace(f.teamId, "team_missing"), builderPath(unsharedBrand), settingsPath(unsharedBrand)]) {
    await api(route, undefined, [403], "teamMember")
  }
  await api(builderPath(brand, "team_missing"), { action: "builderGenerate", requestId: randomUUID(), version: 0 }, [403], "teamMember")
  await api("/api/knowledge-base/imports", upload("team_missing"), [403], "teamMember")
  for (const query of ["?teamId=", "?teamId=" + f.teamId + "&teamId=" + f.teamId, "?teamId=" + f.teamId + "&ownerUserId=" + f.users.teamMember.id]) {
    await api("/api/account/premium/" + brand + "/site/builder" + query, undefined, [400], "teamMember")
  }
  const actorSources = await api("/api/premium-public/manage/" + brand, undefined, [200], "teamMember")
  assert.ok(JSON.stringify(actorSources).includes("teamMember个人资料专用哨兵"))
  assert.ok(!JSON.stringify(await api(settingsPath(), undefined, [200], "teamMember")).includes("teamMember个人资料专用哨兵"))
  pass("明确teamId只读共享客户；伪造团队、未共享客户和模糊query被拒，未落回成员同编号个人客户")

  const form = upload()
  const imported = await api("/api/knowledge-base/imports", form, [202], "teamMember")
  const importQuery = "?clientId=" + brand + "&teamId=" + f.teamId
  const reviewed = (await until(() => api("/api/knowledge-base/imports/" + imported.import.id + importQuery, undefined, [200], "teamMember"),
    value => ["review", "failed"].includes(value.import.status), "team import review")).import
  assert.equal(reviewed.status, "review", reviewed.error)
  const replay = await api("/api/knowledge-base/imports", form, [200], "teamMember")
  assert.equal(replay.import.id, reviewed.id)
  await api("/api/knowledge-base/imports", form, [409], "teamOwner")
  const committed = await api("/api/knowledge-base/imports/" + reviewed.id + "/commit" + importQuery,
    { candidates: reviewed.candidates.map((candidate: { id: string }) => ({ id: candidate.id, selected: true })) }, [200], "teamMember")
  const importedAsset = committed.knowledgeBase.assets.find((asset: { content: string }) => asset.content === fact)
  assert.equal(importedAsset.importJobId, reviewed.id)
  const storedImport = (await db.query("SELECT owner_user_id,workspace_owner_user_id,client_id,data FROM geo_knowledge_imports_v1 WHERE id=$1", [reviewed.id])).rows[0]
  assert.equal(storedImport.owner_user_id, f.users.teamMember.id)
  assert.equal(storedImport.workspace_owner_user_id, f.users.owner.id)
  assert.equal(storedImport.client_id, brand); assert.equal(storedImport.data.teamId, f.teamId)
  const background = await kv.get<{ ownerUserId: string; workspaceOwnerUserId: string; teamId: string; reservation: { premium: { scope: { ownerUserId: string } } } }>(
    "geo:background-jobs:" + reviewed.backgroundJobId)
  assert.equal(background?.ownerUserId, f.users.teamMember.id)
  assert.equal(background?.workspaceOwnerUserId, f.users.owner.id)
  assert.equal(background?.teamId, f.teamId)
  assert.equal(background?.reservation.premium.scope.ownerUserId, f.users.owner.id)
  const currentSettings = await api(settingsPath(), undefined, [200], "teamMember")
  const approved = await api(settingsPath(), { ...currentSettings.config, siteId: undefined, displayName: "晴堤团队官网", contact: "team@fixture.invalid",
    approvedSources: currentSettings.sources.filter((source: SourceOption) => source.assetId === importedAsset.id)
      .map(({ assetId, version }: SourceOption) => ({ assetId, version })) }, [200], "teamMember", "PUT")
  const siteId = approved.config.siteId
  assert.ok((await view()).sources.some(source => source.assetId === importedAsset.id && source.text === fact))
  assert.ok(!JSON.stringify((await view()).sources).includes(f.secret))
  await balance("团队资料提炼和审核入库仅扣品牌高级2分，重复上传不重扣", 59998, 0, 2)
  pass("团队真实上传、Worker提炼与审核入库归属dataOwner，记录actor/teamId；普通0，高级60000→59998")

  const first = { action: "builderGenerate", requestId: randomUUID(), version: 0, brief: "团队按授权资料生成官网" }
  const beforeCalls = input.calls().filter(call => call.stage === "builder").length
  writeFileSync("hold-builder", "")
  const pending = work(first)
  await until(async () => input.calls().filter(call => call.stage === "builder").length, count => count > beforeCalls, "team held builder")
  await balance("团队整站生成预占20分", 59978, 20, 2)
  const duplicates = await Promise.all([work(first), work(first, [200], "teamOwner"), work(first)])
  assert.ok(duplicates.every(result => result.jobs.find(job => job.requestId === first.requestId)?.status === "generating"))
  rmSync("hold-builder")
  const generated = await pending
  assert.equal(generated.draft?.version, 1); assert.ok(generated.draft.layout.intro.includes(fact))
  assert.equal(input.calls().filter(call => call.stage === "builder").length, beforeCalls + 1)
  await work(first)
  await balance("团队整站成功及成员/owner重复请求只扣一次", 59978, 0, 22)
  const section = await work({ action: "builderGenerate", requestId: randomUUID(), version: 1, field: "products", brief: "团队仅重生成产品栏" })
  assert.equal(section.draft?.version, 2); assert.equal(section.draft.layout.intro, generated.draft.layout.intro)
  await balance("团队栏目重生成5分", 59973, 0, 27)
  const layout = { ...section.draft.layout, intro: "团队人工确认。" + fact }
  const edited = await work({ action: "builderEdit", version: 2, layout })
  assert.equal(edited.draft?.version, 3)
  assert.equal((await fetch(input.origin + "/premium-public/" + siteId)).status, 404)
  const publication = { action: "builderPublish", version: 3, liveRevision: edited.liveRevision }
  const published = await work(publication)
  const publicResponse = await fetch(input.origin + "/premium-public/" + siteId)
  const publicHtml = await publicResponse.text()
  assert.equal(publicResponse.status, 200); assert.ok(publicHtml.includes(layout.intro)); assert.ok(!publicHtml.includes(f.secret))
  assert.equal((await work(publication, [200], "teamOwner")).liveRevision, published.liveRevision)
  await balance("团队编辑、预览和重复发布免费", 59973, 0, 27)
  const handoffBody = { clientId: brand, teamId: f.teamId, destination: "site", title: "团队网站内容验收", article: "团队准备发布的合成官网稿件。" + fact }
  const handoff = await api("/api/article-generation/handoff", handoffBody, [200], "teamMember")
  assert.ok(handoff.outputId)
  for (const actor of ["teamViewer", "teamEditor"]) {
    await api("/api/article-generation/handoff", handoffBody, [403], actor)
    assert.equal((await api("/api/account/premium/" + brand + suffix, undefined, [200], actor)).canHandoffToSite, false)
  }
  assert.equal((await api("/api/account/premium/" + brand + suffix, undefined, [200], "teamMember")).canHandoffToSite, true)
  await api("/api/article-generation/handoff", { ...handoffBody, destination: "media" }, [403], "teamMember")
  const outputs = (await api(sitePath, undefined, [200], "teamMember")).outputs
  assert.ok(outputs.some((output: { id: string }) => output.id === handoff.outputId))
  assert.deepEqual((await api(sitePath, undefined, [200], "teamEditor")).outputs, [])
  await api(sitePath, { action: "import", requestId: randomUUID(), outputId: handoff.outputId }, [403], "teamEditor")
  const article = await api(sitePath, { action: "import", requestId: randomUUID(), outputId: handoff.outputId }, [200], "teamMember")
  assert.ok(article.id)
  await balance("团队文章移交与导入官网免费且按文章查看权限隔离", 59973, 0, 27)
  pass("团队成稿仅可移交官网，output归属品牌且只有具备文章查看与客户编辑的成员可导入，媒体移交仍拒绝")
  for (const [field, brief, credits] of [[undefined, "fixture-invalid", 20], ["products", "fixture-empty", 5]] as const) {
    const request = { action: "builderGenerate", requestId: randomUUID(), version: 3, field, brief }
    const failed = await work(request)
    const job = failed.jobs.find(job => job.requestId === request.requestId)!
    assert.equal(job.status, "failed"); assert.equal(job.receipt.status, "released"); assert.equal(job.credits, credits)
    assert.equal(failed.draft?.version, 3); await work(request)
    await balance("团队" + credits + "分失败退款与重放", 59973, 0, 27)
  }
  pass("团队整站20/单栏5使用dataOwner额度；幂等不重扣，编辑发布免费；两类失败各退款20/5且保留旧草稿")

  for (const route of [builderPath(brand, f.readOnlyTeamId), settingsPath(brand, f.readOnlyTeamId), sitePath.replace(f.teamId, f.readOnlyTeamId)]) {
    await api(route, undefined, [200], "teamMember")
  }
  await api(builderPath(brand, f.readOnlyTeamId), { action: "builderGenerate", requestId: randomUUID(), version: 3 }, [403], "teamMember")
  await api(settingsPath(brand, f.readOnlyTeamId), approved.config, [403], "teamMember", "PUT")
  await api("/api/knowledge-base/imports", upload(f.readOnlyTeamId), [403], "teamMember")
  await deleteTeamClientShare({ teamId: f.teamId, clientOwnerUserId: f.users.owner.id, clientId: brand, operatorUserId: f.users.owner.id })
  try {
    await api(builderPath(), undefined, [403], "teamMember")
    await work({ action: "builderGenerate", requestId: randomUUID(), version: 3 }, [403])
    await api("/api/knowledge-base/imports", upload(), [403], "teamMember")
  } finally {
    await saveTeamClientShare({ teamId: f.teamId, clientOwnerUserId: f.users.owner.id, clientId: brand,
      clientName: brand, operatorUserId: f.users.owner.id })
  }
  await balance("团队权益只读及共享撤销不扣款", 59973, 0, 27)
  const subscription = (await db.query("SELECT id,started_at,expires_at,terms_version FROM geo_premium_subscriptions WHERE owner_user_id=$1 AND client_id=$2", [f.users.owner.id, brand])).rows[0]
  await db.query("UPDATE geo_premium_subscriptions SET terms_version='signed-supplement',started_at=now()-interval '2 days',expires_at=now()-interval '1 day' WHERE id=$1", [subscription.id])
  try {
    assert.equal((await api("/api/account/premium/" + brand + suffix, undefined, [200], "teamMember")).subscription.status, "expired")
    await api(builderPath(), undefined, [403], "teamMember")
    await work({ action: "builderGenerate", requestId: randomUUID(), version: 3 }, [403])
    await api(settingsPath(), undefined, [403], "teamMember")
  } finally {
    await db.query("UPDATE geo_premium_subscriptions SET started_at=$2,expires_at=$3,terms_version=$4 WHERE id=$1",
      [subscription.id, subscription.started_at, subscription.expires_at, subscription.terms_version])
  }
  await balance("品牌套餐过期拒绝并恢复fixture，成员同编号个人套餐不兜底", 59973, 0, 27)
  pass("团队权益失效只读，撤销共享即拒绝操作，品牌高级套餐过期不转用成员个人套餐或普通余额")
}

export async function runTeamSiteBrowser(input: {
  fixture: Fixture; origin: string; evidence: string; cookies: Record<string, string>; password: string; pass: (name: string) => void
}) {
  const { fixture: f } = input
  const evidence = path.join(input.evidence, "team-browser")
  mkdirSync(evidence, { recursive: true })
  writeFileSync("team-builder-input.json", JSON.stringify({ origin: input.origin, evidence, cookies: input.cookies, password: input.password,
    actor: "teamMember", teamId: f.teamId, readOnlyTeamId: f.readOnlyTeamId, brand: { id: uiBrand, name: "晴堤探针" }, otherBrand: brand,
    fact: uiFact, material: "企业资料\n资料条目（企业产品简介）：" + uiFact + "\n资料条目（内部备注）：" + f.secret + "\n", privateSentinel: f.secret }))
  for (const script of ["scripts/test-premium-site-builder/browser.py", "scripts/test-premium-site-team/browser.py"]) {
    const browser = spawn("python3", [script, "team-builder-input.json", ...(process.argv.includes("--discover") ? ["--discover"] : [])], { stdio: "inherit", env: process.env })
    const [code] = await once(browser, "exit")
    assert.equal(code, 0, "Team site browser acceptance failed: " + script)
  }
  if (!process.argv.includes("--discover")) {
    const sub = await getPremiumSubscription({ ownerUserId: f.users.owner.id, clientId: uiBrand })
    assert.deepEqual(sub?.balances.credits, { granted: 60000, available: 59973, held: 0, spent: 27, expired: 0 })
  }
  input.pass("团队成员从客户工作台进入官网并完成导入/授权/生成/编辑预览/发布，viewer与权益失效页面保持只读")
}

export async function verifyTeamSiteLedger(f: Fixture, db: Pool, evidence: string) {
  const pendingIds = await kv.smembers("geo:background-jobs:pending")
  for (const id of pendingIds) assert.ok(await kv.get("geo:background-jobs:" + id), "Pending queue must not contain a phantom job: " + id)
  for (const [name, user] of Object.entries(f.users)) {
    assert.equal(await getCredits(user.id), 0)
    assert.deepEqual(await listCreditLedgerForUser(user.id), f.ordinary[name], name + " ordinary ledger unchanged")
  }
  for (const name of ["teamOwner", "teamMember"]) {
    assert.deepEqual((await getPremiumSubscription({ ownerUserId: f.users[name].id, clientId: brand }))?.balances.credits,
      { granted: 60000, available: 60000, held: 0, spent: 0, expired: 0 }, name + " personal same-ID subscription untouched")
    assert.ok(!JSON.stringify(await listWorkspaceClients(f.users[name].id)).includes(fact))
  }
  const ledger = (await db.query("SELECT owner_user_id,client_id,actor_key,action,credits,status,request_id FROM geo_premium_operations WHERE client_id=ANY($1::text[]) ORDER BY created_at,id", [[brand, uiBrand]])).rows
  assert.ok(ledger.every(row => row.owner_user_id === f.users.owner.id), "Operations must belong to the client data owner")
  if (!process.argv.includes("--discover") && !process.argv.includes("--browser-only")) {
    assert.deepEqual(ledger.filter(row => row.client_id === brand).map(row => [row.credits, row.status]),
      [[2, "settled"], [20, "settled"], [5, "settled"], [20, "released"], [5, "released"]])
  }
  writeFileSync(path.join(evidence, "team-acceptance.json"), JSON.stringify({ teamId: f.teamId, readOnlyTeamId: f.readOnlyTeamId,
    scope: { dataOwner: f.users.owner.id, defaultTeamPayer: f.users.teamOwner.id, actor: f.users.teamMember.id },
    ordinaryLedgersUnchanged: true, actorAndTeamPayerPrivateSubscriptionsUnchanged: true, pendingJobsHaveRecords: true, ledger }, null, 2))
}
