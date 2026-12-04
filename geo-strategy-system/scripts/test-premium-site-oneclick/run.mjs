// Persistent, loopback-only acceptance environment. Never copies the source .env files.
import assert from "node:assert/strict"
import { spawn, execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { chmodSync, closeSync, copyFileSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { homedir } from "node:os"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { parseEnv } from "node:util"

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const root = path.join(repo, "tmp/site-oneclick-20261109/live")
const app = path.join(root, "app"), privateDir = path.join(root, "private")
const stateFile = path.join(privateDir, "runtime.json")
const label = "geo.demo=local-oneclick-real-site"
const baseEnv = { PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin", TMPDIR: process.env.TMPDIR || "/tmp" }
const dockerEnv = { ...baseEnv, DOCKER_CONFIG: path.join(homedir(), ".docker") }
const writePrivate = (file, value) => { writeFileSync(file, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 }); chmodSync(file, 0o600) }
const alive = pid => { if (!pid) return false; try { process.kill(pid, 0); return true } catch { return false } }
let state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : null
const docker = (...args) => execFileSync("docker", [...(state?.dockerContext ? ["--context", state.dockerContext] : []), ...args], { env: dockerEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1")
  await once(server, "listening")
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  return port
}

async function prepare() {
  mkdirSync(privateDir, { recursive: true, mode: 0o700 })
  chmodSync(privateDir, 0o700)
  mkdirSync(path.join(root, "evidence"), { recursive: true })
  if (!state) {
    const dockerContext = docker("context", "show")
    assert.match(docker("context", "inspect", dockerContext, "--format", "{{.Endpoints.docker.Host}}"), /^unix:\/\//, "A local Docker Unix socket is required")
    const port = await freePort()
    state = { mode: "LOCAL-REAL-MODEL-DEMO", repo, root, app, privateDir, createdAt: new Date().toISOString(), dockerContext,
      pgContainer: "geo-site-oneclick-live-pg", redisContainer: "geo-site-oneclick-live-redis", port, origin: `http://127.0.0.1:${port}`,
      localPassword: randomBytes(24).toString("hex"), authSecret: randomBytes(32).toString("hex") }
    writePrivate(stateFile, state)
  }
  assert.equal(state.mode, "LOCAL-REAL-MODEL-DEMO")
  assert.equal(state.repo, repo)
  assert.match(docker("context", "inspect", state.dockerContext, "--format", "{{.Endpoints.docker.Host}}"), /^unix:\/\//)
  for (const [name, args] of [
    [state.pgContainer, ["--mount", "type=volume,source=geo-site-oneclick-live-postgres-data,target=/var/lib/postgresql/data", "-p", "127.0.0.1::5432",
      "-e", "POSTGRES_DB=geo_site_oneclick_live", "-e", "POSTGRES_USER=local_demo", "-e", `POSTGRES_PASSWORD=${state.localPassword}`, "postgres:16-alpine"]],
    [state.redisContainer, ["--mount", "type=volume,source=geo-site-oneclick-live-redis-data,target=/data", "-p", "127.0.0.1::6379",
      "redis:7-alpine", "redis-server", "--appendonly", "yes", "--save", "60", "1", "--requirepass", state.localPassword]],
  ]) {
    let existing
    try { existing = JSON.parse(docker("inspect", name))[0] } catch { /* New local container. */ }
    if (existing) {
      assert.equal(existing.Config.Labels?.["geo.demo"], "local-oneclick-real-site", "Container name belongs to another environment")
      if (!existing.State.Running) docker("start", name)
    } else {
      docker("run", "--detach", "--pull=never", "--restart", "unless-stopped", "--label", label, "--name", name, ...args)
    }
  }
  state.pgPort = Number(docker("port", state.pgContainer, "5432/tcp").replace("127.0.0.1:", ""))
  state.redisPort = Number(docker("port", state.redisContainer, "6379/tcp").replace("127.0.0.1:", ""))
  assert.ok(state.pgPort && state.redisPort)
  writePrivate(stateFile, state)
  for (let attempt = 0; attempt < 60; attempt++) {
    try { docker("exec", state.pgContainer, "pg_isready", "-h", "127.0.0.1", "-U", "local_demo", "-d", "geo_site_oneclick_live"); break } catch {
      if (attempt === 59) throw new Error("Local PostgreSQL startup timed out")
      await delay(500)
    }
  }
  console.log("Local persistent PostgreSQL and Redis prepared; loopback bindings only.")
}

function serverEnv(realModel = true) {
  const key = realModel ? parseEnv(readFileSync(path.join(repo, ".env.local"), "utf8")).DASHSCOPE_API_KEY?.trim() : ""
  if (realModel) assert.ok(key && key !== "fixture-only", "DASHSCOPE_API_KEY is required in the source .env.local")
  return {
    ...baseEnv, NODE_ENV: "production", DATABASE_URL: `postgresql://local_demo:${state.localPassword}@127.0.0.1:${state.pgPort}/geo_site_oneclick_live`,
    KV_BACKEND: "redis", REDIS_URL: `redis://:${state.localPassword}@127.0.0.1:${state.redisPort}`,
    AUTH_SECRET: state.authSecret, ADMIN_EMAILS: "operator@local-real-model.invalid",
    PORT: String(state.port), PUBLIC_APP_URL: state.origin, GEO_INTERNAL_BASE_URL: state.origin,
    TASK_QUEUE_BACKEND: "bullmq", TASK_QUEUE_PREFIX: "geo:live-site", TASK_WORKER_CONCURRENCY: "1", TASK_WORKER_GENERATION_CONCURRENCY: "1",
    AI_CREDENTIAL_HEALTH_MONITOR_ENABLED: "false", AI_ACCOUNT_DAILY_DIGEST_ENABLED: "false",
    PENETRATION_AUTOMATION_ENABLED: "false", CLIENT_FEEDBACK_AUTOMATION_ENABLED: "false", ACTION_REMINDER_ENABLED: "false",
    LOCAL_PUBLISHER_SOCKET: path.join(privateDir, "absent-publisher.sock"), KNOWLEDGE_IMPORT_FILES_DIR: path.join(privateDir, "imports"),
    ARTICLE_MEDIA_ASSETS_DIR: path.join(privateDir, "article-media-assets"), ARTICLE_MEDIA_STORE: "postgres",
    NEXT_TELEMETRY_DISABLED: "1", GEO_LOW_MEMORY_BUILD: "1", GEO_SKIP_BUILD_TYPECHECK: "1",
    PREMIUM_SITE_PROVIDER: "qwen", PREMIUM_SITE_MODEL: "qwen3.7-flash-2026-07-15", GEO_EXTRACT_PROVIDER: "qwen", GEO_EXTRACT_MODEL: "qwen3.7-flash-2026-07-15",
    ...(key ? { DASHSCOPE_API_KEY: key } : {}), LIVE_SITE_PRIVATE_DIR: privateDir,
  }
}

function copyApplication() {
  mkdirSync(app, { recursive: true })
  assert.ok(!readdirSync(app).some(name => name === ".env" || name.startsWith(".env.")), "The isolated app must not contain .env files")
  for (const name of ["src", "public"]) {
    rmSync(path.join(app, name), { recursive: true, force: true })
    cpSync(path.join(repo, name), path.join(app, name), { recursive: true })
  }
  for (const name of ["package.json", "tsconfig.json", "next.config.ts", "next-env.d.ts", "postcss.config.mjs"]) copyFileSync(path.join(repo, name), path.join(app, name))
  mkdirSync(path.join(app, "scripts", "live-premium-site"), { recursive: true })
  cpSync(path.join(repo, "scripts/test-premium-site-oneclick"), path.join(app, "scripts/test-premium-site-oneclick"), { recursive: true })
  if (!existsSync(path.join(app, "node_modules"))) symlinkSync(path.join(repo, "node_modules"), path.join(app, "node_modules"), "dir")
}

function child(args, logName, env) {
  const log = openSync(path.join(privateDir, logName), "a", 0o600)
  const childProcess = spawn(process.execPath, args, { cwd: app, env, detached: true, stdio: ["ignore", log, log] })
  closeSync(log)
  return childProcess
}

async function start(realModel = true) {
  await prepare()
  assert.ok(!alive(state.nextPid) && !alive(state.workerPid), "The local demo is already running. Stop it before rebuilding.")
  const env = serverEnv(realModel)
  copyApplication()
  console.log(realModel ? "Building the isolated production app with the real low-cost Qwen configuration." : "Building the isolated local app without any model API key; no external model calls enabled.")
  const build = child([path.join(app, "node_modules/next/dist/bin/next"), "build", "--webpack"], "build.log", env)
  const [buildCode] = await once(build, "exit")
  assert.equal(buildCode, 0, "Production build failed; see private/build.log")
  const seed = child(["--conditions=react-server", "--import", "tsx", path.join(app, "scripts/test-premium-site-oneclick/seed.mts")], "seed.log", env)
  const [seedCode] = await once(seed, "exit")
  assert.equal(seedCode, 0, "Local account preparation failed; see private/seed.log")
  const next = child([path.join(app, "node_modules/next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(state.port)], "next.log", env)
  state.nextPid = next.pid
  writePrivate(stateFile, state)
  next.unref()
  for (let attempt = 0; attempt < 120; attempt++) {
    assert.ok(alive(next.pid), "Production server exited; see private/next.log")
    try { if ((await fetch(state.origin + "/api/desktop/health", { signal: AbortSignal.timeout(2000) })).ok) break } catch { /* Starting. */ }
    if (attempt === 119) throw new Error("Production server readiness timed out")
    await delay(500)
  }
  const worker = child(["--conditions=react-server", "--import", "tsx", path.join(app, "src/worker/task-worker.ts")], "worker.log", env)
  state.workerPid = worker.pid
  state.builtAt = new Date().toISOString()
  state.realModelEnabled = realModel
  writePrivate(stateFile, state)
  worker.unref()
  const check = child(["--conditions=react-server", "--import", "tsx", path.join(app, "scripts/test-premium-site-oneclick/seed.mts"), "--worker-ready"], "seed.log", env)
  const [checkCode] = await once(check, "exit")
  assert.equal(checkCode, 0, "Worker heartbeat failed; see private/worker.log")
  console.log(JSON.stringify({ origin: state.origin, root, brand: "mingkang-oneclick-local", cookieFile: path.join(privateDir, "browser.json"), build: "passed", worker: "heartbeat verified", persistence: "retained", paidCallsByBootstrap: 0 }, null, 2))
}

async function stop() {
  assert.ok(state, "The local demo has not been prepared")
  for (const key of ["workerPid", "nextPid"]) {
    const pid = state[key]
    if (alive(pid)) {
      try { process.kill(-pid, "SIGTERM") } catch { /* Already exited. */ }
      for (let attempt = 0; attempt < 20 && alive(pid); attempt++) await delay(250)
      if (alive(pid)) process.kill(-pid, "SIGKILL")
    }
    delete state[key]
  }
  writePrivate(stateFile, state)
  console.log("Local app and worker stopped. Database, Redis, and generated content retained.")
}

async function backup() {
  assert.ok(state && existsSync(path.join(privateDir, "baseline.json")), "Start the local demo first")
  const destination = path.join(privateDir, "before-independent-sites-20261109.sql")
  assert.ok(!existsSync(destination), "Local database backup already exists; preserve the original snapshot")
  writeFileSync(destination, docker("exec", state.pgContainer, "pg_dump", "-U", "local_demo", "-d", "geo_site_oneclick_live", "--no-owner", "--no-acl"), { mode: 0o600 })
  console.log("Local website database backup saved privately; production was not accessed.")
}

async function auditOrRefund(action) {
  assert.ok(state && existsSync(path.join(privateDir, "baseline.json")), "Start the local demo first")
  copyFileSync(path.join(repo, "scripts/test-premium-site-oneclick/audit.mts"), path.join(app, "scripts/test-premium-site-oneclick/audit.mts"))
  const env = serverEnv(false)
  delete env.DASHSCOPE_API_KEY
  const task = child(["--conditions=react-server", "--import", "tsx", path.join(app, "scripts/test-premium-site-oneclick/audit.mts"), action], `${action}.log`, env)
  const [code] = await once(task, "exit")
  assert.equal(code, 0, `${action} failed; see private/${action}.log`)
  console.log(JSON.stringify({ action, status: "passed", evidence: path.join(root, "evidence", action === "refund" ? "refund.json" : "audit.json") }))
}

async function expansionBackend() {
  assert.ok(state && existsSync(path.join(privateDir, "baseline.json")), "Start the local demo first")
  const filename = "scripts/test-premium-site-oneclick/expansion-backend.mts"
  copyFileSync(path.join(repo, filename), path.join(app, filename))
  cpSync(path.join(repo, "scripts/test-premium-platform"), path.join(app, "scripts/test-premium-platform"), { recursive: true })
  const task = child(["--conditions=react-server", "--import", "tsx", path.join(app, filename)], "expansion-backend.log", serverEnv(false))
  const [code] = await once(task, "exit")
  assert.equal(code, 0, "Independent-site backend checks failed; see private/expansion-backend.log")
  console.log("Independent-site backend checks passed; no production or real model calls.")
}

async function debugGeneration(replay = false) {
  assert.ok(state && existsSync(path.join(privateDir, "baseline.json")))
  cpSync(path.join(repo, "src/lib/premium-site"), path.join(app, "src/lib/premium-site"), { recursive: true })
  copyFileSync(path.join(repo, "scripts/test-premium-site-oneclick/debug-generation.mts"), path.join(app, "scripts/test-premium-site-oneclick/debug-generation.mts"))
  const task = child(["--conditions=react-server", "--import", "tsx", path.join(app, "scripts/test-premium-site-oneclick/debug-generation.mts"), ...(replay ? ["--replay"] : [])], "generation-debug.log", serverEnv(!replay))
  const [code] = await once(task, "exit")
  assert.equal(code, 0, "Generation diagnostic failed; see private/generation-debug.log")
  console.log(JSON.stringify({ action: replay ? "replay-generation" : "debug-generation", evidence: path.join(privateDir, "model-diagnostic.json") }))
}

async function testAutoImages() {
  assert.ok(state && alive(state.nextPid), "Start the local offline app first")
  const script = "scripts/test-premium-site-oneclick/auto-images.mts"
  copyFileSync(path.join(repo, script), path.join(app, script))
  const task = child(["--conditions=react-server", "--import", "tsx", path.join(app, script)], "auto-images.log", serverEnv(false))
  const [code] = await once(task, "exit")
  assert.equal(code, 0, "Automatic image acceptance failed; see private/auto-images.log")
  console.log(JSON.stringify({ action: "auto-images", status: "passed", evidence: path.join(root, "evidence/auto-images.json") }))
}

const action = process.argv[2] || "start"
try {
  if (action === "prepare") await prepare()
  else if (action === "start") await start()
  else if (action === "start-offline") await start(false)
  else if (action === "debug-generation" || action === "replay-generation") await debugGeneration(action === "replay-generation")
  else if (action === "stop") await stop()
  else if (action === "backup") await backup()
  else if (action === "auto-images") await testAutoImages()
  else if (action === "expansion-backend") await expansionBackend()
  else if (action === "audit" || action === "refund") await auditOrRefund(action)
  else throw new Error("Usage: node scripts/test-premium-site-oneclick/run.mjs [prepare|start|start-offline|stop|audit|refund]")
} catch (error) {
  // Do not print spawned-command arguments: they can contain local credentials.
  console.error(error instanceof Error && !("cmd" in error) ? error.message : "Local environment command failed; inspect private logs.")
  process.exitCode = 1
}
