// Run only through: bash scripts/test-premium-journey.sh --site-builder [--api-only|--discover]
import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { closeSync, copyFileSync, existsSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { BuilderView } from "../../src/lib/premium-site/builder-types"
import type { SourceOption } from "../../src/lib/premium-public/types"

assert.match(path.basename(process.cwd()), /^geo-premium-journey\./)
assert.equal(new URL(process.env.DATABASE_URL!).hostname, "127.0.0.1")
assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/geo_premium_journey")
assert.equal(new URL(process.env.REDIS_URL!).hostname, "127.0.0.1")
assert.equal(process.env.DASHSCOPE_API_KEY, "fixture-only")
assert.ok(!existsSync(".env.local") && !existsSync(".data"))
const evidence = process.env.PREMIUM_FIXTURE_EVIDENCE!
assert.ok(evidence && path.isAbsolute(evidence))
const { createUser, createSession } = await import("../../src/lib/auth")
const { createWorkspaceClient, mutateWorkspaceClientLatest } = await import("../../src/lib/workspace-store")
const { activatePremiumSubscription } = await import("../../src/lib/premium/store")
const { adjustCreditsByAdmin, getCredits } = await import("../../src/lib/credits")
const { listCreditLedgerForUser } = await import("../../src/lib/credit-ledger")
const { paymentStorePool } = await import("../../src/lib/payment-store")
const db = paymentStorePool()
const teamTests = process.argv.includes("--site-team") ? await import("../test-premium-site-team/run.mjs") : undefined
const passed: string[] = [], checkpoints: unknown[] = []
const pass = (name: string) => { passed.push(name); console.log("PASS", name) }
const probe = createServer().listen(0, "127.0.0.1")
await once(probe, "listening")
const address = probe.address()
assert.ok(address && typeof address === "object")
await new Promise<void>(resolve => probe.close(() => resolve()))
const origin = "http://127.0.0.1:" + address.port
const password = "SiteBuilderFixture-437!"
const brand = "site-builder-api", uiBrand = "site-builder-ui", otherBrand = "site-builder-other", lowBrand = "site-builder-low"
const autoBrand = "site-builder-automatic"
const fact = "晴堤探针的合成验收型号为QT-" + randomUUID().slice(0, 8).toUpperCase() + "，外壳厚度为七毫米，交货时逐件核对随箱校准卡。"
const uiFact = "晴堤探针的浏览器验收型号为UI-" + randomUUID().slice(0, 8).toUpperCase() + "，提供工业探针及规格核对服务。"
const secret = "SITE_BUILDER_PRIVATE_" + randomUUID().slice(0, 8)
let next: ChildProcess | undefined, worker: ChildProcess | undefined
const cookies: Record<string, string> = {}
const builderPath = (id = brand) => "/api/account/premium/" + id + "/site/builder"
const settingsPath = (id = brand) => "/api/premium-public/manage/" + id
async function api(route: string, body?: unknown, statuses = [200], actor = "owner", method?: string) {
  const response = await fetch(origin + route, { method: method ?? (body === undefined ? "GET" : "POST"), redirect: "manual",
    signal: AbortSignal.timeout(90_000), headers: { origin, cookie: cookies[actor] || "", ...(body instanceof FormData ? {} : { "Content-Type": "application/json" }) },
    body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body) })
  const raw = await response.text()
  assert.ok(statuses.includes(response.status), `${route}: expected ${statuses}, got ${response.status} ${raw.slice(0, 500)}`)
  assert.match(response.headers.get("content-type") ?? "", /application\/json/)
  return JSON.parse(raw)
}
const view = (id = brand, actor = "owner"): Promise<BuilderView> => api(builderPath(id), undefined, [200], actor)
const work = (body: unknown, statuses = [200], id = brand, actor = "owner"): Promise<BuilderView> => api(builderPath(id), body, statuses, actor)
async function until<T>(read: () => Promise<T>, check: (value: T) => boolean, label: string) {
  for (let i = 0; i < 240; i++) { const value = await read(); if (check(value)) return value; await delay(250) }
  throw new Error("Timed out: " + label)
}
const calls = () => existsSync("provider-calls.jsonl") ? readFileSync("provider-calls.jsonl", "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : []
async function publicPage(siteId: string) {
  const response = await fetch(origin + "/premium-public/" + siteId, { redirect: "manual", headers: { "User-Agent": "Googlebot" } })
  return { status: response.status, html: await response.text() }
}
async function checkBalance(step: string, available: number, held: number, spent: number, id = brand) {
  const balance = (await api("/api/account/premium/" + id)).subscription.balances.credits
  assert.deepEqual(balance, { granted: 60000, available, held, spent, expired: 0 }, step)
  assert.equal((await api("/api/credits")).credits, 0)
  checkpoints.push({ step, brand: id, ordinary: 0, ...balance })
  writeFileSync(path.join(evidence, "balances.json"), JSON.stringify(checkpoints, null, 2))
}
async function approve(id: string, assetIds: string[], actor = "owner", enabled = false) {
  const initial = await api(settingsPath(id), undefined, [200], actor)
  return api(settingsPath(id), { ...initial.config, siteId: undefined, enabled,
    displayName: id === uiBrand ? "晴堤探针" : "晴堤探针官网", contact: "fixture@fixture.invalid",
    approvedSources: initial.sources.filter((s: SourceOption) => assetIds.includes(s.assetId)).map(({ assetId, version }: SourceOption) => ({ assetId, version })) }, [200], actor, "PUT")
}
async function stopProcess(child: ChildProcess | undefined) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
  const done = once(child, "exit")
  process.kill(-child.pid, "SIGTERM")
  const timer = setTimeout(() => { try { process.kill(-child.pid!, "SIGKILL") } catch { /* exited */ } }, 5000)
  try { await done } finally { clearTimeout(timer) }
}
async function stopNext() { await stopProcess(worker); await stopProcess(next) }
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { void stopNext().finally(() => process.exit(1)) })

try {
  const operator = await createUser({ email: "operator@fixture.invalid", password })
  const owner = await createUser({ email: "site-builder-owner@fixture.invalid", password })
  const foreign = await createUser({ email: "site-builder-foreign@fixture.invalid", password })
  const funded = await createUser({ email: "site-builder-funded@fixture.invalid", password })
  const managed = await createUser({ email: "site-builder-managed@fixture.invalid", password, managedByUserId: owner.id })
  for (const [name, user] of Object.entries({ operator, owner, foreign, funded, managed })) cookies[name] = "geo_session=" + (await createSession(user.id)).cookieValue
  for (const [name, user, target] of [["owner", owner, 0], ["funded", funded, 60000]] as const) {
    const delta = target - await getCredits(user.id)
    if (delta) await adjustCreditsByAdmin({ userId: user.id, operatorUserId: operator.id, operationId: "builder-baseline-" + name, delta })
  }
  const ordinary = { owner: await listCreditLedgerForUser(owner.id), funded: await listCreditLedgerForUser(funded.id) }
  const asset = (id: string, title: string, content: string) => ({ id, title, content, kind: "product" as const, status: "verified" as const, evidenceLevel: "primary" as const })
  const activate = async (ownerUserId: string, id: string) => activatePremiumSubscription({ scope: { ownerUserId, clientId: id }, contractRef: "BUILDER-CONTRACT-" + ownerUserId + id,
    paymentReference: "BUILDER-RECEIPT-" + ownerUserId + id, termsVersion: "signed-9300", paidCents: 930000, verifiedByUserId: operator.id })
  for (const id of [brand, uiBrand, otherBrand]) {
    await createWorkspaceClient(owner.id, { id, name: id === uiBrand ? "晴堤探针" : id, ourBrand: "晴堤探针", industry: "工业检测",
      knowledgeBase: { assets: id === brand ? [asset("private", "内部备忘", secret)] : id === otherBrand ? [asset("other", "另一品牌产品", "另一品牌独享的传感器资料。")] : [] } })
    await activate(owner.id, id)
  }
  await createWorkspaceClient(owner.id, { id: autoBrand, name: "晴堤自动建站", website: "https://official.fixture.invalid",
    knowledgeBase: { regions: ["杭州"], assets: [asset("auto-public", "企业服务说明", fact), asset("auto-private", "内部备注", secret),
      { ...asset("auto-boundary", "对外表达边界", "SITE_BUILDER_BOUNDARY_SENTINEL"), kind: "boundary" }] },
    keywordStrategy: { strategyPlan: { website_prompts: { official: "按已存官网策略组织服务说明与问答。" },
      third_party_site_strategy: [{ suggested_name: "选型指南", positioning: "企业提供的服务选型资料", content_pillars: "规格核对" }] } } })
  await activate(owner.id, autoBrand)
  await createWorkspaceClient(foreign.id, { id: brand, name: "外部同编号品牌", ourBrand: "外部同编号品牌", knowledgeBase: { assets: [asset("foreign", "外部产品", "外部账号同编号品牌专属资料。")] } })
  await activate(foreign.id, brand)
  await createWorkspaceClient(funded.id, { id: lowBrand, name: "额度不足品牌", ourBrand: "额度不足品牌", knowledgeBase: { assets: [asset("low", "额度样本", "额度不足的品牌合成资料。")] } })
  const lowSub = await activate(funded.id, lowBrand)
  await db.query("UPDATE geo_premium_balances SET spent=59990 WHERE subscription_id=$1 AND resource='credits'", [lowSub.id])
  const teamFixture = await teamTests?.seedTeamSite({ operator, owner, foreign, password, cookies, secret })
  const serverEnv: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "production", PORT: String(address.port), PUBLIC_APP_URL: origin,
    GEO_INTERNAL_BASE_URL: origin, TASK_QUEUE_BACKEND: "bullmq", AI_CREDENTIAL_HEALTH_MONITOR_ENABLED: "false",
    KNOWLEDGE_IMPORT_FILES_DIR: path.resolve("fixture-import-files"),
    GEO_SKIP_BUILD_TYPECHECK: "1", GEO_LOW_MEMORY_BUILD: "1",
    NODE_OPTIONS: "--require " + JSON.stringify(path.resolve("scripts/test-premium-site-builder/provider.cjs")) }
  const buildLog = openSync(path.join(evidence, "build.log"), "a")
  console.log("Building isolated production site builder fixture")
  next = spawn(process.execPath, ["node_modules/next/dist/bin/next", "build", "--webpack"], {
    detached: true, stdio: ["ignore", buildLog, buildLog], env: serverEnv })
  const [buildCode] = await once(next, "exit")
  closeSync(buildLog)
  assert.equal(buildCode, 0, "Production fixture build failed; inspect build.log")
  const log = openSync("fixture-next.log", "a")
  next = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(address.port)], {
    detached: true, stdio: ["ignore", log, log], env: serverEnv })
  closeSync(log)
  await until(async () => { assert.equal(next!.exitCode, null); try { return (await fetch(origin + "/api/desktop/health")).ok } catch { return false } }, Boolean, "Next readiness")
  const workerLog = openSync(path.join(evidence, "worker.log"), "a")
  worker = spawn(process.execPath, ["--conditions=react-server", "--import", "tsx", "src/worker/task-worker.ts"], {
    detached: true, stdio: ["ignore", workerLog, workerLog], env: serverEnv })
  closeSync(workerLog)
  const { getDurableTaskWorkerHeartbeats } = await import("../../src/lib/task-queue")
  await until(async () => { assert.equal(worker!.exitCode, null, "Worker exited during startup"); return getDurableTaskWorkerHeartbeats() }, rows => rows.length > 0, "durable worker heartbeat")
  pass("隔离生产构建及独立BullMQ任务Worker启动，模型探测关闭")
  await approve(brand, ["foreign"], "foreign")
  await approve(otherBrand, ["other"])
  await approve(lowBrand, ["low"], "funded")
  if (!process.argv.includes("--discover") && !process.argv.includes("--browser-only")) {
    await checkBalance("签约初始", 60000, 0, 0)
    const form = new FormData()
    form.set("requestId", randomUUID()); form.set("clientId", brand)
    form.append("files", new Blob(["企业资料\n资料条目（探针产品说明）：" + fact + "\n"], { type: "text/plain" }), "建站验收资料.txt")
    const imported = await api("/api/knowledge-base/imports", form, [202])
    const reviewed = (await until(() => api("/api/knowledge-base/imports/" + imported.import.id + "?clientId=" + brand), value => ["review", "failed"].includes(value.import.status), "knowledge review")).import
    assert.equal(reviewed.status, "review", reviewed.error)
    assert.equal(reviewed.candidates.length, 1)
    const committed = await api("/api/knowledge-base/imports/" + reviewed.id + "/commit?clientId=" + brand, { candidates: [{ id: reviewed.candidates[0].id, selected: true }] })
    const importedAsset = committed.knowledgeBase.assets.find((a: { content: string }) => a.content === fact)
    assert.ok(importedAsset && importedAsset.importJobId === reviewed.id)
    await checkBalance("资料上传提炼及审核入库", 59998, 0, 2)
    const settings = await approve(brand, [importedAsset.id])
    const siteId = settings.config.siteId as string
    const initial = await view()
    assert.equal(initial.draft, null); assert.deepEqual(initial.prices, { whole: 20, field: 5 })
    await api(builderPath(), undefined, [401], "anonymous")
    await api(builderPath(), undefined, [403], "managed")
    await api(builderPath(uiBrand), undefined, [403], "foreign")
    assert.equal((await view(brand, "foreign")).draft, null)
    assert.ok(!JSON.stringify(await view(otherBrand)).includes(fact))
    assert.ok(!JSON.stringify(await view(brand, "foreign")).includes(fact))
    pass("普通余额0真实上传提炼2分、审核入库、授权、身份与品牌隔离")

    const first = { action: "builderGenerate", requestId: randomUUID(), version: 0, brief: "按资料生成整站" }
    const beforeCalls = calls().filter(c => c.stage === "builder").length
    writeFileSync("hold-builder", "")
    const pending = work(first)
    await until(async () => calls().filter(c => c.stage === "builder").length, n => n > beforeCalls, "held whole generation")
    await checkBalance("整站生成预占", 59978, 20, 2)
    const duplicates = await Promise.all(Array.from({ length: 4 }, () => work(first)))
    assert.ok(duplicates.every(v => v.jobs.find(j => j.requestId === first.requestId)?.status === "generating"))
    await work({ ...first, brief: "同请求改内容" }, [409])
    rmSync("hold-builder")
    const generated = await pending
    assert.equal(generated.draft?.version, 1)
    assert.equal(generated.jobs[0].status, "succeeded"); assert.equal(generated.jobs[0].receipt.status, "settled")
    assert.ok(generated.draft!.layout.intro.includes(fact))
    assert.equal(generated.draft!.layout.cases, "")
    assert.equal(generated.draft!.layout.nav.find(n => n.key === "cases")!.visible, false)
    assert.equal(calls().filter(c => c.stage === "builder").length, beforeCalls + 1)
    assert.ok(!JSON.stringify(calls()).includes(secret))
    await work(first)
    await checkBalance("整站成功与同请求重放", 59978, 0, 22)
    assert.equal((await publicPage(siteId)).status, 404)
    pass("20分预占后成功结算；4个并发重复与完成后重放只生成/扣费1次；未授权私料未进模型，草稿未公开")

    const section = await work({ action: "builderGenerate", requestId: randomUUID(), version: 1, field: "products", brief: "仅重生成产品栏" })
    assert.equal(section.draft!.version, 2)
    assert.equal(section.draft!.layout.intro, generated.draft!.layout.intro)
    assert.equal(section.jobs[0].credits, 5)
    await checkBalance("单栏成功", 59973, 0, 27)
    await work({ action: "builderEdit", version: 1, layout: section.draft!.layout }, [409])
    const layout = { ...section.draft!.layout, theme: "catalog", intro: "人工确认后的官网简介。" + fact }
    const edited = await work({ action: "builderEdit", version: 2, layout })
    assert.equal(edited.draft!.version, 3)
    assert.equal((await publicPage(siteId)).status, 404)
    await work({ action: "builderPublish", version: 2, liveRevision: edited.liveRevision }, [409])
    const publication = { action: "builderPublish", version: 3, liveRevision: edited.liveRevision }
    const published = await work(publication)
    const publicHtml = await publicPage(siteId)
    assert.equal(publicHtml.status, 200); assert.ok(publicHtml.html.includes(layout.intro))
    assert.ok(!publicHtml.html.includes(secret))
    const pubReplay = await Promise.all(Array.from({ length: 4 }, () => work(publication)))
    assert.ok(pubReplay.every(v => v.liveRevision === published.liveRevision && v.draft!.publishedVersion === 3))
    await checkBalance("手动编辑及幂等并发发布免费", 59973, 0, 27)
    pass("单栏5分且其它栏保留；编辑/发布旧版本409，草稿版本递增，4次并发重复发布免费")

    for (const kind of ["invalid", "timeout", "unsupported"]) {
      const request = { action: "builderGenerate", requestId: randomUUID(), version: 3, brief: "fixture-" + kind }
      const failed = await work(request)
      const job = failed.jobs.find(j => j.requestId === request.requestId)!
      assert.equal(job.status, "failed"); assert.equal(job.receipt.status, "released"); assert.equal(job.credits, 20)
      assert.equal(failed.draft!.version, 3)
      await work(request)
      await checkBalance(kind + "失败返还与重放", 59973, 0, 27)
    }
    pass("无效JSON、模拟模型超时与虚构引用均失败并返还20分；失败重放不重扣，原草稿保留")
    const emptySection = await work({ action: "builderGenerate", requestId: randomUUID(), version: 3, field: "products", brief: "fixture-empty" })
    assert.equal(emptySection.jobs[0].status, "failed")
    assert.equal(emptySection.jobs[0].receipt.status, "released")
    assert.equal(emptySection.draft!.layout.products, section.draft!.layout.products)
    await checkBalance("单栏空输出返还", 59973, 0, 27)
    pass("单栏空输出返还5分且原栏目正文保留")

    const heldBefore = calls().length
    writeFileSync("hold-builder", "")
    const staleRequest = { action: "builderGenerate", requestId: randomUUID(), version: 3, brief: "stale held generation" }
    const stalePending = work(staleRequest)
    await until(async () => calls().length, n => n > heldBefore, "stale held generation")
    await checkBalance("中断任务预占", 59953, 20, 27)
    await db.query("UPDATE geo_premium_site_builder_jobs SET updated_at=now()-interval '5 minutes' WHERE request_key=$1", [staleRequest.requestId])
    const { recoverStaleSiteBuilds } = await import("../../src/lib/premium-site/builder")
    await recoverStaleSiteBuilds()
    await checkBalance("过期任务恢复返还", 59973, 0, 27)
    rmSync("hold-builder")
    const recovered = await stalePending
    assert.equal(recovered.jobs.find(j => j.requestId === staleRequest.requestId)!.receipt.status, "released")
    assert.equal((await view()).draft!.version, 3)
    await recoverStaleSiteBuilds()
    await checkBalance("过期任务重复恢复与晚到结果", 59973, 0, 27)
    pass("中断任务过期回收只退款1次，晚到成功结果未复扣或覆盖草稿")

    const lowBefore = await api("/api/credits", undefined, [200], "funded")
    const lowOperationCount = (await db.query("SELECT count(*)::int AS n FROM geo_premium_operations WHERE owner_user_id=$1 AND client_id=$2", [funded.id, lowBrand])).rows[0].n
    await work({ action: "builderGenerate", requestId: randomUUID(), version: 0 }, [402], lowBrand, "funded")
    assert.deepEqual(await api("/api/credits", undefined, [200], "funded"), lowBefore)
    assert.equal((await db.query("SELECT count(*)::int AS n FROM geo_premium_operations WHERE owner_user_id=$1 AND client_id=$2", [funded.id, lowBrand])).rows[0].n, lowOperationCount)
    pass("高级算力仅10分时整站返回402；普通余额60000未被兜底扣取")

    await approve(brand, [], "owner", true)
    await work({ action: "builderPublish", version: 3, liveRevision: published.liveRevision }, [409])
    const withdrawn = await publicPage(siteId)
    assert.ok(!withdrawn.html.includes(fact) && !withdrawn.html.includes(layout.intro))
    await approve(brand, [importedAsset.id], "owner", true)
    await mutateWorkspaceClientLatest({ userId: owner.id, clientId: brand, mutate: current => ({ patch: { knowledgeBase: { ...current.knowledgeBase!,
      assets: current.knowledgeBase!.assets.map(a => a.id === importedAsset.id ? { ...a, content: "已更新的资料版本，应重新授权。" } : a) } } }) })
    await work({ action: "builderPublish", version: 3, liveRevision: published.liveRevision }, [409])
    assert.ok(!(await publicPage(siteId)).html.includes(fact))
    await checkBalance("撤回与资料更新阻断公开", 59973, 0, 27)
    pass("撤回公开授权与资料版本更新均阻断旧草稿发布，旧公开正文不再曝光")

    const readyViews = await Promise.all(Array.from({ length: 4 }, () => work({ action: "builderPrepare" }, [200], autoBrand)))
    const ready = readyViews[0]
    assert.ok(readyViews.every(item => item.config.siteId === ready.config.siteId && item.config.revision === ready.config.revision))
    assert.equal(ready.config.contact, "https://official.fixture.invalid")
    assert.deepEqual(ready.config.approvedSources, [])
    assert.deepEqual(ready.sources.map(item => item.assetId), ["auto-public"])
    assert.equal(ready.preparation?.hasOfficialStrategy, true)
    assert.equal(ready.preparation?.thirdPartyCount, 1)
    assert.equal(ready.preparation?.cityCount, 1)
    await checkBalance("自动取材四次并发幂等免费", 60000, 0, 0, autoBrand)
    const autoRequest = { action: "builderGenerate", requestId: randomUUID(), version: 0, brief: "fixture-oneclick-prose",
      features: { cities: true, chat: true, news: true, newsAdmin: true, thirdParty: true } }
    const built = await work(autoRequest, [200], autoBrand)
    assert.equal(built.jobs[0].status, "succeeded")
    assert.equal(built.draft?.layout.pages?.length, 6)
    assert.equal(built.draft?.sources.length, 1)
    assert.equal((await publicPage(ready.config.siteId!)).status, 404)
    await work(autoRequest, [200], autoBrand)
    await checkBalance("自动网站六页一次扣20分", 59980, 0, 20, autoBrand)
    await work({ action: "builderPublish", version: built.draft!.version, liveRevision: 0 }, [200], autoBrand)
    const { loadOpenSite } = await import("../../src/lib/premium-public/sites")
    const open = await loadOpenSite(ready.config.siteId!)
    assert.ok(open)
    assert.equal(open.site.approvedSources.length, 0)
    assert.ok(!open.allowed.has("auto-public") && !open.allowed.has("auto-private") && !open.allowed.has("auto-boundary"))
    const replies = open.retrieve("探针规格校准卡")
    assert.ok(replies.length && replies.every(item => item.assetId.startsWith("website_")))
    assert.ok(!JSON.stringify([...open.allowed.values()]).includes(secret))
    assert.ok(!JSON.stringify([...open.allowed.values()]).includes("SITE_BUILDER_BOUNDARY_SENTINEL"))
    const autoHtml = await publicPage(ready.config.siteId!)
    assert.equal(autoHtml.status, 200)
    assert.ok(autoHtml.html.includes(fact) && !autoHtml.html.includes(secret) && !autoHtml.html.includes("SITE_BUILDER_BOUNDARY_SENTINEL"))
    await approve(autoBrand, [], "owner", true)
    assert.ok(!(await publicPage(ready.config.siteId!)).html.includes(fact))
    await work({ action: "builderPrepare" }, [200], autoBrand)
    assert.ok(!(await publicPage(ready.config.siteId!)).html.includes(fact), "Preparing new materials must not republish withdrawn website copy")
    assert.equal((await loadOpenSite(ready.config.siteId!))?.retrieve("探针规格校准卡").length, 0)
    pass("自动取材并发幂等、策略自动读取、基础与可选六页、草稿不公开、发布后问答只读网站成文且原KB未获公开授权")
    pass("公开来源撤回后重新自动取材保持草稿状态，旧正文与网站问答不自动恢复公开")
  }

  if (teamTests && teamFixture && !process.argv.includes("--discover") && !process.argv.includes("--browser-only")) {
    await teamTests.runTeamSite({ fixture: teamFixture, api, db, origin, evidence, calls, pass })
  }

  if (!process.argv.includes("--api-only")) {
    writeFileSync("builder-input.json", JSON.stringify({ origin, evidence, password, email: owner.email, cookies, brand: { id: uiBrand, name: "晴堤探针" }, otherBrand,
      fact: uiFact, material: "企业资料\n资料条目（企业产品简介）：" + uiFact + "\n资料条目（内部备注）：" + secret + "\n", privateSentinel: secret }))
    const browser = spawn("python3", ["scripts/test-premium-site-builder/browser.py", "builder-input.json", ...(process.argv.includes("--discover") ? ["--discover"] : [])], { stdio: "inherit", env: process.env })
    const [code] = await once(browser, "exit")
    assert.equal(code, 0, "Site builder browser acceptance failed; inspect evidence")
    if (!process.argv.includes("--discover")) await checkBalance("浏览器完整流程2+20+5，编辑发布免费", 59973, 0, 27, uiBrand)
    if (teamTests && teamFixture) await teamTests.runTeamSiteBrowser({ fixture: teamFixture, origin, evidence, cookies, password, pass })
  }
  if (teamTests && teamFixture) await teamTests.verifyTeamSiteLedger(teamFixture, db, evidence)
  assert.deepEqual(await listCreditLedgerForUser(owner.id), ordinary.owner)
  assert.deepEqual(await listCreditLedgerForUser(funded.id), ordinary.funded)
  assert.ok(!JSON.stringify(calls().filter(c => c.stage === "builder")).includes(secret), "Builder provider received unapproved private material")
  assert.ok(!existsSync("blocked-remote.jsonl"), "Unexpected external network attempt")
  const ledger = (await db.query("SELECT client_id,action,credits,status,request_id,result FROM geo_premium_operations WHERE owner_user_id=$1 ORDER BY created_at,id", [owner.id])).rows
  if (!process.argv.includes("--discover") && !process.argv.includes("--browser-only")) {
    const main = ledger.filter(row => row.client_id === brand)
    assert.deepEqual(main.map(row => [row.credits, row.status]), [[2, "settled"], [20, "settled"], [5, "settled"], [20, "released"], [20, "released"], [20, "released"], [5, "released"], [20, "released"]])
  }
  writeFileSync(path.join(evidence, "acceptance.json"), JSON.stringify({ fixture: "isolated production build + BullMQ worker + local PostgreSQL/Redis; offline model; no customer/DNS/HTTPS operations", passed, checkpoints, ledger,
    ordinary: { owner: 0, funded: 60000, ledgerUnchanged: true },
    providerCounts: { extract: calls().filter(c => c.stage === "extract").length, builder: calls().filter(c => c.stage === "builder").length },
    providerCalls: calls().map(c => ({ stage: c.stage, input: c.input })) }, null, 2))
  console.log("Site builder acceptance evidence:", evidence)
} catch (error) {
  writeFileSync(path.join(evidence, "failure.txt"), error instanceof Error ? error.stack || error.message : String(error))
  console.error(error); process.exitCode = 1
} finally {
  if (existsSync("hold-builder")) rmSync("hold-builder")
  for (const file of ["provider-calls.jsonl", "fixture-next.log", "blocked-remote.jsonl"]) if (existsSync(file)) copyFileSync(file, path.join(evidence, file))
  await stopNext(); await db.end(); process.exit(process.exitCode || 0)
}
