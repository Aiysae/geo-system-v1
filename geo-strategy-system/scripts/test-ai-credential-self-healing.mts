import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const tempDir = mkdtempSync(join(tmpdir(), "geo-ai-credential-self-healing-"))
delete process.env.DATABASE_URL
process.env.KV_BACKEND = "file"
process.env.LOCAL_KV_FILE = join(tempDir, "kv.json")
process.env.AI_CONFIG_ENCRYPTION_KEY = "test-ai-self-healing-encryption-key"

const { classifyAiCredentialFailure } = await import(
  "../src/lib/ai-credential-failure-classifier"
)
const {
  getAiCredentialRuntime,
  saveAiCredential,
  setAiCredentialEnabled,
  updateAiCredentialHealth,
} = await import("../src/lib/ai-credential-store")
const {
  getAiCredentialPoolCapacity,
  recordAiCredentialFailure,
  recordAiCredentialSuccess,
} = await import("../src/lib/ai-credential-router")
const { buildAiCredentialRouteIdentity, listAiCredentialRouteHealth, recordAiCredentialRouteFailure } = await import(
  "../src/lib/ai-credential-route-health"
)
const { runAiCredentialHealthSweep, recoverAiCredentialAfterRecharge } = await import(
  "../src/lib/ai-credential-health-monitor"
)
const { verifyAiCredentialChat } = await import("../src/lib/ai-credential-verification")

assert.equal(classifyAiCredentialFailure(new DOMException("Aborted", "AbortError")).scope, "ignored")
assert.equal(classifyAiCredentialFailure(new Error("HTTP 429 too many requests")).failureClass, "rate_limited")
assert.equal(classifyAiCredentialFailure(new Error("HTTP 401 invalid api key")).scope, "credential")
assert.equal(classifyAiCredentialFailure(new Error("ToolNotOpen: web search is not activated")).scope, "capability")
assert.equal(classifyAiCredentialFailure(new Error("model not found")).scope, "model")
// Baidu returns HTTP 401 for a retired model even when the API key works.
const retiredBaiduModel = classifyAiCredentialFailure(new Error(
  "文心一言 接口调用失败 HTTP 401 Unauthorized [invalid_model]：The model does not exist or you do not have access to it.",
))
assert.equal(retiredBaiduModel.failureClass, "model_unavailable")
assert.equal(retiredBaiduModel.scope, "model")
assert.equal(classifyAiCredentialFailure(new Error("HTTP 401 Unauthorized")).scope, "credential")

const ernie = await saveAiCredential({
  vendor: "ernie",
  name: "文心旧型号隔离测试",
  accountLabel: "型号隔离",
  quotaGroup: "ernie-model-isolation",
  baseUrl: "https://qianfan.baidubce.com/v2",
  chatPath: "/chat/completions",
  apiKey: "test-ernie-model-isolation",
  enabled: false,
  allowedModels: ["ernie-4.5-turbo-32k", "ernie-5.1"],
  allowedModules: ["article"],
  declaredCapabilities: ["chat"],
}, "self-healing-test")
await updateAiCredentialHealth(ernie.id, {
  status: "healthy", verifiedCapabilities: ["chat"], consecutiveFailures: 0,
})
await setAiCredentialEnabled(ernie.id, true, "self-healing-test")
await recordAiCredentialFailure(await getAiCredentialRuntime(ernie.id), new Error(
  "文心一言 HTTP 401 Unauthorized [invalid_model]：The model does not exist or you do not have access to it.",
), { module: "article", model: "ernie-4.5-turbo-32k", requiredCapabilities: ["chat"] })
assert.equal((await getAiCredentialRuntime(ernie.id)).healthStatus, "healthy")
for (const [model, expected] of [["ernie-5.1", 1], ["ernie-4.5-turbo-32k", 0]] as const) {
  assert.equal((await getAiCredentialPoolCapacity({
    vendor: "ernie", module: "article", model, requiredCapabilities: ["chat"],
  })).candidateCount, expected)
}

const saved = await saveAiCredential({
  vendor: "qwen",
  name: "千问自愈测试账号",
  accountLabel: "自愈账号",
  quotaGroup: "qwen-self-healing",
  baseUrl: "https://dashscope.aliyuncs.com/compatible-mode",
  chatPath: "/v1/chat/completions",
  apiKey: "sk-test-self-healing",
  enabled: false,
  maxConcurrency: 2,
  quotaGroupMaxConcurrency: 2,
  allowedModels: ["qwen-plus"],
  allowedModules: ["article", "penetration"],
  declaredCapabilities: ["chat", "native_web", "auditable_sources"],
}, "self-healing-test")
await updateAiCredentialHealth(saved.id, {
  status: "healthy",
  verifiedCapabilities: ["chat", "native_web", "auditable_sources"],
  verifiedWebModels: ["qwen-plus"],
  consecutiveFailures: 0,
})
await setAiCredentialEnabled(saved.id, true, "self-healing-test")

let runtime = await getAiCredentialRuntime(saved.id)
await recordAiCredentialFailure(runtime, new Error("AI 请求已停止"), {
  module: "penetration",
  model: "qwen-plus",
  requiredCapabilities: ["native_web", "auditable_sources"],
})
assert.equal((await listAiCredentialRouteHealth([saved.id])).length, 0)

for (let index = 0; index < 3; index += 1) {
  runtime = await getAiCredentialRuntime(saved.id)
  await recordAiCredentialFailure(
    runtime,
    new Error("官方联网未返回可点击的网页信源"),
    {
      module: "penetration",
      model: "qwen-plus",
      requiredCapabilities: ["native_web", "auditable_sources"],
    },
  )
}

let routes = await listAiCredentialRouteHealth([saved.id])
const strictRoute = routes.find(route => route.capabilityProfile === "strict_web")
assert.equal(strictRoute?.state, "open")
assert.equal(strictRoute?.consecutiveFailures, 3)
assert.equal((await getAiCredentialRuntime(saved.id)).healthStatus, "healthy")
assert.equal((await getAiCredentialPoolCapacity({
  vendor: "qwen",
  module: "penetration",
  model: "qwen-plus",
  requiredCapabilities: ["native_web", "auditable_sources"],
})).candidateCount, 0)
assert.equal((await getAiCredentialPoolCapacity({
  vendor: "qwen",
  module: "article",
  model: "qwen-plus",
  requiredCapabilities: ["chat"],
})).candidateCount, 1)

await updateAiCredentialHealth(saved.id, {
  status: "unhealthy",
  verifiedCapabilities: ["chat", "native_web", "auditable_sources"],
  verifiedWebModels: ["qwen-plus"],
  consecutiveFailures: 6,
  cooldownUntil: new Date(Date.now() - 60_000).toISOString(),
})
runtime = await getAiCredentialRuntime(saved.id)
await recordAiCredentialSuccess(runtime, 42, {
  module: "penetration",
  model: "qwen-plus",
  requiredCapabilities: ["native_web", "auditable_sources"],
  isProbe: true,
})
routes = await listAiCredentialRouteHealth([saved.id])
assert.equal(routes.find(route => route.capabilityProfile === "strict_web")?.state, "closed")
assert.equal((await getAiCredentialRuntime(saved.id)).healthStatus, "healthy")
assert.equal((await getAiCredentialPoolCapacity({
  vendor: "qwen",
  module: "penetration",
  model: "qwen-plus",
  requiredCapabilities: ["native_web", "auditable_sources"],
})).candidateCount, 1)

runtime = await getAiCredentialRuntime(saved.id)
await recordAiCredentialFailure(runtime, new Error("HTTP 401 invalid api key"), {
  module: "article",
  model: "qwen-plus",
  requiredCapabilities: ["chat"],
})
assert.equal((await getAiCredentialRuntime(saved.id)).healthStatus, "unhealthy")
assert.equal(
  (await listAiCredentialRouteHealth([saved.id]))
    .find(route => route.capabilityProfile === "chat")?.state,
  "action_required",
)

await updateAiCredentialHealth(saved.id, {
  status: "unhealthy",
  verifiedCapabilities: ["chat", "native_web", "auditable_sources"],
  verifiedWebModels: ["qwen-plus"],
  consecutiveFailures: 6,
  cooldownUntil: new Date(Date.now() - 60_000).toISOString(),
})

const originalFetch = globalThis.fetch
try {
  globalThis.fetch = async (_input, init) => {
    const request = JSON.parse(String(init?.body || "{}")) as { max_tokens?: number }
    const content = Number(request.max_tokens || 0) >= 768
      ? JSON.stringify({ ok: true, items: Array.from({ length: 12 }, (_, index) => `长文路由检测内容 ${index + 1} ${"稳定输出".repeat(12)}`) })
      : '{"ok":true}'
    return new Response(JSON.stringify({
      choices: [{
        finish_reason: "stop",
        message: { role: "assistant", content },
      }],
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })
  }
  const sweep = await runAiCredentialHealthSweep({
    credentialId: saved.id,
    force: true,
    limit: 1,
  })
  assert.equal(sweep.inspected, 1)
  assert.equal(sweep.recovered, 1)
  assert.equal((await getAiCredentialRuntime(saved.id)).healthStatus, "healthy")

  const jsonCredential = await saveAiCredential({
    vendor: "doubao",
    name: "豆包 JSON 自愈测试账号",
    accountLabel: "JSON 自愈账号",
    quotaGroup: "doubao-json-self-healing",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    chatPath: "/chat/completions",
    apiKey: "test-doubao-json-self-healing",
    enabled: false,
    maxConcurrency: 1,
    quotaGroupMaxConcurrency: 1,
    allowedModels: ["doubao-test-model"],
    allowedModules: ["research"],
    declaredCapabilities: ["chat", "json"],
  }, "self-healing-test")
  await updateAiCredentialHealth(jsonCredential.id, {
    status: "healthy",
    verifiedCapabilities: ["chat", "json"],
    consecutiveFailures: 0,
  })
  await setAiCredentialEnabled(jsonCredential.id, true, "self-healing-test")
  const jsonRuntime = await getAiCredentialRuntime(jsonCredential.id)
  await recordAiCredentialFailure(
    jsonRuntime,
    new Error("HTTP 403 Forbidden [AccountOverdueError]: overdue balance"),
    {
      module: "research",
      model: "doubao-test-model",
      requiredCapabilities: ["json"],
    },
  )
  assert.equal(
    (await listAiCredentialRouteHealth([jsonCredential.id]))
      .find(route => route.capabilityProfile === "json")?.state,
    "action_required",
  )

  const jsonSweep = await runAiCredentialHealthSweep({
    credentialId: jsonCredential.id,
    force: true,
    limit: 10,
  })
  assert.equal(jsonSweep.failed, 0)
  assert.equal(
    (await listAiCredentialRouteHealth([jsonCredential.id]))
      .find(route => route.capabilityProfile === "json")?.state,
    "closed",
  )

  for (let index = 0; index < 3; index += 1) {
    await recordAiCredentialFailure(
      await getAiCredentialRuntime(jsonCredential.id),
      new Error("upstream timed out during long report"),
      {
        module: "research",
        model: "doubao-test-model",
        requiredCapabilities: ["json", "long_text"],
      },
    )
  }
  assert.equal(
    (await listAiCredentialRouteHealth([jsonCredential.id]))
      .find(route => route.capabilityProfile === "json+long_text")?.state,
    "open",
  )
  const longSweep = await runAiCredentialHealthSweep({
    credentialId: jsonCredential.id,
    force: true,
    limit: 10,
  })
  assert.ok(longSweep.recovered >= 1)
  assert.equal(
    (await listAiCredentialRouteHealth([jsonCredential.id]))
      .find(route => route.capabilityProfile === "json+long_text")?.state,
    "closed",
  )
  assert.equal(
    (await getAiCredentialRuntime(jsonCredential.id)).verifiedCapabilities.includes("long_text"),
    true,
  )

  // Reproduce a paid-up account still blocked by another model/module's old bill.
  const toppedUp = await saveAiCredential({
    vendor: "deepseek", name: "充值恢复测试", accountLabel: "充值恢复测试",
    apiKey: "test-recharge-key", enabled: false,
    baseUrl: "https://api.deepseek.com", chatPath: "/chat/completions", quotaGroup: "recharge-test",
    allowedModels: ["deepseek-chat", "deepseek-v4-pro"],
    allowedModules: ["article", "penetration"], declaredCapabilities: ["chat"],
  }, "self-healing-test")
  await updateAiCredentialHealth(toppedUp.id, {
    status: "healthy", verifiedCapabilities: ["chat"], consecutiveFailures: 0,
  })
  await setAiCredentialEnabled(toppedUp.id, true, "self-healing-test")
  const toppedUpRuntime = await getAiCredentialRuntime(toppedUp.id)
  const oldBill = buildAiCredentialRouteIdentity(toppedUpRuntime, {
    module: "article", model: "deepseek-v4-pro", requiredCapabilities: ["chat"],
  })
  const billing = classifyAiCredentialFailure(new Error("HTTP 402 insufficient balance"))
  await recordAiCredentialRouteFailure(oldBill, billing)
  const detection = {
    vendor: "deepseek" as const, module: "penetration" as const,
    model: "deepseek-chat", requiredCapabilities: ["chat" as const],
  }
  assert.equal((await getAiCredentialPoolCapacity(detection)).candidateCount, 0)
  await verifyAiCredentialChat(toppedUp.id, { model: "deepseek-chat", module: "penetration", isProbe: true })
  assert.equal((await getAiCredentialPoolCapacity(detection)).candidateCount, 1,
    "a successful top-up recheck must clear stale account billing blocks across models and modules")
  const clearedBill = (await listAiCredentialRouteHealth([toppedUp.id])).find(r => r.model === oldBill.model)!
  assert.equal(clearedBill.state, "closed")
  assert.equal(clearedBill.successCount, 0, "clearing an account bill must not invent a model probe")
  assert.equal(clearedBill.lastSuccessAt, undefined)
  assert.equal(clearedBill.failureCount, 1)
  assert.deepEqual((await getAiCredentialRuntime(toppedUp.id)).verifiedWebModels, [])
  await setAiCredentialEnabled(toppedUp.id, false, "self-healing-test")
  await recordAiCredentialRouteFailure(oldBill, billing)
  await recoverAiCredentialAfterRecharge(toppedUp.id, "self-healing-test")
  assert.equal((await getAiCredentialRuntime(toppedUp.id)).enabled, true)
  assert.equal((await getAiCredentialPoolCapacity(detection)).candidateCount, 1)

  const permission = { ...oldBill, module: "research" as const, capabilityProfile: "strict_web" }
  await recordAiCredentialRouteFailure(permission, classifyAiCredentialFailure(new Error("ToolNotOpen: web search is not activated")))
  await recordAiCredentialRouteFailure(oldBill, billing)
  const workingFetch = globalThis.fetch
  globalThis.fetch = async () => Response.json({ error: { message: "insufficient balance" } }, { status: 402 })
  await assert.rejects(verifyAiCredentialChat(toppedUp.id, { model: "deepseek-chat", module: "penetration" }), /insufficient balance/)
  assert.equal((await listAiCredentialRouteHealth([toppedUp.id])).find(r => r.model === oldBill.model && r.module === "article")?.state, "action_required")

  // A new failure arriving during the check must survive that check's success.
  const originalNow = Date.now
  const checkStarted = originalNow()
  Date.now = () => checkStarted
  try {
    globalThis.fetch = async (...args) => {
      Date.now = () => checkStarted + 1_000
      await recordAiCredentialRouteFailure(oldBill, billing)
      return workingFetch(...args)
    }
    await verifyAiCredentialChat(toppedUp.id, { model: "deepseek-chat", module: "penetration", isProbe: true })
    assert.equal((await getAiCredentialPoolCapacity(detection)).candidateCount, 0)
    assert.equal((await listAiCredentialRouteHealth([toppedUp.id])).find(r => r.capabilityProfile === "strict_web")?.state, "action_required",
      "a paid account does not prove web permissions")
  } finally {
    Date.now = originalNow
    globalThis.fetch = workingFetch
  }
} finally {
  globalThis.fetch = originalFetch
  rmSync(tempDir, { recursive: true, force: true })
}

console.log("AI credential routes isolate failures and recover through half-open probes")
