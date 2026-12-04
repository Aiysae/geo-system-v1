import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import { once } from "node:events"
import { closeSync, existsSync, openSync, writeSync } from "node:fs"
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { setTimeout as delay } from "node:timers/promises"


// The app never runs from the checkout: Next would auto-load its .env.local.
// Only this runner owns the two named containers. Existing services are untouched.
const assistantCatalog = process.argv.includes("--assistant-catalog")
const assistantSurface = process.argv.includes("--assistant-surface")
const assistantV2 = process.argv.includes("--assistant-v2")
const assistantV3 = process.argv.includes("--assistant-v3")
const assistantNative = process.argv.includes("--assistant-native")
const assistantBusiness = process.argv.includes("--assistant-business")
const assistant = assistantCatalog || assistantSurface || assistantNative || assistantBusiness || assistantV3 || assistantV2 || process.argv.includes("--assistant")
const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
// Keep the Unix socket below macOS's 104-byte pathname limit.
const scratch = await mkdtemp(path.join("/tmp", "geo-workflow-20261110-run-"))
const evidence = await mkdtemp(path.join(tmpdir(), "geo-workflow-20261110-evidence-"))
const prefix = "geo-workflow-20261110-" + randomUUID().slice(0, 8)
const password = randomBytes(24).toString("hex")
const ownedContainers: string[] = []
const docker = (...args: string[]) => execFileSync("docker", args, {
  encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000,
}).trim()
let child: ReturnType<typeof spawn> | undefined
let childExited = false

async function stopChild() {
  if (!child?.pid) return
  if (childExited) {
    // A failed setup can exit before its finally handler owns all children.
    // Every fixture child inherits this one disposable process group.
    try { process.kill(-child.pid, "SIGTERM") } catch { /* No remaining children. */ }
    return
  }
  const exited = once(child, "exit")
  try { process.kill(-child.pid, "SIGTERM") } catch { return }
  const force = setTimeout(() => {
    try { process.kill(-child!.pid!, "SIGKILL") } catch { /* Already gone. */ }
  }, 5_000)
  try { await exited } finally { clearTimeout(force) }
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => { void stopChild() })
}

try {
  const context = docker("context", "show")
  assert.match(docker("context", "inspect", context, "--format", "{{.Endpoints.docker.Host}}"), /^unix:\/\//,
    "The acceptance runner requires a local Docker socket")
  docker("image", "inspect", "postgres:16-alpine", "redis:7-alpine")
  const pgName = prefix + "-pg", redisName = prefix + "-redis"
  docker("run", "-d", "--rm", "--pull=never", "--name", pgName,
    "--tmpfs", "/var/lib/postgresql/data", "-p", "127.0.0.1::5432",
    "-e", "POSTGRES_USER=fixture", "-e", "POSTGRES_DB=geo_workflow_acceptance",
    "-e", "POSTGRES_PASSWORD=" + password, "postgres:16-alpine")
  ownedContainers.push(pgName)
  docker("run", "-d", "--rm", "--pull=never", "--name", redisName,
    "--tmpfs", "/data", "-p", "127.0.0.1::6379", "redis:7-alpine",
    "redis-server", "--save", "", "--appendonly", "no", "--requirepass", password)
  ownedContainers.push(redisName)
  let ready = false
  for (let attempt = 0; attempt < 100; attempt++) {
    try { docker("exec", pgName, "pg_isready", "-q", "-h", "127.0.0.1", "-U", "fixture"); ready = true; break }
    catch { await delay(100) }
  }
  assert.ok(ready, "Disposable PostgreSQL did not become ready")
  const pgAddress = docker("port", pgName, "5432/tcp")
  const redisAddress = docker("port", redisName, "6379/tcp")
  assert.match(pgAddress, /^127\.0\.0\.1:\d+$/)
  assert.match(redisAddress, /^127\.0\.0\.1:\d+$/)
  await mkdir(path.join(scratch, "scripts"))
  for (const item of ["src", "public", "integrations", "vendors", "scripts/test-geo-workflow", "scripts/test-premium-billing", "scripts/fixtures"])
    await cp(path.join(project, item), path.join(scratch, item), { recursive: true })
  for (const item of ["package.json", "tsconfig.json", "next.config.ts", "postcss.config.mjs"])
    await cp(path.join(project, item), path.join(scratch, item))
  // The clean release ref does not carry generated Next files or third-party SDKs.
  const vendorSdk = path.join(scratch, "integrations/local-publisher/vendor/platform-service.cjs")
  const useDemoFixture = !existsSync(vendorSdk)
  if (useDemoFixture)
    await cp(path.join(scratch, "scripts/test-geo-workflow/fixtures/demo-publisher-sdk.cjs"), vendorSdk)
  await symlink(path.join(project, "node_modules"), path.join(scratch, "node_modules"))
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, TMPDIR: process.env.TMPDIR || tmpdir(), TZ: "Asia/Shanghai",
    NODE_ENV: "test", NEXT_TELEMETRY_DISABLED: "1",
    ...(assistantSurface ? { AGENT_API_ENABLED: "1", AGENT_ACCESS_MIN_TIER: "all" } : {}),
    DATABASE_URL: `postgresql://fixture:${password}@${pgAddress}/geo_workflow_acceptance`, DATABASE_SSL: "false",
    KV_BACKEND: "redis", REDIS_URL: `redis://:${password}@${redisAddress}`, WORKSPACE_STORE: "postgres",
    AUTH_SECRET: password, GEO_INTERNAL_TOKEN_SECRET: password, AI_CONFIG_ENCRYPTION_KEY: password,
    ADMIN_EMAILS: "operator@workflow.fixture.invalid", DASHSCOPE_API_KEY: "fixture-only",
    ARK_API_KEY: "fixture-only", ARK_DOUBAO_ENDPOINT_ID: "ep-workflow-fixture",
    ARTICLE_AI_PLANNER_ENABLED: "false", ARTICLE_AUXILIARY_MODEL_PROVIDER: "qwen", ARTICLE_AUXILIARY_MODEL: "qwen-plus",
    TASK_QUEUE_BACKEND: "bullmq", TASK_QUEUE_NAME: prefix, TASK_QUEUE_PREFIX: prefix + ":bull",
    TASK_WORKER_LOCK_MS: "60000",
    GEO_WORKFLOW_STORE: "postgres", GEO_LOCAL_PUBLISHING: "1",
    LOCAL_PUBLISHER_DATA_DIR: path.join(scratch, "fixture-publisher"),
    LOCAL_PUBLISHER_SOCKET: path.join(scratch, "fixture-publisher", "publisher.sock"),
    KNOWLEDGE_IMPORT_FILES_DIR: path.join(scratch, "fixture-knowledge"), REPORTS_DIR: path.join(scratch, "fixture-reports"),
    ARTICLE_MEDIA_ASSETS_DIR: path.join(scratch, "fixture-images"),
    GEO_WORKFLOW_EVIDENCE: evidence, GEO_WORKFLOW_FIXTURE_ROOT: scratch,
    ...(assistant ? { PLAYWRIGHT_CHROMIUM_EXECUTABLE: process.env.QA_CHROME_PATH || path.join(project, ".data/local-publishing-browsers/chromium-1228/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing") } : {}),
  }
  await writeFile(path.join(evidence, "isolation.json"), JSON.stringify({
    startedAt: new Date().toISOString(), scratch, containers: ownedContainers,
    postgres: pgAddress, redis: redisAddress, database: "geo_workflow_acceptance",
    configSource: "explicit allowlist; no inherited account, model, DB or KV credentials; .env files never copied",
    fixtureOnly: true,
    publisherSdk: useDemoFixture ? "first-party-loopback-fixture" : "approved-local-sdk-copy",
  }, null, 2))
  console.log("Workflow acceptance evidence:", evidence)
  const log = openSync(path.join(evidence, "acceptance.log"), "a")
  try {
    const scenario = assistantCatalog ? "assistant-catalog" : assistantSurface ? "assistant-surface" : assistantNative ? "assistant-native" : assistantBusiness ? "assistant-business" : assistantV3 ? "assistant-v3" : assistantV2 ? "assistant-v2" : assistant ? "assistant" : "journey"
    child = spawn(process.execPath, ["--conditions=react-server", "--import", "tsx", `scripts/test-geo-workflow/${scenario}.mts`, ...process.argv.slice(2)], {
      cwd: scratch, env, detached: true, stdio: ["ignore", "pipe", "pipe"],
    })
    child.stdout!.on("data", chunk => { process.stdout.write(chunk); execLog(chunk) })
    child.stderr!.on("data", chunk => { process.stderr.write(chunk); execLog(chunk) })
    function execLog(chunk: Buffer) { writeSync(log, chunk) }
    const [code, signal] = await once(child, "exit")
    childExited = true
    assert.equal(code, 0, "Isolated workflow acceptance exited: " + (signal || code))
  } finally { closeSync(log) }
} finally {
  await stopChild()
  for (const name of ownedContainers.reverse()) {
    assert.ok(name.startsWith(prefix + "-"))
    try { docker("rm", "-f", "-v", name) } catch { /* --rm may already have removed it. */ }
  }
  await rm(scratch, { recursive: true, force: true })
  console.log("Retained workflow evidence:", evidence)
}
