// Run only through: bash scripts/test-premium-journey.sh --workspace
import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { randomUUID } from "node:crypto"

assert.match(path.basename(process.cwd()), /^geo-premium-journey\./)
assert.equal(new URL(process.env.DATABASE_URL!).hostname, "127.0.0.1")
assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/geo_premium_journey")
assert.equal(new URL(process.env.REDIS_URL!).hostname, "127.0.0.1")
assert.ok(!existsSync(".env.local") && !existsSync(".data"))
assert.equal(process.env.DASHSCOPE_API_KEY, "fixture-only")
const evidence = process.env.PREMIUM_FIXTURE_EVIDENCE!
assert.ok(evidence && path.isAbsolute(evidence))

const { createUser, createSession } = await import("../../src/lib/auth")
const { createWorkspaceClient } = await import("../../src/lib/workspace-store")
const { saveClientAccountLink } = await import("../../src/lib/client-accounts")
const { activatePremiumSubscription, reservePremiumOperation, settlePremiumOperation } = await import("../../src/lib/premium/store")
const { buildBackgroundSystemOutputRecord } = await import("../../src/lib/system-output/builders")
const { getSystemOutputRecord, saveSystemOutputRecord } = await import("../../src/lib/system-output/store")
const { createTeam, saveTeamMember, saveTeamClientShare } = await import("../../src/lib/team-store")
const { buildPenetrationHistoryRecord, savePenetrationHistoryRecord } = await import("../../src/lib/penetration/history-store")
const { paymentStorePool } = await import("../../src/lib/payment-store")

const probe = createServer().listen(0, "127.0.0.1")
await once(probe, "listening")
const address = probe.address()
assert.ok(address && typeof address === "object")
await new Promise<void>(resolve => probe.close(() => resolve()))
const origin = "http://127.0.0.1:" + address.port
const password = "WorkspaceFixtureOnly-437!"
const headersOnly = process.argv.includes("--headers")
const iconsOnly = process.argv.includes("--icons")
const appIconsOnly = process.argv.includes("--app-icons")
const articleMethodsOnly = process.argv.includes("--article-methods")
const visualOnly = headersOnly || iconsOnly || appIconsOnly || articleMethodsOnly
const passed: string[] = []
function pass(name: string) { passed.push(name); console.log("PASS", name) }
let next: ChildProcess | undefined

async function api(route: string, cookie = "", body?: unknown, statuses = [200], method?: string) {
  const verb = method ?? (body === undefined ? "GET" : "POST")
  const startedAt = Date.now()
  try {
    const response = await fetch(origin + route, {
      method: verb, redirect: "manual",
      signal: AbortSignal.timeout(180_000), headers: { origin, cookie, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const raw = await response.text()
    appendFileSync(path.join(evidence, "api-requests.jsonl"), JSON.stringify({ method: verb, route, status: response.status, elapsedMs: Date.now() - startedAt }) + "\n")
    assert.ok(statuses.includes(response.status), `${route}: expected ${statuses}, got ${response.status} ${raw.slice(0, 400)}`)
    return JSON.parse(raw)
  } catch (error) {
    appendFileSync(path.join(evidence, "api-requests.jsonl"), JSON.stringify({ method: verb, route, error: error instanceof Error ? error.name : "unknown", elapsedMs: Date.now() - startedAt }) + "\n")
    throw new Error(`${verb} ${route} failed`, { cause: error })
  }
}
async function stopNext() {
  if (!next?.pid || next.exitCode !== null || next.signalCode !== null) return
  const done = once(next, "exit")
  process.kill(-next.pid, "SIGTERM")
  const timer = setTimeout(() => { try { process.kill(-next!.pid!, "SIGKILL") } catch { /* exited */ } }, 5000)
  try { await done } finally { clearTimeout(timer) }
}
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => { void stopNext().finally(() => process.exit(1)) })
}

try {
  const owner = await createUser({ email: "workspace-owner@fixture.invalid", password })
  const operator = await createUser({ email: "operator@fixture.invalid", password })
  const foreign = await createUser({ email: "workspace-foreign@fixture.invalid", password })
  const managed = await createUser({ email: "workspace-managed@fixture.invalid", password, managedByUserId: owner.id })
  const restricted = await createUser({ email: "workspace-restricted@fixture.invalid", password })
  const empty = await createUser({ email: "workspace-empty@fixture.invalid", password })
  const firstUse = await createUser({ email: "workspace-first-use@fixture.invalid", password })
  const teamViewer = await createUser({ email: "workspace-team-viewer@fixture.invalid", password })
  const cookies: Record<string, string> = {}
  for (const [name, user] of Object.entries({ owner, operator, foreign, managed, restricted, empty, firstUse, teamViewer })) {
    cookies[name] = "geo_session=" + (await createSession(user.id)).cookieValue
  }
  const brands = [
    { id: "workspace-brand-a", name: "贯通验收甲品牌", word: "甲探针报价", employee: "甲品牌顾问", domain: "workspace-alpha.example.com", body: "甲品牌保存的探针交付定稿。外壳厚度为七毫米。", active: true },
    { id: "workspace-brand-b", name: "贯通验收乙品牌", word: "乙传感器选型", employee: "乙品牌顾问", domain: "workspace-beta.example.com", body: "乙品牌保存的传感器定稿。产品型号为乙二号。", active: true },
    { id: "workspace-brand-unopened", name: "尚未开通品牌", word: "", employee: "", domain: "", body: "未开通品牌的私有资料。", active: false },
  ]
  const now = new Date().toISOString()
  const outputs: Record<string, { id: string; updatedAt: string }> = {}
  for (const brand of brands) {
    await createWorkspaceClient(owner.id, {
      id: brand.id, name: brand.name, ourBrand: brand.name, industry: "工业检测设备", subjectType: "brand",
      knowledgeBase: { assets: [{ id: "source", title: brand.name + "产品说明", content: brand.body, kind: "product", status: "verified", evidenceLevel: "primary" }] },
      articleGeneration: { promptKey: "thirdPartyObservation", modelProvider: "deepseek", model: "", coreQuestion: brand.name + "如何选型", keywords: brand.word,
        region: "", business: "工业检测设备", advantages: "有经过核对的产品规格", audience: "采购人员", extraRequirements: "", output: "# " + brand.name + "保存稿\n\n" + brand.body, status: "done", generatedAt: now },
    })
    if (!brand.active) continue
    const scope = { ownerUserId: owner.id, clientId: brand.id }
    await activatePremiumSubscription({ scope, contractRef: "WORKSPACE-CONTRACT-" + brand.id, paymentReference: "WORKSPACE-RECEIPT-" + brand.id,
      termsVersion: "signed-9300", paidCents: 930000, verifiedByUserId: operator.id })
    const { record: output } = await saveSystemOutputRecord(owner.id, buildBackgroundSystemOutputRecord({
      ownerUserId: owner.id, actorUserId: owner.id, taskId: randomUUID(), clientId: brand.id, clientName: brand.name,
      kind: "articleGeneration", request: { ourBrand: brand.name }, result: { article: "# " + brand.name + "保存稿\n\n" + brand.body }, createdAt: now, completedAt: now,
    }))
    outputs[brand.id] = { id: output.id, updatedAt: output.updatedAt }
  }
  await createWorkspaceClient(foreign.id, { id: brands[0].id, name: "外部同ID品牌", ourBrand: "外部同ID品牌" })
  await createWorkspaceClient(foreign.id, { id: "workspace-foreign-only", name: "外部私有品牌", ourBrand: "外部私有品牌" })
  await createWorkspaceClient(firstUse.id, { id: "workspace-first-use", name: "首次使用品牌", ourBrand: "首次使用品牌" })
  await saveClientAccountLink({ userId: managed.id, ownerUserId: owner.id, clientId: brands[1].id, clientName: brands[1].name,
    monthlyCredits: 0, permissionKeys: ["client.view", "penetration.view", "article.view", "feedback.view"], operatorUserId: operator.id })
  await saveClientAccountLink({ userId: restricted.id, ownerUserId: owner.id, clientId: brands[0].id, clientName: brands[0].name,
    monthlyCredits: 0, permissionKeys: ["client.view", "penetration.view"], penetrationResultDetail: "summary", operatorUserId: operator.id })
  const team = await createTeam({ ownerUserId: owner.id, name: "本地验收只读团队" })
  await saveTeamMember({ teamId: team.id, userId: teamViewer.id, role: "member",
    permissionKeys: ["client.view", "penetration.view"], operatorUserId: owner.id })
  await saveTeamClientShare({ teamId: team.id, clientOwnerUserId: owner.id, clientId: brands[0].id,
    clientName: brands[0].name, scope: "all", operatorUserId: owner.id })
  const mediaTeam = await createTeam({ ownerUserId: operator.id, name: "本地媒体权限验收团队" })
  await saveTeamMember({ teamId: mediaTeam.id, userId: owner.id, role: "member",
    permissionKeys: ["client.view", "article.view", "article.execute"], operatorUserId: operator.id })
  await saveTeamMember({ teamId: mediaTeam.id, userId: teamViewer.id, role: "member",
    permissionKeys: ["client.view", "article.view"], operatorUserId: operator.id })
  await saveTeamClientShare({ teamId: mediaTeam.id, clientOwnerUserId: owner.id, clientId: brands[0].id,
    clientName: brands[0].name, scope: "all", operatorUserId: owner.id })
  const history = buildPenetrationHistoryRecord({ id: "workspace-known-history", status: "succeeded", completedSlots: 4, totalSlots: 4,
    createdAt: now, completedAt: now, request: { clientId: brands[0].id, clientName: brands[0].name, ourBrand: brands[0].name,
      brandAliases: [], industry: "工业检测设备", website: "", questions: ["测试选型", "测试价格"], competitors: [], models: ["qwen"], activeModels: ["qwen"], skippedModels: [], operation: "replace" } })
  history.summary.penetrationRate = 0.75
  await savePenetrationHistoryRecord(owner.id, history)
  // Known synthetic ledger history makes the two brands' balances distinguishable.
  if (!appIconsOnly) {
    const scopeB = { ownerUserId: owner.id, clientId: brands[1].id }
    const seeded = await reservePremiumOperation({ scope: scopeB, actorKey: "fixture-history", requestId: "known-answer", action: "public_text_answer", inputDigest: "b".repeat(64) })
    await settlePremiumOperation({ scope: scopeB, actorKey: "fixture-history", operationId: seeded.operation.id, result: { syntheticHistoricalAnswer: true } })
  }

  const log = openSync("fixture-next.log", "a")
  next = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--webpack", "-H", "127.0.0.1", "-p", String(address.port)], {
    detached: true, stdio: ["ignore", log, log], env: { ...process.env, NODE_ENV: "development",
      GEO_LOCAL_PUBLISHING: "1", LOCAL_PUBLISHER_SOCKET: "",
      LOCAL_PUBLISHER_DATA_DIR: path.join(process.cwd(), "fixture-publisher"),
      LOCAL_PUBLISHER_DAEMON_PATH: path.join(path.dirname(realpathSync("node_modules")), "integrations/local-publisher/daemon.cjs"),
      NODE_OPTIONS: (iconsOnly || appIconsOnly ? "--max-old-space-size=8192 " : "") + "--require " + JSON.stringify(path.resolve("scripts/test-premium-journey/provider.cjs")) },
  })
  closeSync(log)
  let ready = false
  for (let i = 0; i < 150; i++) {
    assert.equal(next.exitCode, null, "Next exited during startup")
    try { ready = (await fetch(origin + "/api/desktop/health")).ok } catch { /* starting */ }
    if (ready) break
    await delay(400)
  }
  assert.ok(ready, "Next did not become ready")

  let channel: { id: string } | undefined
  let existingOrderId: string | undefined
  const baseA = "/api/account/premium/" + brands[0].id
  if (!appIconsOnly) {
  for (const brand of brands.filter(b => b.active)) {
    const base = "/api/account/premium/" + brand.id
    await api(base + "/vocabulary", cookies.owner, { text: brand.word })
    const publicPath = "/api/premium-public/manage/" + brand.id
    const initial = await api(publicPath, cookies.owner)
    await api(publicPath, cookies.owner, { displayName: brand.name + "官网", contact: brand.name + "业务台", enabled: true, revision: initial.config.revision,
      approvedSources: initial.sources.map((s: { assetId: string; version: string }) => ({ assetId: s.assetId, version: s.version })) }, [200], "PUT")
    await api(base + "/site", cookies.owner, { action: "domainBind", hostname: brand.domain, bindingId: null })
    const cardView = await api(base + "/cards", cookies.owner)
    await api(base + "/cards", cookies.owner, { id: null, revision: 0, name: brand.employee, role: "产品顾问", contact: brand.name + "业务台",
      greeting: brand.name + "专属欢迎语", enabled: false, sources: cardView.sources.map((s: { assetId: string; version: string }) => ({ assetId: s.assetId, version: s.version })), files: [] }, [200], "PUT")
  }
  channel = (await api("/api/admin/premium/media", cookies.operator, { action: "channel", kind: "news", name: "本地贯通验收栏目", hostname: "workspace-news.fixture.invalid", station: "news" })).channel
  assert.ok(channel)
  const existing = await api(baseA + "/media", cookies.owner, { kind: "news", title: "甲品牌已有见刊回执", body: brands[0].body, channelIds: [channel.id], confirmed: true, requestKey: "known-workspace-receipt" })
  existingOrderId = existing.orderId
  const initialOrder = (await api(baseA + "/media?order=" + existing.orderId, cookies.owner)).order
  await api("/api/admin/premium/media", cookies.operator, { action: "receipts", rows: initialOrder.items.map((item: { id: string }) => ({ itemId: item.id, state: "submitted", supplierRef: "WORKSPACE-FIXTURE" })) })
  await api("/api/admin/premium/media", cookies.operator, { action: "receipts", rows: initialOrder.items.map((item: { id: string }) => ({ itemId: item.id, state: "published", url: "https://workspace-news.fixture.invalid/article/" + item.id, verified: true })) })
  pass("双品牌资料、词库、员工、域名、稿件与不同额度均为本地合成夹具")

  const protectedApis = [baseA, baseA + "/vocabulary", baseA + "/cards", baseA + "/site", baseA + "/media", "/api/premium-public/manage/" + brands[0].id]
  for (const route of protectedApis) {
    await api(route, "", undefined, [401])
    await api(route, cookies.managed, undefined, [403, 404])
    await api(route, cookies.restricted, undefined, [403, 404])
    await api(route, cookies.foreign, undefined, route === baseA ? [200] : [402, 403, 404])
  }
  assert.equal((await api(baseA, cookies.foreign)).subscription, null)
  await api(baseA + "/media?order=" + existing.orderId, cookies.foreign, undefined, [403, 404])
  const ownOutput = await api(baseA + "/media?output=" + outputs[brands[0].id].id, cookies.owner)
  assert.ok(ownOutput.output.body.includes(brands[0].body))
  await api(baseA + "/media?output=" + outputs[brands[1].id].id, cookies.owner, undefined, [404])
  await api(baseA + "/media?output=" + outputs[brands[0].id].id, cookies.foreign, undefined, [403, 404])
  for (const suffix of ["/vocabulary", "/cards", "/site"]) await api("/api/account/premium/" + brands[2].id + suffix, cookies.owner, undefined, [403])
  pass("未登录、代管及受限账号被拒；跨账号同品牌ID无资料、订单或高级版额度泄漏")
  } else {
    pass("App图标视觉模式仅创建本地资料与启用额度，跳过历史计费、媒体下单和接口回归")
  }

  if (!appIconsOnly) {
    const teamMedia = `${baseA}/media?teamId=${encodeURIComponent(mediaTeam.id)}`
    const page = await fetch(`${origin}/account/premium/${brands[0].id}/media?teamId=${encodeURIComponent(mediaTeam.id)}`, { headers: { cookie: cookies.owner } })
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.match(html, /新闻与商业媒体/)
    assert.match(html, /选购媒体/)
    const teamOutput = await api(teamMedia + "&output=" + outputs[brands[0].id].id, cookies.owner)
    assert.ok(teamOutput.output.body.includes(brands[0].body))
    await api(teamMedia, cookies.teamViewer)
    await api(teamMedia, cookies.foreign, undefined, [403])
    await api(`${baseA}/media?teamId=${encodeURIComponent(team.id)}`, cookies.teamViewer, undefined, [403])
    const order = { kind: "news", title: "团队本地下单测试", body: brands[0].body,
      channelIds: [channel!.id], confirmed: true, requestKey: "team-media-test" }
    await api(teamMedia, cookies.teamViewer, order, [403])
    const beforeNews = (await api(baseA, cookies.owner)).subscription.balances.news
    const created = await api(teamMedia, cookies.owner, order)
    const duplicate = await api(teamMedia, cookies.owner, order)
    assert.equal(created.orderId, duplicate.orderId)
    assert.equal(duplicate.created, false)
    const heldNews = (await api(baseA, cookies.owner)).subscription.balances.news
    assert.equal(heldNews.held, beforeNews.held + 1)
    assert.equal(heldNews.available, beforeNews.available - 1)
    const details = (await api(teamMedia + "&order=" + created.orderId, cookies.owner)).order
    await api("/api/admin/premium/media", cookies.operator, { action: "receipts", rows: details.items.map((item: { id: string }) =>
      ({ itemId: item.id, state: "rejected", verified: true, note: "本地测试退回" })) })
    const finalOrder = (await api(teamMedia + "&order=" + created.orderId, cookies.owner)).order
    assert.equal(finalOrder.items[0].state, "rejected")
    assert.deepEqual((await api(baseA, cookies.owner)).subscription.balances.news, beforeNews)
    pass("团队媒体页面、稿件、权限、订单幂等与退稿额度返还")
  }
  const balance = async () => Object.fromEntries(await Promise.all(brands.filter(b => b.active).map(async b => [b.id, (await api("/api/account/premium/" + b.id, cookies.owner)).subscription.balances])))
  const baseline = await balance()
  const legacy = await api("/api/credits", cookies.owner)
  if (!appIconsOnly) {
  const deniedCreditActors = ["managed", "restricted", "foreign", "teamViewer"]
  const deniedCredits = Object.fromEntries(await Promise.all(deniedCreditActors.map(async actor => [actor, await api("/api/credits", cookies[actor])])))
  const handoffRoute = "/api/article-generation/handoff"
  const handoffInput = { clientId: brands[0].id, title: "当前编辑稿交接验收", article: "# 当前编辑稿交接验收\n\n第一版经人工核对的正文。" }
  const saved = await api(handoffRoute, cookies.owner, handoffInput)
  const repeated = await api(handoffRoute, cookies.owner, handoffInput)
  assert.ok(typeof saved.outputId === "string" && saved.outputId)
  assert.equal(repeated.outputId, saved.outputId, "Identical reviewed editor text must reuse its output ID")
  const revisedInput = { ...handoffInput, article: handoffInput.article + "\n\n第二版补充经核对的规格。" }
  const revised = await api(handoffRoute, cookies.owner, revisedInput)
  assert.notEqual(revised.outputId, saved.outputId, "Changed editor text must have a separate immutable output")
  for (const [outputId, article] of [[saved.outputId, handoffInput.article], [revised.outputId, revisedInput.article]]) {
    const result = (await getSystemOutputRecord(owner.id, outputId))?.result
    assert.ok(result && typeof result === "object" && "article" in result)
    assert.equal(result.article, article)
  }
  assert.equal((await api(baseA + "/media?output=" + revised.outputId, cookies.owner)).output.body, revisedInput.article)
  const refused: { case: string; status: number }[] = []
  for (const [name, actor, input, status] of [
    ["anonymous", "", handoffInput, 401],
    ["managed", "managed", handoffInput, 403],
    ["restricted", "restricted", handoffInput, 403],
    ["foreign same client ID", "foreign", handoffInput, 403],
    ["another owner's brand", "owner", { ...handoffInput, clientId: "workspace-foreign-only" }, 404],
    ["unopened brand", "owner", { ...handoffInput, clientId: brands[2].id }, 403],
    ["owner in team context", "owner", { ...handoffInput, teamId: team.id }, 403],
    ["actual team member", "teamViewer", { ...handoffInput, teamId: team.id }, 404],
  ] as const) {
    await api(handoffRoute, actor ? cookies[actor] : "", input, [status])
    refused.push({ case: name, status })
  }
  await api("/api/account/premium/" + brands[1].id + "/media?output=" + saved.outputId, cookies.owner, undefined, [404])
  await api("/api/account/premium/" + brands[1].id + "/site", cookies.owner,
    { action: "import", outputId: saved.outputId, requestId: randomUUID() }, [404])
  const teamAccess = await api(`/api/teams/access?teamId=${team.id}&clientId=${brands[0].id}`, cookies.teamViewer)
  assert.equal(teamAccess.access.mode, "team")
  assert.equal(teamAccess.access.teamReadOnly, true)
  assert.ok(!teamAccess.access.permissionKeys.includes("article.view"))
  assert.deepEqual(await balance(), baseline, "Current-editor handoff changed premium balances")
  assert.deepEqual(await api("/api/credits", cookies.owner), legacy, "Current-editor handoff changed personal credits")
  for (const actor of deniedCreditActors) assert.deepEqual(await api("/api/credits", cookies[actor]), deniedCredits[actor])
  assert.ok(!existsSync("fixture-model.jsonl"), "Current-editor handoff unexpectedly invoked a model")
  writeFileSync(path.join(evidence, "handoff-api.json"), JSON.stringify({ saved, repeated, revised, refused,
    crossBrandMediaStatus: 404, crossBrandSiteImportStatus: 404, unchangedPremiumBalances: baseline,
    unchangedPersonalCredits: true, modelCalls: 0, immutableOriginalVerified: true }, null, 2))
  pass("当前编辑稿真实API幂等保存；正文变化生成新ID且旧版不变；跨品牌、代管、外部和团队交接拒绝；积分零变化、模型零调用")
  }
  const input = { origin, evidence, email: owner.email, password, cookies, brands, outputs, channel, existingOrderId, baseline, teamId: team.id }
  writeFileSync("workspace-input.json", JSON.stringify(input))
  const browserScript = articleMethodsOnly ? "article-methods.py" : appIconsOnly ? "app-icons.py" : iconsOnly ? "icons.py" : headersOnly ? "headers.py" : "browser.py"
  const browser = spawn("python3", ["scripts/test-premium-workspace/" + browserScript, "workspace-input.json", ...((iconsOnly || appIconsOnly) && process.argv.includes("--dom-only") ? ["--dom-only"] : []), ...(appIconsOnly && process.argv.includes("--confirm") ? ["--confirm"] : [])], { stdio: "inherit", env: process.env })
  const [code] = await once(browser, "exit")
  assert.equal(code, 0, "Workspace browser acceptance failed; inspect the failure evidence")
  if (!visualOnly) {
    const knowledgeEvidencePath = path.join(evidence, "knowledge-single-save.json")
    const knowledgeEvidence = JSON.parse(readFileSync(knowledgeEvidencePath, "utf8"))
    const stored = await paymentStorePool().query(
      "SELECT data, version FROM geo_workspace_sections WHERE user_id=$1 AND client_id=$2 AND section='knowledgeBase'",
      [owner.id, brands[0].id],
    )
    assert.equal(stored.rowCount, 1)
    const knowledge = stored.rows[0].data.knowledgeBase
    assert.equal(knowledge.summary, knowledgeEvidence.expected.summary)
    assert.equal(knowledge.assets.length, knowledgeEvidence.afterEditAssetCount)
    const matches = knowledge.assets.filter((asset: { id: string }) => asset.id === knowledgeEvidence.assetId)
    assert.equal(matches.length, 1)
    assert.equal(matches[0].title, knowledgeEvidence.expected.title)
    assert.equal(matches[0].content, knowledgeEvidence.expected.content)
    writeFileSync(knowledgeEvidencePath, JSON.stringify({ ...knowledgeEvidence, postgresVerified: true, sectionVersion: stored.rows[0].version }, null, 2))
    pass("单次保存的企业基础资料和修订事实正文直接查询PostgreSQL一致，资料条目未重复")
  }
  const final = await balance()
  assert.deepEqual(final[brands[1].id], baseline[brands[1].id], "Brand B balances changed")
  assert.deepEqual(final[brands[0].id].credits, baseline[brands[0].id].credits, "Navigation or media submission charged compute")
  assert.deepEqual(final[brands[0].id].commercial, baseline[brands[0].id].commercial)
  const newsUsed = visualOnly ? 0 : 1
  assert.equal(final[brands[0].id].news.spent, baseline[brands[0].id].news.spent + newsUsed)
  assert.equal(final[brands[0].id].news.available, baseline[brands[0].id].news.available - newsUsed)
  assert.equal(final[brands[0].id].news.held, 0)
  const personalFinal = await api("/api/credits", cookies.owner)
  assert.deepEqual(personalFinal, legacy)
  assert.ok(!existsSync("fixture-model.jsonl"), "A browser-only acceptance unexpectedly invoked a model")
  pass(visualOnly ? "页面几何与截图检查未改变任一品牌额度" : "导航、深链、刷新、品牌切换及媒体下单算力零变化；仅甲品牌新见刊消耗1条新闻额度")
  const ui = JSON.parse(readFileSync(path.join(evidence, "browser-results.json"), "utf8"))
  writeFileSync(path.join(evidence, "acceptance.json"), JSON.stringify({ fixture: "isolated local PostgreSQL/Redis; synthetic history; no model calls", passed, ui, baseline, final, personalCredits: { baseline: legacy, final: personalFinal }, modelCalls: 0 }, null, 2))
  console.log("Workspace acceptance evidence:", evidence)
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  await stopNext()
  await paymentStorePool().end()
  process.exit(process.exitCode || 0)
}
