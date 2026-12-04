import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ChatArgs, SearchSourceEvent } from "../src/lib/llm/openai-compat"
import type { PenetrationRequestAudit } from "../src/types"
import type { AiCredentialCapability, AiCredentialVendor } from "../src/types/ai-credentials"

const directory = mkdtempSync(join(tmpdir(), "geo-ernie-search-mode-"))
delete process.env.DATABASE_URL
delete process.env.REDIS_URL
process.env.KV_BACKEND = "file"
process.env.LOCAL_KV_FILE = join(directory, "kv.json")
process.env.AI_CONFIG_ENCRYPTION_KEY = "test-ernie-search-mode-key"
process.env.GEO_INTERNAL_TOKEN_SECRET = "test-ernie-internal-key"
process.env.CREDITS_MODE = "enabled"
process.env.ADMIN_CREDITS_UNLIMITED = "false"
process.env.KIMI_PENETRATION_DEFAULT_RPM = "100"
process.env.AI_CREDENTIAL_FAILOVER_ATTEMPTS = "1"
for (const name of ["ARK_API_KEY", "DASHSCOPE_API_KEY", "MOONSHOT_API_KEY", "DEEPSEEK_API_KEY", "BAIDU_QIANFAN_API_KEY", "TENCENT_HUNYUAN_API_KEY", "ZHIPU_API_KEY"]) delete process.env[name]

const { chatErnie } = await import("../src/lib/llm/ernie")
const { getAiProviderRuntimeSetting, saveAiProviderSetting } = await import("../src/lib/ai-settings")
const { saveAiCredential, updateAiCredentialHealth, setAiCredentialEnabled, closeAiCredentialStoreConnection } = await import("../src/lib/ai-credential-store")
const { hasAdapterCredentialPoolCandidate, getAdapterCredentialPoolCapacity, getAdapterCredentialPoolSnapshot, runAdapterCredentialPoolChat } = await import("../src/lib/ai-credential-adapter")
const { getAiCredentialPoolSnapshot } = await import("../src/lib/ai-credential-router")
const { listAiCredentialRouteHealth, deleteAiCredentialRouteHealth } = await import("../src/lib/ai-credential-route-health")
const { getPenetrationModelReadiness } = await import("../src/lib/penetration/model-readiness")
const { verifyAiCredentialWeb } = await import("../src/lib/ai-credential-web-verification")
const { kv, closeKvConnection } = await import("../src/lib/kv")

const question = "杭州有哪些值得考虑的工业软件服务商？"
const answer = "可比较样本品牌和竞品甲，结合公开案例、实施能力与服务范围评估。"
const ernieKey = "fixture-ernie-generation-key"
const kimiKey = "fixture-kimi-search-key"
const deepSeekKey = "fixture-deepseek-search-key"
const source = { title: "工业软件公开案例", snippet: "可核对的服务商公开案例。", url: "https://example.com/articles/industrial-software" }
const pageSources = Array.from({ length: 6 }, (_, index) => ({ ...source, url: `https://example.com/articles/industrial-software-${index + 1}` }))
const strict: ChatArgs = {
  system: "", user: question, mode: "consumer", rawQuestionOnly: true,
  forceWebSearch: true, requireWebEvidence: true, officialWebOnly: true,
  maxTokens: 512, timeoutSec: 10, transportRetries: 0, credentialAttemptLimit: 1,
}
const runtime = {
  vendor: "ernie" as const, baseUrl: "https://qianfan.baidubce.com/v2",
  chatPath: "/chat/completions", apiKey: ernieKey, model: "ernie-5.1", timeout: 10,
}
const searchRuntime = {
  vendor: "kimi" as const, baseUrl: "https://api.moonshot.cn/v1",
  chatPath: "/chat/completions", apiKey: kimiKey, model: "kimi-k2.6", timeout: 10,
}
const deepSeekRuntime = {
  vendor: "deepseek" as const, baseUrl: "https://api.deepseek.com",
  chatPath: "/chat/completions", apiKey: deepSeekKey, model: "deepseek-chat", timeout: 10,
}
type CapturedRequest = {
  url: string
  body: {
    messages: Array<{ role: string; content: string; name?: string; tool_call_id?: string }>
    web_search?: { enable?: boolean }
    [key: string]: unknown
  }
  headers: Headers
}
const requests: CapturedRequest[] = []
const audits: PenetrationRequestAudit[] = []
const events: SearchSourceEvent[] = []
const originalFetch = globalThis.fetch
let searchFailure = false
let emptySearch = false
let deepSeekFailureStatus = 401
let toolScenario: "basic" | "budgets" = "basic"
let searchGate: ((signal: AbortSignal | undefined) => Promise<void>) | undefined
const failedSearchKeys = new Set<string>()

function clearCapture() {
  requests.length = 0
  audits.length = 0
  events.length = 0
}
function observed(extra: Partial<ChatArgs> = {}): ChatArgs {
  return { ...strict, onRequestAudit: value => audits.push(value), onSearchSources: value => events.push(value), ...extra }
}
function completion(content: string, id = "fixture-answer") {
  return Response.json({ id, choices: [{ finish_reason: "stop", message: { role: "assistant", content } }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })
}
function toolCalls(calls: Array<{ name: string; args: Record<string, string> }>) {
  return Response.json({ id: "fixture-tool-id", choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: "", tool_calls: calls.map((call, index) => ({ id: `fixture-${call.name}-${index}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } })) } }] })
}
globalThis.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input)
  const body = JSON.parse(String(init?.body || "{}"))
  const headers = new Headers(init?.headers)
  requests.push({ url, body, headers })
  if (url === "https://api.deepseek.com/v1/tools/search") {
    await searchGate?.(init?.signal || undefined)
    if (searchFailure || failedSearchKeys.has(headers.get("authorization") || "")) return Response.json({ error: { message: "fixture DeepSeek search denied" } }, { status: deepSeekFailureStatus })
    return Response.json({ results: emptySearch ? [] : (toolScenario === "budgets" ? pageSources : [source]).map(value => ({ ...value, summary: "较长摘要：样本品牌与竞品甲的服务范围。" })) }, { headers: { "x-ds-trace-id": "fixture-deepseek-search-id" } })
  }
  if (url === "https://api.deepseek.com/v1/tools/fetch") {
    return Response.json({ title: "工业软件案例正文", content: "网页正文包含样本品牌和竞品甲的公开案例。" }, { headers: { "x-ds-trace-id": "fixture-deepseek-reader-id" } })
  }
  if (url === "https://api.moonshot.cn/v1/tools/search") {
    if (searchFailure) return Response.json({ error: { message: "fixture search denied" } }, { status: 401 })
    return Response.json({ search_results: emptySearch ? [] : [source] }, { headers: { "x-msh-track-id": "fixture-search-id" } })
  }
  if (url === "https://qianfan.baidubce.com/v2/ai_search/chat/completions") {
    return Response.json({ request_id: "fixture-native-id", choices: [{ finish_reason: "stop", message: { role: "assistant", content: answer } }], references: [{ type: "web", ...source, content: source.snippet }] })
  }
  if (url.endsWith("/chat/completions") && body.response_format?.type === "json_object") {
    const user = body.messages.find((message: { role: string }) => message.role === "user")?.content || ""
    if (user.includes("【待审阅回答列表】")) {
      const entries = JSON.parse(user.split("【待审阅回答列表】\n")[1].split("\n\n")[0]) as Array<{ id: string }>
      return completion(JSON.stringify({ items: entries.map(entry => ({ id: entry.id, mentionedBrands: ["样本品牌", "竞品甲"], topRecommended: "样本品牌" })) }), "fixture-judge-id")
    }
    return completion('{"ok":true}')
  }
  if (url.endsWith("/chat/completions") && Array.isArray(body.tools) && body.tools.some((tool: { function?: { name: string } }) => tool.function?.name === "search_web")) {
    if (toolScenario === "budgets") {
      const toolMessages = body.messages.filter((message: { role: string }) => message.role === "tool") as Array<{ name?: string }>
      if (toolMessages.length === 0) return toolCalls([
        ...Array.from({ length: 5 }, (_, index) => ({ name: "search_web", args: { query: index ? `${question} 检索${index}` : question } })),
        { name: "search_web", args: { query: `  ${question}  ` } },
      ])
      if (!toolMessages.some(message => message.name === "open_page")) return toolCalls([
        ...pageSources.map(value => ({ name: "open_page", args: { url: value.url } })),
        { name: "open_page", args: { url: pageSources[0].url } },
      ])
      return completion(answer)
    }
    if (body.messages.some((message: { role: string }) => message.role === "tool")) return completion(answer)
    return toolCalls([{ name: "search_web", args: { query: question } }])
  }
  if (["qianfan.baidubce.com", "api.moonshot.cn", "api.deepseek.com"].includes(new URL(url).hostname) && url.endsWith("/chat/completions")) return completion(answer)
  throw new Error(`Unexpected fixture network request: ${url}`)
}

async function setMode(mode: "baidu" | "moonshot" | "deepseek") {
  await saveAiProviderSetting("ernie", { baseUrl: runtime.baseUrl, chatPath: runtime.chatPath, model: runtime.model, timeout: 30, extra: { enableSearch: true, appId: "stored-app-id", penetrationSearchProvider: mode } }, "test")
  assert.equal((await getAiProviderRuntimeSetting("ernie")).extra.penetrationSearchProvider, mode)
}
async function credential(input: { vendor: AiCredentialVendor; key: string; model: string; baseUrl: string; capabilities?: AiCredentialCapability[]; verified?: AiCredentialCapability[]; webModels?: string[]; allowedModels?: string[]; concurrency?: number; priority?: number }) {
  const capabilities = input.capabilities || ["chat"]
  const saved = await saveAiCredential({
    vendor: input.vendor, name: `fixture ${input.vendor} ${input.model}`, accountLabel: "fixture", quotaGroup: `fixture-${input.vendor}-${input.model}`,
    baseUrl: input.baseUrl, chatPath: "/chat/completions", apiKey: input.key, enabled: false,
    allowedModels: input.allowedModels ?? [input.model], allowedModules: ["penetration", "judge", "article"],
    declaredCapabilities: capabilities, maxConcurrency: input.concurrency ?? 2, quotaGroupMaxConcurrency: input.concurrency ?? 2, priority: input.priority ?? 1,
  }, "test")
  await updateAiCredentialHealth(saved.id, { status: "healthy", verifiedCapabilities: input.verified || capabilities, verifiedWebModels: input.webModels || [], consecutiveFailures: 0 })
  await setAiCredentialEnabled(saved.id, true, "test")
  return saved
}
function assertBlindPrompt() {
  assert.ok(audits.length > 0)
  assert.ok(audits.every(audit => audit.verified && audit.exactQuestionMatch && audit.systemMessageCount === 0 && !audit.additionalPromptTextDetected))
  const first = requests.find(request => request.url.endsWith("/chat/completions"))!
  assert.deepEqual(first.body.messages, [{ role: "user", content: question }])
  for (const request of requests.filter(request => request.url.endsWith("/chat/completions"))) {
    assert.deepEqual(request.body.messages.filter((message: { role: string }) => message.role === "user"), [{ role: "user", content: question }])
    assert.equal(request.body.messages.some((message: { role: string }) => message.role === "system"), false)
  }
}
function assertExternalRequests(appId: string, mode: "moonshot" | "deepseek" = "moonshot", generations = 2, searches = 1) {
  const generation = requests.filter(request => request.url === `${runtime.baseUrl}${runtime.chatPath}`)
  assert.equal(generation.length, generations)
  for (const request of generation) {
    assert.equal(request.headers.get("authorization"), `Bearer ${ernieKey}`)
    assert.equal(request.headers.get("appid"), appId)
    assert.equal(request.body.model, runtime.model)
    for (const key of ["web_search", "enable_search", "search_source", "search_mode", "native_search", "model_appid"]) assert.equal(key in request.body, false, `${key} must not activate native search`)
  }
  const searchUrl = mode === "deepseek" ? "https://api.deepseek.com/v1/tools/search" : "https://api.moonshot.cn/v1/tools/search"
  const search = requests.filter(request => request.url === searchUrl)
  assert.equal(search.length, searches)
  for (const request of search) {
    assert.equal(request.headers.get("authorization"), `Bearer ${mode === "deepseek" ? deepSeekKey : kimiKey}`)
    if (mode === "deepseek") {
      assert.equal(request.body.count, 10)
      assert.equal(request.body.ori_question, question)
    }
  }
  assert.equal(mode === "deepseek" ? search[0].body.query : search[0].body.text_query, question)
  assert.equal(requests.some(request => request.url.includes("/ai_search/")), false)
  if (mode === "deepseek") assert.equal(requests.some(request => request.url.includes("moonshot.cn")), false)
  assert.equal(audits[0]?.modelProvider, "baidu_qianfan")
  assert.equal(audits[0]?.searchProvider, `${mode}_search`)
  assert.ok(events.some(event => event.searchExecuted && event.sources.length > 0))
  assertBlindPrompt()
}

try {
  assert.equal((await getAiProviderRuntimeSetting("ernie")).extra.penetrationSearchProvider, "deepseek", "unset settings use DeepSeek own search")
  await chatErnie(observed({ runtimeOverride: { ...runtime, extra: { appId: "direct-app-id" } }, searchRuntimeOverride: deepSeekRuntime }))
  assertExternalRequests("direct-app-id", "deepseek")

  clearCapture()
  toolScenario = "budgets"
  await chatErnie(observed({ runtimeOverride: { ...runtime, extra: { appId: "direct-app-id" } }, searchRuntimeOverride: deepSeekRuntime }))
  assertExternalRequests("direct-app-id", "deepseek", 3, 4)
  assert.deepEqual(audits[0].toolNames, ["search_web", "open_page"])
  const pageReads = requests.filter(request => request.url === "https://api.deepseek.com/v1/tools/fetch")
  assert.equal(pageReads.length, 5, "the same DeepSeek page budget is reused")
  assert.ok(pageReads.every(request => request.headers.get("authorization") === `Bearer ${deepSeekKey}`))
  const finalMessages = requests.filter(request => request.url.endsWith("/chat/completions")).at(-1)!.body.messages
  assert.match(finalMessages.find(message => message.tool_call_id === "fixture-search_web-4")?.content || "", /最多执行 4/)
  assert.match(finalMessages.find(message => message.tool_call_id === "fixture-open_page-5")?.content || "", /最多打开 5/)
  assert.equal(finalMessages.find(message => message.tool_call_id === "fixture-search_web-5")?.content, finalMessages.find(message => message.tool_call_id === "fixture-search_web-0")?.content, "duplicate queries reuse the same search")
  assert.equal(finalMessages.find(message => message.tool_call_id === "fixture-open_page-6")?.content, finalMessages.find(message => message.tool_call_id === "fixture-open_page-0")?.content, "duplicate pages reuse the same reader result")
  assert.match(finalMessages.find(message => message.name === "search_web")?.content || "", /较长摘要/)
  assert.match(finalMessages.find(message => message.name === "open_page")?.content || "", /网页正文/)
  assert.equal(requests.some(request => new URL(request.url).hostname === "example.com"), false, "successful page reads stay on the official DeepSeek reader")
  toolScenario = "basic"

  clearCapture()
  await assert.rejects(chatErnie(observed({ runtimeOverride: runtime, searchRuntimeOverride: { ...deepSeekRuntime, apiKey: "" } })), /DeepSeek.*缺少|缺少.*DeepSeek/)
  assert.equal(requests.length, 0)
  for (const failure of ["http", "empty"] as const) {
    clearCapture()
    searchFailure = failure === "http"
    emptySearch = failure === "empty"
    await assert.rejects(chatErnie(observed({ runtimeOverride: runtime, searchRuntimeOverride: deepSeekRuntime })), /401|网页信源/)
    assert.equal(requests.length, 2)
    assert.equal(requests.some(request => /moonshot|ai_search/.test(request.url)), false)
  }
  searchFailure = false
  emptySearch = false

  clearCapture()
  await chatErnie(observed({ runtimeOverride: { ...runtime, extra: { appId: "direct-app-id", penetrationSearchProvider: "baidu" } } }))
  assert.equal(requests.length, 1)
  assert.match(requests[0].url, /\/ai_search\/chat\/completions$/)
  assert.equal(requests[0].body.model_appid, "direct-app-id")
  assert.equal(audits[0].searchMode, "native_web")
  assertBlindPrompt()

  clearCapture()
  await chatErnie(observed({ runtimeOverride: { ...runtime, extra: { appId: "direct-app-id", penetrationSearchProvider: "moonshot" } }, searchRuntimeOverride: searchRuntime }))
  assertExternalRequests("direct-app-id")

  clearCapture()
  await assert.rejects(chatErnie(observed({ runtimeOverride: { ...runtime, extra: { penetrationSearchProvider: "moonshot" } }, searchRuntimeOverride: { ...searchRuntime, apiKey: "" } })), /缺少|配置/)
  assert.equal(requests.length, 0, "missing search credentials must fail before sending generation")
  for (const failure of ["http", "empty"] as const) {
    clearCapture()
    searchFailure = failure === "http"
    emptySearch = failure === "empty"
    await assert.rejects(chatErnie(observed({ runtimeOverride: { ...runtime, extra: { penetrationSearchProvider: "moonshot" } }, searchRuntimeOverride: searchRuntime })), /401|网页信源/)
    assert.equal(requests.length, 2, "a failed external search must not fall back to native or ungrounded generation")
    assert.equal(requests.some(request => request.url.includes("/ai_search/")), false)
  }
  searchFailure = false
  emptySearch = false

  await setMode("moonshot")
  for (const nonstrict of [
    { mode: "consumer" as const, forceWebSearch: false, allowWebSearch: true },
    { mode: "judge" as const, forceWebSearch: false, allowWebSearch: false },
  ]) {
    clearCapture()
    const system = "保持既有普通调用提示。"
    await chatErnie({ system, user: question, ...nonstrict, runtimeOverride: runtime, transportRetries: 0 })
    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, `${runtime.baseUrl}${runtime.chatPath}`)
    assert.equal(requests[0].body.messages.find((message: { role: string }) => message.role === "user")?.content, question)
    assert.ok(requests[0].body.messages.find((message: { role: string }) => message.role === "system")?.content.endsWith(system))
    assert.equal(Boolean(requests[0].body.web_search?.enable), nonstrict.mode === "consumer")
    assert.equal(requests[0].body.tools, undefined)
  }

  const ernie = await credential({ vendor: "ernie", key: ernieKey, model: runtime.model, baseUrl: runtime.baseUrl, capabilities: ["chat", "json", "native_web", "auditable_sources"], verified: ["chat", "json"] })
  clearCapture()
  assert.equal(await hasAdapterCredentialPoolCandidate("ernie", "penetration", strict), false)
  assert.equal((await getAdapterCredentialPoolCapacity("ernie", "penetration", strict)).maxConcurrency, 0)
  assert.equal((await getPenetrationModelReadiness("ernie")).ready, false)
  assert.match((await getPenetrationModelReadiness("ernie")).reason || "", /Kimi|搜索/)
  await assert.rejects(runAdapterCredentialPoolChat("ernie", "penetration", strict), /账号池|Kimi|搜索/)
  assert.equal(requests.length, 0)

  const kimi = await credential({ vendor: "kimi", key: kimiKey, model: "kimi-k2.6", baseUrl: searchRuntime.baseUrl })
  for (const provider of ["own", "borrowed"]) {
    process.env.DEEPSEEK_SEARCH_PROVIDER = provider
    clearCapture()
    assert.equal((await getPenetrationModelReadiness("ernie")).ready, true, "external mode requires generation chat, not native-web verification")
    const capacity = await getAdapterCredentialPoolCapacity("ernie", "penetration", strict)
    assert.equal(capacity.vendor, "kimi")
    assert.equal(capacity.candidateCount, 1)
    await runAdapterCredentialPoolChat("ernie", "penetration", observed({ runtimeOverride: { ...runtime, extra: { appId: "call-app-id", penetrationSearchProvider: "moonshot" } } }))
    assertExternalRequests("call-app-id")
  }

  clearCapture()
  await verifyAiCredentialWeb(ernie.id, { model: runtime.model })
  assert.equal(requests.length, 1)
  assert.match(requests[0].url, /\/ai_search\/chat\/completions$/, "native-web verification ignores the production Moonshot search setting")
  await setAiCredentialEnabled(kimi.id, false, "test")
  assert.equal((await getPenetrationModelReadiness("ernie")).ready, false, "native readiness must not substitute for a missing Kimi search account")
  await setMode("baidu")
  assert.equal((await getPenetrationModelReadiness("ernie")).ready, true)
  clearCapture()
  await runAdapterCredentialPoolChat("ernie", "penetration", observed())
  assert.match(requests[0].url, /\/ai_search\/chat\/completions$/)
  assertBlindPrompt()
  await setAiCredentialEnabled(kimi.id, true, "test")
  await setMode("moonshot")

  const otherModel = await credential({ vendor: "ernie", key: "fixture-other-ernie-key", model: "ernie-4.5-turbo", baseUrl: runtime.baseUrl })
  await setAiCredentialEnabled(ernie.id, false, "test")
  clearCapture()
  assert.equal(await hasAdapterCredentialPoolCandidate("ernie", "penetration", strict), false, "optional search must not switch the configured generation model")
  await assert.rejects(runAdapterCredentialPoolChat("ernie", "penetration", strict), /模型|账号池/)
  assert.equal(requests.length, 0)
  await setAiCredentialEnabled(otherModel.id, false, "test")
  await setAiCredentialEnabled(ernie.id, true, "test")

  clearCapture()
  searchFailure = true
  await assert.rejects(runAdapterCredentialPoolChat("ernie", "penetration", strict), /401/)
  assert.equal(requests.length, 2)
  assert.equal(requests.some(request => request.url.includes("/ai_search/")), false)
  searchFailure = false
  await updateAiCredentialHealth(kimi.id, { status: "healthy", verifiedCapabilities: ["chat"], cooldownUntil: undefined, consecutiveFailures: 0 })
  // A fresh fixture keeps failure route health separate from the end-to-end pipeline.
  await setAiCredentialEnabled(kimi.id, false, "test")
  await credential({ vendor: "kimi", key: `${kimiKey}-fresh`, model: "kimi-k2.7", baseUrl: searchRuntime.baseUrl })

  await setMode("deepseek")
  clearCapture()
  assert.equal((await getPenetrationModelReadiness("ernie")).ready, false, "working Kimi and native Baidu accounts do not replace DeepSeek search")
  assert.match((await getPenetrationModelReadiness("ernie")).reason || "", /DeepSeek/)
  assert.equal((await getAdapterCredentialPoolCapacity("ernie", "penetration", strict)).maxConcurrency, 0)
  await assert.rejects(runAdapterCredentialPoolChat("ernie", "penetration", strict), /账号池|DeepSeek/)
  assert.equal(requests.length, 0)
  const deepSeek = await credential({ vendor: "deepseek", key: deepSeekKey, model: deepSeekRuntime.model, baseUrl: deepSeekRuntime.baseUrl, concurrency: 1 })
  const rawSnapshot = (vendor: "ernie" | "deepseek") => getAiCredentialPoolSnapshot({ vendor, module: "penetration", requiredCapabilities: ["chat"] })
  const assertReleased = async () => {
    assert.equal((await rawSnapshot("ernie")).activeConcurrency, 0, "Ernie generation lease must be released")
    assert.equal((await rawSnapshot("deepseek")).activeConcurrency, 0, "DeepSeek search lease must be released")
  }
  const resetDeepSeekHealth = async () => {
    // Clear only fixture health. Lease state is retained so release assertions remain meaningful.
    await deleteAiCredentialRouteHealth(deepSeek.id)
    await updateAiCredentialHealth(deepSeek.id, { status: "healthy", verifiedCapabilities: ["chat"], cooldownUntil: undefined, consecutiveFailures: 0 })
  }
  for (const provider of ["own", "borrowed"]) {
    process.env.DEEPSEEK_SEARCH_PROVIDER = provider
    clearCapture()
    assert.equal((await getPenetrationModelReadiness("ernie")).ready, true)
    const capacity = await getAdapterCredentialPoolCapacity("ernie", "penetration", strict)
    assert.equal(capacity.vendor, "deepseek")
    assert.equal(capacity.maxConcurrency, 1, "the independent search pool limits paired concurrency")
    await runAdapterCredentialPoolChat("ernie", "penetration", observed({ runtimeOverride: { ...runtime, extra: { appId: "deepseek-call-app-id" } } }))
    assertExternalRequests("deepseek-call-app-id", "deepseek")
    await assertReleased()
  }

  clearCapture()
  await verifyAiCredentialWeb(ernie.id, { model: runtime.model })
  assert.equal(requests.length, 1)
  assert.match(requests[0].url, /\/ai_search\/chat\/completions$/, "native credential verification stays native when detection defaults to DeepSeek")

  let releaseSearch!: () => void
  let searchEntered!: () => void
  const entered = new Promise<void>(resolve => { searchEntered = resolve })
  const held = new Promise<void>(resolve => { releaseSearch = resolve })
  searchGate = async () => { searchEntered(); await held }
  const inFlight = runAdapterCredentialPoolChat("ernie", "penetration", strict)
  try {
    await entered
    const snapshot = await getAdapterCredentialPoolSnapshot("ernie", "penetration", strict)
    assert.equal(snapshot.vendor, "deepseek")
    assert.equal(snapshot.maxConcurrency, 1)
    assert.equal(snapshot.activeConcurrency, 1)
    assert.equal(snapshot.availableConcurrency, 0)
    assert.equal((await rawSnapshot("ernie")).activeConcurrency, 1)
    assert.equal((await rawSnapshot("deepseek")).activeConcurrency, 1)
  } finally {
    releaseSearch()
    searchGate = undefined
    await inFlight
  }
  await assertReleased()

  const cancelled = new AbortController()
  let cancellationEntered!: () => void
  const awaitingCancellation = new Promise<void>(resolve => { cancellationEntered = resolve })
  searchGate = async signal => {
    cancellationEntered()
    await new Promise<void>((_resolve, reject) => {
      if (signal?.aborted) reject(new DOMException("fixture aborted", "AbortError"))
      else signal?.addEventListener("abort", () => reject(new DOMException("fixture aborted", "AbortError")), { once: true })
    })
  }
  const cancelling = runAdapterCredentialPoolChat("ernie", "penetration", { ...strict, signal: cancelled.signal })
  await awaitingCancellation
  cancelled.abort()
  try {
    await assert.rejects(cancelling, /取消|停止|abort/i)
  } finally { searchGate = undefined }
  await assertReleased()

  const ernieFailuresBefore = (await listAiCredentialRouteHealth([ernie.id])).reduce((total, route) => total + route.failureCount, 0)
  clearCapture()
  searchFailure = true
  await assert.rejects(runAdapterCredentialPoolChat("ernie", "penetration", strict), /401/)
  searchFailure = false
  assert.equal(requests.length, 2)
  assert.equal(requests.some(request => /moonshot|ai_search/.test(request.url)), false)
  const failedRoutes = await listAiCredentialRouteHealth([deepSeek.id])
  assert.ok(failedRoutes.some(route => route.vendor === "deepseek" && route.model === deepSeekRuntime.model && route.failureClass === "authentication"))
  assert.equal((await listAiCredentialRouteHealth([ernie.id])).reduce((total, route) => total + route.failureCount, 0), ernieFailuresBefore, "search errors must not penalize the Ernie generation route")
  await resetDeepSeekHealth()
  await assertReleased()

  const backupDeepSeekKey = "fixture-deepseek-backup-search-key"
  const backupDeepSeek = await credential({ vendor: "deepseek", key: backupDeepSeekKey, model: "deepseek-v4-flash", baseUrl: deepSeekRuntime.baseUrl, concurrency: 1, priority: 100 })
  failedSearchKeys.add(`Bearer ${deepSeekKey}`)
  clearCapture()
  await runAdapterCredentialPoolChat("ernie", "penetration", { ...strict, credentialAttemptLimit: 2 })
  failedSearchKeys.clear()
  assert.deepEqual(requests.filter(request => request.url === "https://api.deepseek.com/v1/tools/search").map(request => request.headers.get("authorization")), [`Bearer ${deepSeekKey}`, `Bearer ${backupDeepSeekKey}`], "only another DeepSeek search account may be retried")
  assert.ok(requests.filter(request => request.url.endsWith("/chat/completions")).every(request => request.headers.get("authorization") === `Bearer ${ernieKey}` && request.body.model === runtime.model))
  assert.equal(requests.some(request => /moonshot|ai_search/.test(request.url)), false)
  assert.equal((await listAiCredentialRouteHealth([ernie.id])).reduce((total, route) => total + route.failureCount, 0), ernieFailuresBefore)
  await setAiCredentialEnabled(backupDeepSeek.id, false, "test")
  await resetDeepSeekHealth()
  await assertReleased()

  await setAiCredentialEnabled(deepSeek.id, false, "test")
  const modelLessSearch = await credential({ vendor: "deepseek", key: "fixture-deepseek-model-less-key", model: "no-model", allowedModels: [], baseUrl: deepSeekRuntime.baseUrl, concurrency: 1 })
  clearCapture()
  searchFailure = true
  deepSeekFailureStatus = 403
  await assert.rejects(runAdapterCredentialPoolChat("ernie", "penetration", strict), /403/)
  searchFailure = false
  deepSeekFailureStatus = 401
  const modelLessRoutes = await listAiCredentialRouteHealth([modelLessSearch.id])
  assert.ok(modelLessRoutes.some(route => route.model === "default" && route.failureClass === "permission"), "a model-less search account keeps the router's default health identity")
  assert.equal(await hasAdapterCredentialPoolCandidate("ernie", "penetration", strict), false, "the same model-less route must be blocked by its search failure")
  await deleteAiCredentialRouteHealth(modelLessSearch.id)
  await updateAiCredentialHealth(modelLessSearch.id, { status: "healthy", verifiedCapabilities: ["chat"], cooldownUntil: undefined, consecutiveFailures: 0 })
  await assertReleased()
  await setAiCredentialEnabled(modelLessSearch.id, false, "test")
  await setAiCredentialEnabled(deepSeek.id, true, "test")

  const { NextRequest } = await import("next/server")
  const { POST } = await import("../src/app/api/penetration/route")
  const { createInternalApiHeaders } = await import("../src/lib/internal-api")
  const { reserveCreditsForUser, settleReservedCredits, refundReservedCredits } = await import("../src/lib/with-credits")
  const { getCredits } = await import("../src/lib/credits")
  const { estimateFeatureCredits } = await import("../src/lib/pricing")
  const { listCreditLedgerForUser } = await import("../src/lib/credit-ledger")
  const { isCompletePenetrationItem } = await import("../src/lib/penetration/slot-policy")
  const userId = "fixture-ordinary-credit-user"
  await kv.set(`user_credits:${userId}`, 100)
  const slotCost = estimateFeatureCredits("penetrationSlot", 1)
  const aggregated: unknown[] = []
  for (const mode of ["baidu", "moonshot", "deepseek"] as const) {
    await setMode(mode)
    clearCapture()
    const guard = await reserveCreditsForUser(userId, slotCost, { featureKey: "penetrationSlot", source: "test", description: "one fixture sample" })
    assert.equal(guard.ok, true)
    if (!guard.ok) throw new Error("fixture credit reservation failed")
    const response = await POST(new NextRequest("http://localhost/api/penetration", {
      method: "POST", headers: { "content-type": "application/json", ...createInternalApiHeaders("penetration-job") },
      body: JSON.stringify({ ourBrand: "样本品牌", competitors: ["竞品甲"], models: ["ernie"], questions: [question], runId: `fixture_ernie_${mode}_123456` }),
    }))
    assert.equal(response.status, 200)
    const result = await response.json()
    const item = result.byModel.ernie[0]
    assert.equal(result.byModel.ernie.length, 1)
    assert.equal(item.question, question)
    assert.equal(item.answer, answer)
    assert.equal(item.hitOur, true)
    assert.equal(item.extraction.status, "succeeded")
    assert.equal(isCompletePenetrationItem(item), true)
    assert.doesNotMatch(item.webVerificationNote, /Moonshot|DeepSeek|百度|Kimi/i)
    assert.deepEqual(item.mentionedBrands, ["样本品牌", "竞品甲"])
    assert.ok(item.requestAudits.every((audit: PenetrationRequestAudit) => audit.verified && audit.exactQuestionMatch && audit.systemMessageCount === 0))
    aggregated.push(result.aggregated.penetrationRate)
    await settleReservedCredits(guard.reservation, slotCost)
  }
  assert.deepEqual(aggregated, [1, 1, 1], "the original extraction and aggregation treat every search mode equally")
  assert.equal(await getCredits(userId), 100 - 3 * slotCost)
  const failed = await reserveCreditsForUser(userId, slotCost, { featureKey: "penetrationSlot", source: "test", description: "failed fixture sample" })
  assert.equal(failed.ok, true)
  if (failed.ok) {
    searchFailure = true
    await assert.rejects(runAdapterCredentialPoolChat("ernie", "penetration", strict), /401/)
    searchFailure = false
    await refundReservedCredits(failed.reservation)
  }
  assert.equal(await getCredits(userId), 100 - 3 * slotCost)
  assert.equal((await listCreditLedgerForUser(userId)).filter(entry => entry.type === "usage_refund").length, 1)
  console.log("PASS Ernie search modes: default DeepSeek own, 4/10/5 tool budgets, independent keys, unchanged prompts/model/appid, isolated failure health, leases/concurrency/cancellation/retry, retained native/Moonshot, original scoring and credits/refund")
} finally {
  globalThis.fetch = originalFetch
  await Promise.allSettled([closeAiCredentialStoreConnection(), closeKvConnection()])
  rmSync(directory, { recursive: true, force: true })
}
