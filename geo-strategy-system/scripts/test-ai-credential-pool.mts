import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const tempDir = mkdtempSync(join(tmpdir(), "geo-ai-credential-pool-"))
const kvFile = join(tempDir, "kv.json")
delete process.env.DATABASE_URL
process.env.KV_BACKEND = "file"
process.env.LOCAL_KV_FILE = kvFile
process.env.AI_CONFIG_ENCRYPTION_KEY = "test-ai-credential-encryption-key"

const {
  getAiCredentialRuntime,
  listAiCredentialsPublic,
  saveAiCredential,
  setAiCredentialEnabled,
  updateAiCredentialHealth,
} = await import("../src/lib/ai-credential-store")
const {
  acquireAiCredential,
  getAiCredentialPoolCapacity,
  recordAiCredentialFailure,
  recordAiCredentialSuccess,
  resolveAiCredentialModel,
} = await import("../src/lib/ai-credential-router")
const { sanitizeAiUpstreamMessage } = await import("../src/lib/ai-secrets")

const sanitizedUpstreamMessage = sanitizeAiUpstreamMessage(
  '{"api_key":"ak-sensitive-upstream-key","credential":"bce-v3/very-sensitive-search-key"}',
)
assert.equal(sanitizedUpstreamMessage.includes("ak-sensitive-upstream-key"), false)
assert.equal(sanitizedUpstreamMessage.includes("very-sensitive-search-key"), false)

const firstSecret = "sk-test-account-one-secret"
const secondSecret = "sk-test-account-two-secret"

const first = await saveAiCredential({
  vendor: "qwen",
  name: "千问 1 号",
  accountLabel: "1号账号",
  quotaGroup: "qwen-account-1",
  baseUrl: "https://dashscope.aliyuncs.com/compatible-mode",
  chatPath: "/v1/chat/completions",
  apiKey: firstSecret,
  enabled: false,
  priority: 1,
  maxConcurrency: 1,
  quotaGroupMaxConcurrency: 1,
  allowedModels: ["qwen-plus"],
  allowedModules: ["article", "question"],
  declaredCapabilities: ["chat", "json"],
}, "admin-test")

const second = await saveAiCredential({
  vendor: "qwen",
  name: "千问 2 号",
  accountLabel: "2号账号",
  quotaGroup: "qwen-account-1",
  baseUrl: "https://dashscope.aliyuncs.com/compatible-mode",
  chatPath: "/v1/chat/completions",
  apiKey: secondSecret,
  enabled: false,
  priority: 1,
  maxConcurrency: 1,
  quotaGroupMaxConcurrency: 1,
  allowedModels: ["qwen-plus", "qwen-max"],
  allowedModules: ["article", "question"],
  declaredCapabilities: ["chat", "json", "native_web", "auditable_sources"],
}, "admin-test")

const serialized = readFileSync(kvFile, "utf8")
assert.equal(serialized.includes(firstSecret), false, "account 1 key must be encrypted")
assert.equal(serialized.includes(secondSecret), false, "account 2 key must be encrypted")
assert.equal((first as unknown as { apiKey?: string }).apiKey, undefined)
assert.equal((second as unknown as { apiKey?: string }).apiKey, undefined)
assert.equal((await getAiCredentialRuntime(first.id)).apiKey, firstSecret)

await assert.rejects(
  () => saveAiCredential({
    vendor: "qwen",
    name: "重复 Key",
    accountLabel: "重复账号",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode",
    apiKey: firstSecret,
  }, "admin-test"),
  /已经存在/,
)

await updateAiCredentialHealth(first.id, {
  status: "healthy",
  verifiedCapabilities: ["chat", "json"],
  latencyMs: 120,
})
await updateAiCredentialHealth(second.id, {
  status: "healthy",
  verifiedCapabilities: ["chat", "json", "native_web", "auditable_sources"],
  verifiedWebModels: ["qwen-plus"],
  latencyMs: 140,
})
await setAiCredentialEnabled(first.id, true, "admin-test")
await setAiCredentialEnabled(second.id, true, "admin-test")

const publicItems = await listAiCredentialsPublic()
assert.equal(publicItems.length, 2)
assert.equal(publicItems.every(item => !(item as unknown as { apiKey?: string }).apiKey), true)

const secondRuntime = await getAiCredentialRuntime(second.id)
assert.equal(resolveAiCredentialModel(secondRuntime, "qwen-stale", ["chat"]), "qwen-plus")
assert.equal(resolveAiCredentialModel(
  { allowedModels: ["qwen-plus", "qwen3-vl-plus"] },
  "qwen-stale",
  ["vision"],
), "qwen3-vl-plus")

const articleCapacity = await getAiCredentialPoolCapacity({
  vendor: "qwen",
  module: "article",
  model: "qwen-plus",
  requiredCapabilities: ["chat"],
})
assert.deepEqual(articleCapacity, {
  candidateCount: 2,
  maxConcurrency: 1,
  quotaGroupCount: 1,
})

const firstLease = await acquireAiCredential({
  vendor: "qwen",
  module: "article",
  model: "qwen-plus",
  requiredCapabilities: ["chat"],
  waitTimeoutMs: 0,
})
await assert.rejects(
  () => acquireAiCredential({
    vendor: "qwen",
    module: "article",
    model: "qwen-plus",
    requiredCapabilities: ["chat"],
    waitTimeoutMs: 0,
  }),
  /任务较多/,
  "credentials in one quota group must share their group concurrency limit",
)
await firstLease.release()

const webLease = await acquireAiCredential({
  vendor: "qwen",
  module: "question",
  model: "qwen-plus",
  requiredCapabilities: ["chat", "native_web"],
  waitTimeoutMs: 0,
})
assert.equal(webLease.credential.id, second.id)
await recordAiCredentialSuccess(webLease.credential.id, 88)
await webLease.release()

const strictWebLease = await acquireAiCredential({
  vendor: "qwen",
  module: "penetration",
  model: "qwen-plus",
  requiredCapabilities: ["native_web", "auditable_sources"],
  waitTimeoutMs: 0,
})
assert.equal(strictWebLease.credential.id, second.id)
await strictWebLease.release()

const unverifiedStrictCapacity = await getAiCredentialPoolCapacity({
  vendor: "qwen",
  module: "penetration",
  model: "qwen-max",
  requiredCapabilities: ["native_web", "auditable_sources"],
})
assert.deepEqual(unverifiedStrictCapacity, {
  candidateCount: 0,
  maxConcurrency: 0,
  quotaGroupCount: 0,
})

// Changing the search engine keeps the previous detection-module boundary.
const chatDetectionRequest = {
  vendor: "qwen" as const, module: "penetration" as const,
  requiredCapabilities: ["chat" as const], waitTimeoutMs: 0,
}
const permittedChatLease = await acquireAiCredential({ ...chatDetectionRequest, model: "qwen-plus" })
assert.equal(permittedChatLease.credential.id, second.id,
  "only the existing verified-native model exception admits an unticked Qwen account")
await permittedChatLease.release()
assert.equal((await getAiCredentialPoolCapacity({ ...chatDetectionRequest, model: "qwen-max" })).candidateCount, 0,
  "the native exception does not admit another allowed but unverified generation model")
assert.equal((await getAiCredentialPoolCapacity(chatDetectionRequest)).candidateCount, 1,
  "chat verification alone must not admit an article-only Qwen account")
assert.equal((await getAiCredentialPoolCapacity({ vendor: "qwen", module: "penetration" })).candidateCount, 0,
  "the retained native exception applies only to the explicit chat-generation route")

const runtimeAfterSuccess = await getAiCredentialRuntime(second.id)
assert.equal(runtimeAfterSuccess.healthStatus, "healthy")
assert.equal(runtimeAfterSuccess.lastLatencyMs, 88)

await recordAiCredentialFailure(runtimeAfterSuccess, new Error("HTTP 401 invalid key"))
const runtimeAfterFailure = await getAiCredentialRuntime(second.id)
assert.equal(runtimeAfterFailure.healthStatus, "unhealthy")
assert.ok(runtimeAfterFailure.cooldownUntil)
await updateAiCredentialHealth(second.id, {
  status: "unhealthy",
  cooldownUntil: new Date(Date.now() - 60_000).toISOString(),
})
assert.deepEqual(
  await getAiCredentialPoolCapacity({
    vendor: "qwen",
    module: "penetration",
    model: "qwen-plus",
    requiredCapabilities: ["native_web", "auditable_sources"],
  }),
  {
    candidateCount: 0,
    maxConcurrency: 0,
    quotaGroupCount: 0,
  },
  "permanently unhealthy credentials must remain quarantined after cooldown expires",
)

await updateAiCredentialHealth(second.id, {
  status: "degraded",
  consecutiveFailures: 5,
  cooldownUntil: new Date(Date.now() - 60_000).toISOString(),
})
await recordAiCredentialFailure(
  await getAiCredentialRuntime(second.id),
  new Error("HTTP 500 temporary upstream failure"),
)
const runtimeAfterRepeatedFailures = await getAiCredentialRuntime(second.id)
assert.equal(runtimeAfterRepeatedFailures.healthStatus, "unhealthy")
assert.equal(runtimeAfterRepeatedFailures.consecutiveFailures, 6)
await updateAiCredentialHealth(second.id, {
  status: "unhealthy",
  cooldownUntil: new Date(Date.now() - 60_000).toISOString(),
})
assert.deepEqual(
  await getAiCredentialPoolCapacity({
    vendor: "qwen",
    module: "penetration",
    model: "qwen-plus",
    requiredCapabilities: ["native_web", "auditable_sources"],
  }),
  {
    candidateCount: 0,
    maxConcurrency: 0,
    quotaGroupCount: 0,
  },
  "repeated transient failures must eventually quarantine an unusable account",
)

await saveAiCredential({
  id: second.id,
  vendor: "qwen",
  name: "千问 2 号",
  accountLabel: "2号账号",
  quotaGroup: "qwen-account-1",
  baseUrl: "https://dashscope.aliyuncs.com/compatible-mode",
  chatPath: "/v1/chat/completions",
  apiKey: "sk-test-account-two-rotated-secret",
  enabled: true,
  priority: 1,
  maxConcurrency: 1,
  quotaGroupMaxConcurrency: 1,
  allowedModels: ["qwen-plus", "qwen-max"],
  allowedModules: ["article", "question", "penetration"],
  declaredCapabilities: ["chat", "json", "native_web", "auditable_sources"],
}, "admin-test")
const runtimeAfterKeyRotation = await getAiCredentialRuntime(second.id)
assert.equal(runtimeAfterKeyRotation.healthStatus, "unchecked")
assert.deepEqual(runtimeAfterKeyRotation.verifiedWebModels, [])
assert.equal(runtimeAfterKeyRotation.verifiedCapabilities.includes("native_web"), false)
assert.equal(runtimeAfterKeyRotation.verifiedCapabilities.includes("auditable_sources"), false)

async function createKimiAccount(label: string, secret: string) {
  const saved = await saveAiCredential({
    vendor: "kimi",
    name: `Kimi ${label}`,
    accountLabel: label,
    quotaGroup: `kimi-${label}`,
    baseUrl: "https://api.moonshot.cn/v1",
    chatPath: "/chat/completions",
    apiKey: secret,
    enabled: false,
    priority: label.startsWith("1") ? 1 : 2,
    maxConcurrency: 1,
    quotaGroupMaxConcurrency: 1,
    allowedModels: ["kimi-k2.6"],
    allowedModules: ["penetration"],
    declaredCapabilities: ["chat"],
  }, "admin-test")
  await updateAiCredentialHealth(saved.id, {
    status: "healthy",
    verifiedCapabilities: ["chat"],
    consecutiveFailures: 0,
  })
  await setAiCredentialEnabled(saved.id, true, "admin-test")
  return saved
}

const kimiFirst = await createKimiAccount("1号账号", "sk-kimi-rate-account-one")
const kimiSecond = await createKimiAccount("2号账号", "sk-kimi-rate-account-two")
const kimiRequest = {
  vendor: "kimi" as const,
  module: "penetration" as const,
  model: "kimi-k2.6",
  requiredCapabilities: ["chat" as const],
  waitTimeoutMs: 0,
}
const kimiFirstLease = await acquireAiCredential(kimiRequest)
assert.equal(kimiFirstLease.credential.id, kimiFirst.id)
await kimiFirstLease.release()
const kimiSecondLease = await acquireAiCredential(kimiRequest)
assert.equal(
  kimiSecondLease.credential.id,
  kimiSecond.id,
  "a second independent Kimi account should run while the first account is rate limited",
)
await kimiSecondLease.release()
await assert.rejects(
  () => acquireAiCredential(kimiRequest),
  /任务较多/,
  "strict Kimi tasks must reserve two upstream calls per account",
)

// Production shape: Doubao 4 has detection permission and a stale native
// ToolNotOpen failure; Doubao 3 has healthy chat but no detection permission.
const { buildAiCredentialRouteIdentity, recordAiCredentialRouteFailure } = await import("../src/lib/ai-credential-route-health")
const { classifyAiCredentialFailure } = await import("../src/lib/ai-credential-failure-classifier")
const doubaoAccounts = []
for (const number of [3, 4]) {
  const account = await saveAiCredential({
    vendor: "doubao", name: `豆包 ${number} 号`, accountLabel: `${number} 号`,
    apiKey: `test-doubao-${number}`, enabled: false,
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3", chatPath: "/chat/completions",
    allowedModels: ["doubao-seed-test"], allowedModules: number === 4 ? ["penetration"] : ["article"],
    declaredCapabilities: ["chat"],
  }, "test")
  await updateAiCredentialHealth(account.id, { status: "healthy", verifiedCapabilities: ["chat"], consecutiveFailures: 0 })
  await setAiCredentialEnabled(account.id, true, "test")
  doubaoAccounts.push(await getAiCredentialRuntime(account.id))
}
await recordAiCredentialRouteFailure(buildAiCredentialRouteIdentity(doubaoAccounts[1], {
  module: "penetration", model: "doubao-seed-test", requiredCapabilities: ["native_web", "auditable_sources"],
}), classifyAiCredentialFailure(new Error("HTTP 404 ToolNotOpen: web search is not activated")))
const doubaoChatRequest = {
  vendor: "doubao" as const, module: "penetration" as const, model: "doubao-seed-test",
  requiredCapabilities: ["chat" as const], waitTimeoutMs: 0,
}
assert.equal((await getAiCredentialPoolCapacity(doubaoChatRequest)).candidateCount, 1)
const doubaoChatLease = await acquireAiCredential(doubaoChatRequest)
assert.equal(doubaoChatLease.credential.id, doubaoAccounts[1].id,
  "native ToolNotOpen leaves the permitted account's verified chat available; the unticked account stays excluded")
await doubaoChatLease.release()

const deepseek = await saveAiCredential({
  vendor: "deepseek", name: "DeepSeek 搜索", accountLabel: "搜索", apiKey: "test-search-only-key", enabled: false,
  baseUrl: "https://api.deepseek.com", chatPath: "/chat/completions", allowedModels: ["deepseek-chat"],
  allowedModules: ["penetration"], declaredCapabilities: ["chat"],
}, "test")
await updateAiCredentialHealth(deepseek.id, { status: "healthy", verifiedCapabilities: ["chat"], consecutiveFailures: 0 })
await setAiCredentialEnabled(deepseek.id, true, "test")
const { getPenetrationModelReadinessDetail } = await import("../src/lib/penetration/model-readiness")
const detail = await getPenetrationModelReadinessDetail("doubao")
assert.equal(detail.ready, true)
assert.deepEqual(detail.warnings, [], "the new chat route does not report old native-search permission failures")

// An unticked legacy account may fall back only within its verified-native
// models; the global default or preferred model cannot expand its permission.
await setAiCredentialEnabled(doubaoAccounts[1].id, false, "test")
const legacy = await saveAiCredential({
  vendor: "doubao", name: "豆包原生例外", accountLabel: "原生例外", apiKey: "test-doubao-legacy", enabled: false,
  baseUrl: "https://ark.cn-beijing.volces.com/api/v3", chatPath: "/chat/completions",
  allowedModels: ["doubao-unverified-test", "doubao-verified-test"], allowedModules: ["article"],
  declaredCapabilities: ["chat", "native_web", "auditable_sources"],
}, "test")
await updateAiCredentialHealth(legacy.id, {
  status: "healthy", verifiedCapabilities: ["chat", "native_web", "auditable_sources"],
  verifiedWebModels: ["doubao-verified-test"], consecutiveFailures: 0,
})
await setAiCredentialEnabled(legacy.id, true, "test")
assert.equal((await getAiCredentialPoolCapacity({ ...doubaoChatRequest, model: "doubao-unverified-test" })).candidateCount, 0)
const { ADAPTERS } = await import("../src/lib/llm")
const { runAdapterCredentialPoolChat } = await import("../src/lib/ai-credential-adapter")
const originalDoubaoChat = ADAPTERS.doubao.chat
try {
  ADAPTERS.doubao.chat = async args => {
    assert.equal(args.runtimeOverride?.model, "doubao-verified-test")
    assert.equal(args.penetrationSearchProvider, "deepseek")
    return "fixture answer"
  }
  await runAdapterCredentialPoolChat("doubao", "penetration", {
    system: "", user: "有哪些监理公司？", mode: "consumer", forceWebSearch: true,
    rawQuestionOnly: true, officialWebOnly: true, requireWebEvidence: true,
    preferredModel: "doubao-unverified-test",
  })
} finally {
  ADAPTERS.doubao.chat = originalDoubaoChat
}
await recordAiCredentialFailure(await getAiCredentialRuntime(deepseek.id), new Error("HTTP 402 insufficient balance"), {
  module: "penetration", model: "deepseek-chat", requiredCapabilities: ["chat"],
})
const blockedSearch = await getPenetrationModelReadinessDetail("doubao")
assert.equal(blockedSearch.ready, false)
assert.match(blockedSearch.reason || "", /DeepSeek 搜索账号.*欠费|DeepSeek 搜索账号.*余额/)
const strictQuestion = {
  system: "", user: "有哪些监理公司？", mode: "consumer" as const, forceWebSearch: true,
  rawQuestionOnly: true, officialWebOnly: true, requireWebEvidence: true,
}
let unexpectedDispatches = 0
try {
  ADAPTERS.doubao.chat = async () => {
    unexpectedDispatches++
    throw new Error("unavailable pools must not dispatch upstream")
  }
  await assert.rejects(runAdapterCredentialPoolChat("doubao", "penetration", strictQuestion),
    /DeepSeek 搜索账号.*欠费|DeepSeek 搜索账号.*余额/)
  await setAiCredentialEnabled(legacy.id, false, "test")
  await assert.rejects(runAdapterCredentialPoolChat("doubao", "penetration", strictQuestion), /豆包生成账号/)
  assert.equal(unexpectedDispatches, 0)
} finally {
  ADAPTERS.doubao.chat = originalDoubaoChat
}

rmSync(tempDir, { recursive: true, force: true })
console.log("AI multi-account credential storage, encryption, routing and shared quota gates passed")
