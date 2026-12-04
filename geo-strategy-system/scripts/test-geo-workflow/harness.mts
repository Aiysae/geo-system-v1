import { seedPenetrationSearchAccount } from "../fixtures/penetration-search-account.mjs"
import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { closeSync, existsSync, openSync } from "node:fs"
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { createServer } from "node:net"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { Pool } from "pg"

const require = createRequire(import.meta.url)
export const evidence = process.env.GEO_WORKFLOW_EVIDENCE!
export async function save(name: string, data: unknown) {
  await writeFile(path.join(evidence, name + ".json"), JSON.stringify(data, null, 2))
}
export async function until<T>(work: () => Promise<T | null | false> | T | null | false, label: string, timeout = 120_000): Promise<T> {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = await work()
    if (value) return value
    await delay(150)
  }
  throw new Error("Timed out: " + label)
}
async function availablePort() {
  const socket = createServer()
  socket.listen(0, "127.0.0.1")
  await once(socket, "listening")
  const address = socket.address()
  assert.ok(address && typeof address !== "string")
  await new Promise<void>(resolve => socket.close(() => resolve()))
  return address.port
}

export async function startFixture() {
  assert.equal(await realpath(process.cwd()), await realpath(process.env.GEO_WORKFLOW_FIXTURE_ROOT!))
  assert.match(path.basename(process.cwd()), /^geo-workflow-20261110-run-/)
  assert.ok(!existsSync(".env") && !existsSync(".env.local") && !existsSync(".data"))
  const dbUrl = new URL(process.env.DATABASE_URL!)
  assert.equal(dbUrl.hostname, "127.0.0.1")
  assert.equal(dbUrl.pathname, "/geo_workflow_acceptance")
  assert.equal(new URL(process.env.REDIS_URL!).hostname, "127.0.0.1")
  assert.equal(process.env.DASHSCOPE_API_KEY, "fixture-only")
  assert.equal(process.env.ARK_API_KEY, "fixture-only")
  for (const key of ["OPENAI_API_KEY", "DEEPSEEK_API_KEY", "KIMI_API_KEY", "SMTP_PASSWORD", "KV_REST_API_TOKEN"])
    assert.equal(process.env[key], undefined)
  const origin = "http://127.0.0.1:" + await availablePort()
  Object.assign(process.env, { PORT: new URL(origin).port, GEO_INTERNAL_BASE_URL: origin, NEXT_PUBLIC_APP_URL: origin })
  const db = new Pool({ connectionString: dbUrl.toString(), max: 3 })
  const children = new Map<string, ChildProcess>()
  const provider = path.resolve("scripts/test-geo-workflow/provider.cjs")
  const spawnService = (name: string, args: string[], env: NodeJS.ProcessEnv = process.env) => {
    assert.ok(!children.has(name), "Service already running: " + name)
    const log = openSync(path.join(evidence, name + ".log"), "a")
    let child: ChildProcess
    try { child = spawn(process.execPath, args, { env, stdio: ["ignore", log, log] }) }
    finally { closeSync(log) }
    children.set(name, child)
    return child
  }
  const stopService = async (name: string, signal: NodeJS.Signals = "SIGTERM") => {
    const child = children.get(name)
    children.delete(name)
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, "exit")
    child.kill(signal)
    const force = setTimeout(() => child.kill("SIGKILL"), 5_000)
    try { await exited } finally { clearTimeout(force) }
  }
  async function startWeb() {
    const child = spawnService("web", ["--require", provider, "node_modules/next/dist/bin/next", "dev", "--webpack", "-H", "127.0.0.1", "-p", new URL(origin).port],
      { ...process.env, NODE_ENV: "development" })
    await until(async () => {
      assert.equal(child.exitCode, null, "Fixture web process exited")
      try { return (await fetch(origin + "/api/desktop/health", { signal: AbortSignal.timeout(15_000) })).ok }
      catch { return false }
    }, "fixture web server", 120_000)
  }
  const startWorker = () => spawnService("worker", ["--require", provider, "--conditions=react-server", "--import", "tsx", "src/worker/task-worker.ts"])
  async function api(route: string, options: { method?: string; body?: unknown; cookie?: string; statuses?: number[] } = {}) {
    const response = await fetch(origin + route, {
      method: options.method || (options.body === undefined ? "GET" : "POST"),
      redirect: "manual", signal: AbortSignal.timeout(120_000),
      headers: { origin, connection: "close", ...(options.cookie ? { cookie: options.cookie } : {}),
        ...(options.body === undefined || options.body instanceof FormData ? {} : { "content-type": "application/json" }) },
      body: options.body instanceof FormData ? options.body : options.body === undefined ? undefined : JSON.stringify(options.body),
    })
    const raw = await response.text()
    assert.ok((options.statuses || [200]).includes(response.status), route + ": HTTP " + response.status + " " + raw.slice(0, 700))
    assert.match(response.headers.get("content-type") || "", /application\/json/)
    return { data: JSON.parse(raw), status: response.status,
      cookie: response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ") }
  }
  await mkdir(process.env.LOCAL_PUBLISHER_DATA_DIR!, { recursive: true })
  const publisher = spawnService("publisher", ["integrations/local-publisher/daemon.cjs"], {
    PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, NODE_ENV: "test",
    LOCAL_PUBLISHER_DATA_DIR: process.env.LOCAL_PUBLISHER_DATA_DIR, LOCAL_PUBLISHER_SOCKET: process.env.LOCAL_PUBLISHER_SOCKET,
  })
  const { publishingService } = await import("../../src/lib/local-publishing/service")
  await until(() => {
    assert.equal(publisher.exitCode, null, "Fixture publisher process exited; inspect publisher.log")
    return publishingService().start().then(() => true).catch(() => false)
  }, "local publisher socket")
  const { Store } = require("../../integrations/local-publisher/store.cjs")
  const { DemoPlatform } = require("../../integrations/local-publisher/demo.cjs")
  const publisherStore = new Store(process.env.LOCAL_PUBLISHER_DATA_DIR)
  const demo = new DemoPlatform(process.env.LOCAL_PUBLISHER_DATA_DIR)
  const { createUser } = await import("../../src/lib/auth")
  const { closeKvConnection } = await import("../../src/lib/kv")
  const password = "WorkflowFixture42"
  const [admin, owner, ordinary, member] = await Promise.all(["operator", "owner", "ordinary", "member"].map(name =>
    createUser({ email: name + "@workflow.fixture.invalid", password })))
  // The real detection router requires a web-verified account; an environment
  // key alone intentionally does not bypass that gate. Only this empty fixture
  // database receives the synthetic account, whose HTTP calls are intercepted.
  const { saveAiCredential, updateAiCredentialHealth, setAiCredentialEnabled } = await import("../../src/lib/ai-credential-store")
  const modelAccount = await saveAiCredential({ vendor: "qwen", name: "工作流模型 fixture", accountLabel: "本地固定响应",
    apiKey: "fixture-only", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode", chatPath: "/v1/chat/completions",
    enabled: false, allowedModels: ["qwen-plus"], allowedModules: ["penetration"],
    declaredCapabilities: ["chat", "native_web", "auditable_sources"],
  }, admin.id)
  await updateAiCredentialHealth(modelAccount.id, { status: "healthy",
    verifiedCapabilities: ["chat", "native_web", "auditable_sources"], verifiedWebModels: ["qwen-plus"] })
  await setAiCredentialEnabled(modelAccount.id, true, admin.id)
  await seedPenetrationSearchAccount(admin.id)
  await startWeb()
  const [adminCookie, ownCookie, ordinaryCookie, memberCookie] = await Promise.all([admin, owner, ordinary, member].map(async user =>
    (await api("/api/auth/sign-in", { body: { email: user.email, password } })).cookie))
  const scope = { ownerUserId: owner.id, clientId: "workflow-signed-probe" }
  const ordinaryScope = { ownerUserId: ordinary.id, clientId: "workflow-ordinary-probe" }
  for (const [cookie, clientId] of [[ownCookie, scope.clientId], [ordinaryCookie, ordinaryScope.clientId]]) {
    await api("/api/workspace/clients", { cookie, statuses: [201], body: { client: {
      id: clientId, name: "隔离探针", ourBrand: "隔离探针", industry: "仪器", selectedModels: ["qwen"],
      questions: [], competitors: [], knowledgeBase: { schemaVersion: 2, assets: [] },
    } } })
  }
  const { getCredits, adjustCreditsByAdmin } = await import("../../src/lib/credits")
  for (const user of [owner, ordinary]) await adjustCreditsByAdmin({
    userId: user.id, operatorUserId: admin.id, operationId: randomUUID(), delta: -await getCredits(user.id),
  })
  await api("/api/admin/premium/activations", { cookie: adminCookie, body: {
    ...scope, contractRef: "WORKFLOW-FIXTURE-CONTRACT", paymentReference: "WORKFLOW-FIXTURE-PAYMENT",
    termsVersion: "signed-9300", paidCents: 930000, confirmed: true,
  } })
  const wallet = async () => (await api("/api/account/premium/" + scope.clientId, { cookie: ownCookie })).data.subscription.balances
  assert.equal(await getCredits(owner.id), 0)
  assert.deepEqual((await wallet()).credits, { granted: 60000, available: 60000, held: 0, spent: 0, expired: 0 })
  async function loginDemo(accountId: string, ownerId = owner.id) {
    const token = "workflow-fixture-" + randomUUID()
    demo.db.prepare("INSERT INTO sessions VALUES(?,?)").run(token, accountId)
    publisherStore.saveSession(ownerId, accountId, { cookies: [{ name: "SESSION", value: token, domain: ".csdn.net", path: "/", secure: true, httpOnly: true, sameSite: "Lax", expires: -1 }], origins: [] }, { id: accountId })
  }
  const account = (await api("/api/local-publishing", { cookie: ownCookie, body: {
    action: "account.add", input: { platform: "DEMO_CSDN", label: "工作流演示账号" },
  } })).data
  await loginDemo(account.id)
  await save("fixture", { origin, scope, ordinaryScope, admin: admin.id, owner: owner.id, member: member.id, accountId: account.id,
    initialWallet: await wallet(), browserConnected: false, externalAgentConnected: false })
  async function cleanup() {
    try {
      for (const name of ["worker", "web", "publisher"]) await stopService(name)
      publisherStore.close(); demo.db.close()
      for (const file of ["workflow-provider.jsonl", "billing-provider.jsonl"])
        if (existsSync(file)) await writeFile(path.join(evidence, file), await readFile(file))
    } finally {
      await Promise.all([db.end(), closeKvConnection()])
    }
  }
  return { api, origin, db, scope, ordinaryScope, admin, owner, ordinary, member,
    adminCookie, ownCookie, ordinaryCookie, memberCookie, account, wallet, getCredits, adjustCreditsByAdmin,
    publisherStore, demo, loginDemo, startWorker, startWeb, stopService, cleanup }
}

export type Fixture = Awaited<ReturnType<typeof startFixture>>
