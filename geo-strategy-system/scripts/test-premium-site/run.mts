// Run: bash scripts/test-premium-journey.sh --site
import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { once } from "node:events"
import { closeSync, existsSync, openSync, readFileSync, readdirSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import path from "node:path"
import { homedir } from "node:os"
import { setTimeout as delay } from "node:timers/promises"
import { randomUUID } from "node:crypto"
import { chromium } from "playwright"
import type { SiteArticle, SiteLayout } from "../../src/lib/premium-site/types"

assert.match(path.basename(process.cwd()), /^geo-premium-journey\./)
const url = new URL(process.env.DATABASE_URL!)
assert.equal(url.hostname, "127.0.0.1")
assert.equal(url.pathname, "/geo_premium_journey")
assert.equal(new URL(process.env.REDIS_URL!).hostname, "127.0.0.1")
assert.ok(!existsSync(".env.local") && !existsSync(".data"))
assert.equal(process.env.DASHSCOPE_API_KEY, "fixture-only")
const evidence = process.env.PREMIUM_FIXTURE_EVIDENCE!
const { createUser, createSession } = await import("../../src/lib/auth")
const { createWorkspaceClient } = await import("../../src/lib/workspace-store")
const { activatePremiumSubscription, getPremiumSubscription } = await import("../../src/lib/premium/store")
const { paymentStorePool } = await import("../../src/lib/payment-store")
const { buildBackgroundSystemOutputRecord } = await import("../../src/lib/system-output/builders")
const { saveSystemOutputRecord } = await import("../../src/lib/system-output/store")
const { runDueSiteWork, generateSiteArticle } = await import("../../src/lib/premium-site/articles")
const { recordPremiumLead, recordPremiumVisit } = await import("../../src/lib/premium-site/leads")
const db = paymentStorePool(),
  brand = "same-brand-id",
  passed: string[] = []
const pass = (name: string) => {
  passed.push(name)
  console.log("PASS", name)
}
const port = createServer().listen(0, "127.0.0.1")
await once(port, "listening")
const address = port.address()
assert.ok(address && typeof address === "object")
await new Promise<void>((r) => port.close(() => r()))
const origin = "http://127.0.0.1:" + address.port,
  manage = "/api/account/premium/" + brand + "/site"
const log = openSync("fixture-next.log", "a")
const next = spawn(
  process.execPath,
  ["node_modules/next/dist/bin/next", "dev", "--webpack", "-H", "127.0.0.1", "-p", String(address.port)],
  {
    detached: true,
    stdio: ["ignore", log, log],
    env: {
      ...process.env,
      NODE_ENV: "development",
      NODE_OPTIONS: "--require " + JSON.stringify(path.resolve("scripts/test-premium-site/provider.cjs")),
    },
  },
)
closeSync(log)
async function until(check: () => Promise<boolean>) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return
    await delay(200)
  }
  throw new Error("Timed out waiting for site fixture")
}
async function api(route: string, cookie = "", body?: unknown, statuses = [200], method?: string) {
  const response = await fetch(origin + route, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    redirect: "manual",
    headers: { origin, cookie, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const raw = await response.text()
  assert.ok(
    statuses.includes(response.status),
    `${route}: expected ${statuses}, got ${response.status} ${raw.slice(0, 350)}`,
  )
  return JSON.parse(raw)
}
async function pageText(pathname: string) {
  const res = await fetch(origin + pathname, { redirect: "manual", headers: { "User-Agent": "Googlebot" } })
  return { status: res.status, html: await res.text() }
}
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
let worker: ChildProcess | undefined
try {
  await until(async () => {
    try {
      return (await fetch(origin + "/api/desktop/health")).ok
    } catch {
      return false
    }
  })
  const fact = "隔离试验品牌甲的探针交付材料说明，外壳厚度为七毫米。",
    secret = "SITE_PRIVATE_SENTINEL"
  async function customer(name: string) {
    const u = await createUser({ email: name + "@fixture.invalid", password: "IsolatedSite3!" })
    const scope = { ownerUserId: u.id, clientId: brand }
    const ownFact = name === "alpha" ? fact : "仅供品牌乙公开的资料"
    await createWorkspaceClient(u.id, {
      id: brand,
      name,
      ourBrand: name,
      knowledgeBase: {
        assets: [
          {
            id: "source",
            title: "探针产品说明",
            content: ownFact,
            kind: "product",
            status: "verified",
            evidenceLevel: "primary",
          },
          {
            id: "secret",
            title: "内部备忘",
            content: secret,
            kind: "product",
            status: "verified",
            evidenceLevel: "primary",
          },
        ],
      },
    })
    await activatePremiumSubscription({
      scope,
      termsVersion: "signed-9300",
      paidCents: 930000,
      contractRef: "site-contract-" + name,
      paymentReference: "site-bank-" + name,
      verifiedByUserId: "fixture-admin",
    })
    const cookie = "geo_session=" + (await createSession(u.id)).cookieValue
    const settings = "/api/premium-public/manage/" + brand
    const initial = await api(settings, cookie)
    const src = initial.sources.find((s: { assetId: string }) => s.assetId === "source")
    const config = {
      displayName: "隔离官网" + name,
      contact: name + "@fixture.invalid",
      approvedSources: [{ assetId: src.assetId, version: src.version }],
      enabled: true,
      revision: 0,
    }
    const saved = await api(settings, cookie, config, [200], "PUT")
    return {
      scope,
      cookie,
      siteId: saved.config.siteId as string,
      settings,
      config: { ...config, revision: saved.config.revision },
    }
  }
  const a = await customer("alpha"),
    b = await customer("beta")
  const site = "/premium-public/" + a.siteId,
    articleUrl = (id: string) => site + "/articles/" + id
  const work = (input: unknown, statuses = [200], cookie = a.cookie) => api(manage, cookie, input, statuses)
  const view = () => api(manage, a.cookie)
  const row = async (id: string): Promise<SiteArticle> => {
    const found = (await view()).articles.find((x: SiteArticle) => x.id === id)
    assert.ok(found)
    return found
  }
  const articleAction = (action: string, id: string, version = 1, statuses = [200]) =>
    work({ action, articleId: id, version }, statuses)
  const receipt = async () => {
    const sub = await getPremiumSubscription(a.scope)
    return sub!.balances.credits
  }
  await api(manage, "", undefined, [401])
  const before = await view(),
    layout: SiteLayout = structuredClone(before.layout)
  layout.theme = "catalog"
  layout.products = "订购前可查看试验产品清单"
  layout.intro = "试验首页说明"
  layout.salesLabel = "预约销售跟进"
  layout.nav.find((n) => n.key === "products")!.label = "供货目录"
  layout.nav.find((n) => n.key === "cases")!.visible = false
  await work({ action: "layout", revision: 0, layout })
  await work({ action: "layout", revision: 0, layout }, [409])
  const home = await pageText(site)
  assert.equal(home.status, 200)
  assert.ok(home.html.includes("供货目录") && home.html.includes("试验首页说明"))
  assert.ok(!home.html.includes(secret))
  pass("品牌主账号可配置导航、版式、销售按钮；旧版式请求被拒")

  const original = {
    action: "original",
    requestId: randomUUID(),
    title: "试验采购说明",
    body: "试验采购只接受指定规格的确认单。",
  }
  const id = (await work(original)).id as string
  assert.equal((await work(original)).id, id)
  await work({ ...original, title: "另一标题" }, [409])
  await work({ ...original, requestId: randomUUID() }, [409])
  await articleAction("publish", id, 1, [409])
  assert.equal((await pageText(articleUrl(id))).status, 404)
  await work({ action: "approve", articleId: id, version: 1 }, [404], b.cookie)
  await articleAction("approve", id)
  await work({
    action: "edit",
    articleId: id,
    version: 1,
    title: original.title,
    body: original.body + "更新版。",
  })
  await articleAction("publish", id, 1, [409])
  await articleAction("publish", id, 2, [409])
  await articleAction("approve", id, 2)
  await Promise.all(Array.from({ length: 6 }, () => articleAction("publish", id, 2)))
  assert.equal((await view()).metrics.published, 1)
  assert.equal((await receipt()).spent, 0)
  assert.ok((await pageText(articleUrl(id))).html.includes("更新版"))
  assert.ok((await pageText(site + "/sitemap.xml")).html.includes(articleUrl(id)))
  await articleAction("withdraw", id, 2)
  assert.equal((await pageText(articleUrl(id))).status, 404)
  await articleAction("approve", id, 2)
  await articleAction("publish", id, 2)
  assert.equal((await view()).metrics.published, 1)
  pass("原稿免费，按正文和请求去重；版本重审、并发发布、撤回、恢复与跨品牌隔离")
  const now = new Date().toISOString()
  const saved = await saveSystemOutputRecord(
    a.scope.ownerUserId,
    buildBackgroundSystemOutputRecord({
      ownerUserId: a.scope.ownerUserId,
      actorUserId: a.scope.ownerUserId,
      taskId: randomUUID(),
      clientId: brand,
      clientName: "测试品牌",
      kind: "articleGeneration",
      request: {},
      result: {
        article: "复用工作台的已保存正文。",
        lineage: { methodologyTrace: { knowledgeAssetIds: ["source"] } },
      },
      createdAt: now,
      completedAt: now,
    }),
  )
  const imported = { action: "import", requestId: randomUUID(), outputId: saved.record.id }
  await work(imported, [404], b.cookie)
  const importedId = (await work(imported)).id
  assert.equal((await row(importedId)).body, "复用工作台的已保存正文。")
  assert.equal((await receipt()).spent, 0)
  const privateDraft = await saveSystemOutputRecord(
    a.scope.ownerUserId,
    buildBackgroundSystemOutputRecord({
      ownerUserId: a.scope.ownerUserId,
      actorUserId: a.scope.ownerUserId,
      taskId: randomUUID(),
      clientId: brand,
      clientName: "测试品牌",
      kind: "articleGeneration",
      request: {},
      result: {
        article: "依赖内部知识的工作台稿。",
        lineage: { methodologyTrace: { knowledgeAssetIds: ["secret"] } },
      },
      createdAt: now,
      completedAt: now,
    }),
  )
  await work({ action: "import", requestId: randomUUID(), outputId: privateDraft.record.id }, [409])
  pass("本品牌工作台成稿可导入复用，其他品牌或未授权资料的成稿读取失败")

  let executable = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
  if (!executable && process.platform === "darwin" && !existsSync(chromium.executablePath())) {
    const cache = path.join(homedir(), "Library/Caches/ms-playwright")
    if (existsSync(cache))
      executable = readdirSync(cache)
        .filter((d) => /^chromium_headless_shell-\d+$/.test(d))
        .sort((a, b) => Number(b.split("-").pop()) - Number(a.split("-").pop()))
        .map((d) =>
          path.join(
            cache,
            d,
            "chrome-headless-shell-mac-" + (process.arch === "arm64" ? "arm64" : "x64"),
            "chrome-headless-shell",
          ),
        )
        .find((p) => existsSync(p))
  }
  browser = await chromium.launch({ executablePath: executable || undefined })
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  page.on("pageerror", (error) => console.error("Browser page error:", error.message))
  const opened = page.waitForResponse(
    (r) => r.url() === origin + "/api/premium-public/sites/" + a.siteId && r.request().method() === "GET",
  )
  await page.goto(origin + articleUrl(id), { waitUntil: "networkidle" })
  await opened
  const homeReady = page.waitForResponse(
    (r) => r.url() === origin + "/api/premium-public/sites/" + a.siteId && r.request().method() === "GET",
  )
  await page.getByRole("link", { name: "咨询企业客服" }).click()
  await homeReady
  await page.waitForLoadState("networkidle")
  await page.getByLabel("你想了解什么？").fill("探针外壳厚度？")
  await page.getByRole("button", { name: "提交问题" }).click()
  await page.getByText(fact, { exact: true }).waitFor()
  await page.locator("#sales > summary").click()
  await page.getByLabel("联系方式", { exact: true }).fill("fixture@invalid.test")
  await page.getByLabel("想咨询的产品或服务").fill("请跟进试验采购")
  await page.getByRole("checkbox").check()
  await page.getByRole("button", { name: "提交联系信息" }).click()
  await page.getByText("已收到，工作人员会按你留下的联系方式跟进。").waitFor()
  const visitor = (await page.context().cookies()).find((c) => c.name === "geo_public_visitor")
  assert.ok(visitor)
  const leadsEndpoint = "/api/premium-public/sites/" + a.siteId + "/leads"
  await api(leadsEndpoint, visitor.name + "=" + visitor.value, {
    contact: "fixture@invalid.test",
    message: "补充说明",
    consent: true,
  })
  await api(leadsEndpoint, visitor.name + "=" + visitor.value, { contact: "fixture", consent: false }, [400])
  await api(
    "/api/premium-public/sites/" + b.siteId + "/leads",
    visitor.name + "=" + visitor.value,
    { contact: "fixture", consent: true },
    [401],
  )
  const stats = (await view()).metrics,
    [lead] = (await view()).leads
  assert.deepEqual([stats.visitors, stats.inquiries, stats.leads], [1, 1, 1])
  assert.equal(lead.entry, "官网文章/" + id)
  assert.equal(lead.inquiry, true)
  await work({ action: "leadStage", id: lead.id, stage: "following" })
  await work({ action: "leadStage", id: lead.id, stage: "closed" }, [404], b.cookie)
  assert.equal((await view()).leads[0].stage, "following")
  await work({ action: "leadStage", id: lead.id, stage: "closed" })
  assert.equal((await view()).leads[0].stage, "closed")
  assert.equal((await api(manage, b.cookie)).metrics.leads, 0)
  assert.equal((await receipt()).spent, 1)
  const card = {
    scope: a.scope,
    source: "card" as const,
    sourceId: "fixture-card",
    visitorKey: "fixture-card-visitor",
    entry: "样例员工名片",
  }
  await recordPremiumVisit({ ...card, event: "material" })
  await recordPremiumLead({ ...card, contact: "fixture-card-contact" })
  await recordPremiumLead({ ...card, contact: "fixture-card-contact" })
  assert.equal((await view()).metrics.leads, 2)
  assert.equal((await view()).leads[0].source, "card")
  assert.equal((await view()).leads[0].material, true)
  await page.screenshot({ path: path.join(evidence, "visitor-mobile.png"), fullPage: true })
  const operator = await browser.newPage()
  await operator
    .context()
    .addCookies([{ name: "geo_session", value: a.cookie.slice("geo_session=".length), url: origin }])
  await operator.goto(origin + "/account/premium/" + brand + "/site?tab=leads", { waitUntil: "networkidle" })
  await operator.getByRole("heading", { name: "客户线索", exact: true }).waitFor()
  await operator.getByText("fixture@invalid.test", { exact: true }).waitFor()
  await operator.screenshot({ path: path.join(evidence, "site-workbench.png"), fullPage: true })
  await browser.close()
  browser = undefined
  pass("真实浏览器从文章咨询再留资，重复提交只生成一条；授权跟进、名片来源与普通浏览分开统计")

  const ai = (topic: string, key: string = randomUUID(), statuses = [200]) =>
    work({ action: "generate", topic, requestId: key }, statuses)
  const failed = (await ai("探针中断样例")).id
  assert.equal((await row(failed)).status, "failed")
  assert.equal((await receipt()).held, 0)
  assert.equal((await view()).metrics.generated, 0)
  const replay = randomUUID(),
    firsts = await Promise.all(Array.from({ length: 8 }, () => ai("探针选型第一问", replay)))
  const first = firsts[0].id as string
  assert.equal(new Set(firsts.map((r) => r.id)).size, 1)
  await ai("探针不同问题", replay, [409])
  await ai("探针选型第一问", randomUUID(), [409])
  const attempts = await Promise.all(
    Array.from({ length: 5 }, (_, i) => ai("探针补充选题" + i, randomUUID(), [200, 429])),
  )
  const ids = [first, ...attempts.filter((r) => r.id).map((r) => r.id as string)]
  assert.equal(ids.length, 5)
  assert.equal((await receipt()).spent, 26)
  assert.equal((await receipt()).held, 0)
  assert.equal((await view()).metrics.generated, 5)
  assert.equal(
    readFileSync("site-provider.jsonl", "utf8")
      .split("\n")
      .filter((l) => l.includes("探针选型第一问")).length,
    1,
  )
  assert.ok(!readFileSync("site-provider.jsonl", "utf8").includes(secret))
  for (const articleId of ids) await articleAction("approve", articleId)
  await Promise.all(ids.map((articleId) => articleAction("publish", articleId)))
  const current = await view()
  const queued = current.articles.filter((x: SiteArticle) => ids.includes(x.id) && x.scheduledOn)
  assert.equal(queued.length, 1)
  assert.deepEqual(
    [current.metrics.generated, current.metrics.published, current.metrics.uniqueArticles],
    [5, 5, 6],
  )
  await db.query("UPDATE geo_premium_site_slots SET business_date=business_date-1 WHERE site_id=$1", [
    a.siteId,
  ])
  await db.query("UPDATE geo_premium_site_articles SET scheduled_on=scheduled_on-1 WHERE id=$1", [
    queued[0].id,
  ])
  const workerLog = openSync(path.join(evidence, "worker.log"), "a")
  worker = spawn(
    process.execPath,
    ["--conditions=react-server", "--import", "tsx", "src/worker/task-worker.ts"],
    {
      detached: true,
      stdio: ["ignore", workerLog, workerLog],
      env: {
        ...process.env,
        NODE_ENV: "production",
        PORT: String(address.port),
        GEO_INTERNAL_BASE_URL: origin,
        TASK_QUEUE_BACKEND: "bullmq",
        AI_CREDENTIAL_HEALTH_MONITOR_ENABLED: "false",
        NODE_OPTIONS: "--require " + JSON.stringify(path.resolve("scripts/test-premium-site/provider.cjs")),
      },
    },
  )
  closeSync(workerLog)
  await until(async () => (await row(queued[0].id)).status === "published")
  const tomorrow = await view()
  assert.deepEqual([tomorrow.metrics.generated, tomorrow.metrics.published], [0, 1])
  assert.equal((await row(queued[0].id)).status, "published")
  assert.equal((await receipt()).spent, 26)
  pass("8 个相同请求只生成 1 次，6 个选题竞争 5 个生成位，真实 worker 将满额排期在次日履行")

  const cross = ai("探针跨午夜生成")
  await until(
    async () =>
      existsSync("site-provider.jsonl") &&
      readFileSync("site-provider.jsonl", "utf8").includes("探针跨午夜生成"),
  )
  const {
    rows: [pending],
  } = await db.query("SELECT id FROM geo_premium_site_articles WHERE site_id=$1 AND title='探针跨午夜生成'", [
    a.siteId,
  ])
  assert.ok(pending)
  await db.query("UPDATE geo_premium_site_slots SET business_date=business_date-2 WHERE article_id=$1", [
    pending.id,
  ])
  await db.query(
    "UPDATE geo_premium_site_slots SET business_date=business_date+1 WHERE stage='generate' AND site_id=$1 AND article_id=ANY($2::uuid[])",
    [a.siteId, ids],
  )
  await writeFile("site-resume", "ok")
  const crossId = (await cross).id
  assert.equal((await row(crossId)).status, "deferred")
  assert.equal((await row(crossId)).body, "")
  assert.equal((await receipt()).held, 5)
  assert.equal((await receipt()).spent, 26)
  await db.query(
    "UPDATE geo_premium_site_slots SET business_date=business_date-1 WHERE stage='generate' AND site_id=$1",
    [a.siteId],
  )
  await db.query("UPDATE geo_premium_site_articles SET scheduled_on=scheduled_on-1 WHERE id=$1", [crossId])
  await runDueSiteWork()
  assert.equal((await row(crossId)).status, "draft")
  assert.equal((await receipt()).held, 0)
  assert.equal((await receipt()).spent, 31)
  assert.equal(
    readFileSync("site-provider.jsonl", "utf8")
      .split("\n")
      .filter((l) => l.includes("探针跨午夜生成")).length,
    1,
  )
  pass("运行跨北京时间午夜时重新核位，跨日满额保存私有成稿，恢复时无需再次调用模型")
  const stale = ai("探针租约中断")
  await until(async () => readFileSync("site-provider.jsonl", "utf8").includes("探针租约中断"))
  const {
    rows: [interrupted],
  } = await db.query(
    "UPDATE geo_premium_site_articles SET updated_at=now()-interval '6 minutes' WHERE site_id=$1 AND title='探针租约中断' RETURNING id",
    [a.siteId],
  )
  assert.ok(interrupted)
  await runDueSiteWork()
  assert.equal((await row(interrupted.id)).status, "failed")
  assert.equal((await receipt()).held, 0)
  assert.equal((await receipt()).spent, 31)
  await writeFile("site-late-resume", "ok")
  assert.equal((await stale).id, interrupted.id)
  assert.equal((await row(interrupted.id)).status, "failed")
  assert.equal((await row(interrupted.id)).body, "")
  assert.equal((await receipt()).spent, 31)
  pass("中断生成的预占回收后，迟到的模型响应保持终态，避免重复扣分或再次占位")
  const publishedId = ids[0]
  await articleAction("approve", importedId)
  await articleAction("publish", importedId)
  assert.equal((await pageText(articleUrl(importedId))).status, 200)
  assert.equal((await pageText(articleUrl(publishedId))).status, 200)
  const revoked = await api(a.settings, a.cookie, { ...a.config, approvedSources: [] }, [200], "PUT")
  assert.equal((await pageText(articleUrl(publishedId))).status, 404)
  assert.equal((await pageText(articleUrl(importedId))).status, 404)
  assert.ok(!(await pageText(site + "/sitemap.xml")).html.includes(publishedId))
  const disabled = await api(
    a.settings,
    a.cookie,
    { ...a.config, revision: revoked.config.revision, enabled: false },
    [200],
    "PUT",
  )
  assert.equal(disabled.config.enabled, false)
  assert.equal((await pageText(site)).status, 404)
  await ai("探针暂停后再生成", randomUUID(), [409])
  pass("撤回资料版本即时下线所依赖的公开稿和 sitemap 链接，站点停用阻止生成与访客访问")
  for (const expired of [false, true]) {
    const fixture = await customer(expired ? "expired-deferred" : "paused-deferred")
    const originalSub = (await getPremiumSubscription(fixture.scope))!
    const generator = async (topic: string) => ({ title: topic, body: (topic + "探针企业说明。").repeat(80) })
    const completed: string[] = []
    for (let i = 0; i < 5; i++) {
      completed.push(
        await generateSiteArticle(
          fixture.scope,
          { topic: "探针选题" + i, requestId: randomUUID() },
          generator,
        ),
      )
    }
    await db.query("UPDATE geo_premium_site_slots SET business_date=business_date-1 WHERE site_id=$1", [
      fixture.siteId,
    ])
    const delayed = await generateSiteArticle(
      fixture.scope,
      { topic: "探针跨日待交付", requestId: randomUUID() },
      async (topic) => {
        await db.query(
          "UPDATE geo_premium_site_slots SET business_date=business_date-2 WHERE site_id=$1 AND NOT(article_id=ANY($2::uuid[]))",
          [fixture.siteId, completed],
        )
        await db.query(
          "UPDATE geo_premium_site_slots SET business_date=business_date+1 WHERE site_id=$1 AND article_id=ANY($2::uuid[])",
          [fixture.siteId, completed],
        )
        return generator(topic)
      },
    )
    assert.equal((await getPremiumSubscription(fixture.scope))!.balances.credits.held, 5)
    await api(fixture.settings, fixture.cookie, { ...fixture.config, enabled: false }, [200], "PUT")
    if (expired) {
      await db.query(
        `UPDATE geo_premium_subscriptions SET terms_version='signed-supplement',
        started_at=now()-interval '2 days',expires_at=now()-interval '1 day' WHERE id=$1`,
        [originalSub.id],
      )
      await activatePremiumSubscription({
        scope: fixture.scope,
        termsVersion: "signed-9300",
        paidCents: 930000,
        contractRef: "renewed-deferred",
        paymentReference: "renewed-deferred",
        verifiedByUserId: "fixture-admin",
      })
    }
    await db.query("UPDATE geo_premium_site_articles SET scheduled_on=scheduled_on-1 WHERE id=$1", [delayed])
    for (let i = 0; i < 3; i++) await runDueSiteWork()
    const {
      rows: [oldBalance],
    } = await db.query(
      "SELECT held,spent FROM geo_premium_balances WHERE subscription_id=$1 AND resource='credits'",
      [originalSub.id],
    )
    assert.deepEqual(oldBalance, { held: 0, spent: 25 })
    const {
      rows: [article],
    } = await db.query("SELECT status,body FROM geo_premium_site_articles WHERE id=$1", [delayed])
    assert.deepEqual(article, { status: "failed", body: "" })
    const latest = (await getPremiumSubscription(fixture.scope))!.balances.credits
    assert.equal(latest.available, expired ? 60000 : 59975)
    assert.equal(latest.held, 0)
    assert.equal(latest.spent, expired ? 0 : 25)
  }
  pass("停站后到期的私有成稿回收5分预占，旧订阅过期并续期后仍只退款原账期，多次扫描账务一致")
  await writeFile(
    path.join(evidence, "result.json"),
    JSON.stringify(
      { passed, metrics: (await view()).metrics, balance: await receipt(), fixture: "offline only" },
      null,
      2,
    ),
  )
  console.log("Evidence", evidence)
} finally {
  await browser?.close()
  if (worker?.pid && worker.exitCode === null) {
    const stopped = once(worker, "exit")
    process.kill(-worker.pid, "SIGTERM")
    const force = setTimeout(() => {
      try {
        process.kill(-worker!.pid!, "SIGKILL")
      } catch {
        /* Worker already exited. */
      }
    }, 5000)
    try {
      await stopped
    } finally {
      clearTimeout(force)
    }
  }
  if (next.pid && next.exitCode === null) {
    const stopped = once(next, "exit")
    process.kill(-next.pid, "SIGTERM")
    const force = setTimeout(() => {
      try {
        process.kill(-next.pid!, "SIGKILL")
      } catch {}
    }, 5000)
    try {
      await stopped
    } finally {
      clearTimeout(force)
    }
  }
  await db.end()
}
process.exit(0)
