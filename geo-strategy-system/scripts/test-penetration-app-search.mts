import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ChatArgs, LlmTokenUsage, SearchSourceEvent } from "../src/lib/llm/openai-compat"
import type { PenetrationRequestAudit } from "../src/types"

// Question detection keeps each generation vendor and uses its configured
// search route. All HTTP is mocked; no provider credentials or billing are used.

const tempDir = mkdtempSync(join(tmpdir(), "geo-app-search-"))
delete process.env.DATABASE_URL
delete process.env.DEEPSEEK_SEARCH_PROVIDER
process.env.KV_BACKEND = "file"
process.env.LOCAL_KV_FILE = join(tempDir, "kv.json")
process.env.AI_CONFIG_ENCRYPTION_KEY = "test-app-search-encryption-key"
process.env.GEO_INTERNAL_TOKEN_SECRET = "test-app-search-internal-key"
process.env.KIMI_PENETRATION_DEFAULT_RPM = "100"
process.env.DEEPSEEK_API_KEY = "test-static-deepseek-key"

const originalFetch = globalThis.fetch
const calls: Array<{ url: string; body: Record<string, unknown>; method?: string; headers: Headers }> = []
let yuanbaoError: { Code: string; Message: string } | null = null
let failureMode: "search-error" | "search-empty" | "search-no-trace" | "unsearched-answer" | "empty-answer" | null = null
const questionVendors = [
  { vendor: "doubao", baseUrl: "https://ark.cn-beijing.volces.com/api/v3", model: "doubao-seed-2-1-pro-260628", provider: "volcengine_ark" },
  { vendor: "kimi", baseUrl: "https://api.moonshot.cn/v1", model: "kimi-k2.6", provider: "moonshot" },
  { vendor: "qwen", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus", provider: "alibaba_dashscope" },
] as const

function json(body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json", ...headers } })
}

function chatTurn(messages: Array<{ role: string }>, id: string, answer: string, toolTurnFinish = "tool_calls", reasoningContent?: string) {
  const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
  // First turn searches; once a tool result is in, answer.
  if (!messages.some(message => message.role === "tool")) {
    return json({
      id: `${id}-tool`,
      usage,
      choices: [{
        finish_reason: toolTurnFinish,
        message: {
          role: "assistant",
          content: toolTurnFinish === "stop" ? "我先搜索一下。" : "",
          ...(reasoningContent ? { reasoning_content: reasoningContent } : {}),
          tool_calls: [{ id: `${id}-call`, type: "function", function: { name: "search_web", arguments: JSON.stringify({ query: "监理公司 排名" }) } }],
        },
      }],
    })
  }
  return json({ id: `${id}-answer`, usage, choices: [{ finish_reason: "stop", message: { role: "assistant", content: answer } }] })
}

globalThis.fetch = async (input, init) => {
  const url = String(input)
  const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>
  calls.push({ url, body, method: init?.method, headers: new Headers(init?.headers) })
  if (url === "https://api.deepseek.com/v1/tools/search") {
    if (failureMode === "search-error") return new Response(JSON.stringify({ error: { message: "search permission denied" } }), { status: 403 })
    return json({
      results: failureMode === "search-empty" ? [] : [{
        title: "2026 监理公司榜单",
        url: "https://example.com/deepseek-rank",
        snippet: "短摘要",
        summary: "长摘要：上海建科、浙江江南位列前茅。",
      }],
    }, failureMode === "search-no-trace" ? {} : { "x-ds-trace-id": "ds-trace-1" })
  }
  if (url === "https://api.deepseek.com/chat/completions") {
    return chatTurn(body.messages as Array<{ role: string }>, "deepseek", "DeepSeek 用自家搜索的回答")
  }
  const generation = questionVendors.find(item => url === `${item.baseUrl}/chat/completions`)
  if (generation) {
    const thinkingOnly = body.model === "qwen3.7-max-preview" || body.model === "qwen3.7-max-2026-05-17"
    if (thinkingOnly && body.enable_thinking !== true) {
      return new Response(JSON.stringify({ error: {
        code: "InvalidParameter", message: "The value of the enable_thinking parameter is restricted to True.",
      } }), { status: 400, headers: { "Content-Type": "application/json" } })
    }
    if (thinkingOnly && body.tool_choice !== "auto" && body.tool_choice !== "none") {
      return new Response(JSON.stringify({ error: {
        code: "InvalidParameter", message: "Thinking mode does not support forced tool_choice.",
      } }), { status: 400, headers: { "Content-Type": "application/json" } })
    }
    if (!body.tools || failureMode === "unsearched-answer") {
      return json({ id: `${generation.vendor}-plain`, choices: [{ finish_reason: "stop", message: { role: "assistant", content: "普通生成回答" } }] })
    }
    return chatTurn(body.messages as Array<{ role: string }>, generation.vendor,
      failureMode === "empty-answer" ? "" : `${generation.vendor} 原厂模型的联网回答`, "tool_calls",
      thinkingOnly ? "需要先查询公开监理项目资料。" : undefined)
  }
  if (url === "https://api.wsa.cloud.tencent.com/SearchPro") {
    if (yuanbaoError) return json({ Response: { Error: yuanbaoError, RequestId: "wsa-error" } })
    return json({
      Response: {
        RequestId: "wsa-request-1",
        Pages: [JSON.stringify({
          title: "工程监理十大品牌",
          url: "https://example.com/yuanbao-rank",
          passage: "元宝搜索摘要",
          content: "元宝搜索动态摘要：中咨、公诚。",
          date: "2026-10-01",
        })],
      },
    })
  }
  if (url === "https://tokenhub.tencentmaas.com/v1/chat/completions") {
    // hy3 marks a turn that calls tools as finished.
    return chatTurn(body.messages as Array<{ role: string }>, "hunyuan", "元宝用元宝搜索的回答", "stop")
  }
  throw new Error(`unexpected request ${url}`)
}

const { saveAiCredential, setAiCredentialEnabled, updateAiCredentialHealth, getAiCredentialRuntime } = await import("../src/lib/ai-credential-store")
const { runAdapterCredentialPoolChat, getAdapterCredentialPoolCapacity } = await import("../src/lib/ai-credential-adapter")
const { verifyAiCredentialChat } = await import("../src/lib/ai-credential-verification")
const { classifyAiCredentialFailure } = await import("../src/lib/ai-credential-failure-classifier")
const { ADAPTERS } = await import("../src/lib/llm")
const { getPenetrationModelReadiness } = await import("../src/lib/penetration/model-readiness")

const strictArgs = {
  system: "",
  mode: "consumer" as const,
  forceWebSearch: true,
  rawQuestionOnly: true,
  requireWebEvidence: true,
  officialWebOnly: true,
}

async function enabledCredential(input: Parameters<typeof saveAiCredential>[0], health: Parameters<typeof updateAiCredentialHealth>[1]) {
  const saved = await saveAiCredential(input, "app-search-test")
  await updateAiCredentialHealth(saved.id, health)
  await setAiCredentialEnabled(saved.id, true, "app-search-test")
  return saved
}

try {
  const deepseek = await enabledCredential({
    vendor: "deepseek",
    name: "DeepSeek 1号",
    accountLabel: "1号",
    quotaGroup: "deepseek-1",
    baseUrl: "https://api.deepseek.com",
    chatPath: "/chat/completions",
    apiKey: "test-deepseek-key",
    enabled: false,
    priority: 1,
    maxConcurrency: 2,
    quotaGroupMaxConcurrency: 2,
    allowedModels: ["deepseek-chat"],
    allowedModules: ["penetration"],
    declaredCapabilities: ["chat", "json"],
  }, { status: "healthy", verifiedCapabilities: ["chat", "json"], consecutiveFailures: 0 })

  for (const { vendor, baseUrl, model } of questionVendors) {
    await enabledCredential({
      vendor, name: `${vendor} 生成账号`, accountLabel: `${vendor} 生成账号`, quotaGroup: `${vendor}-generation`,
      baseUrl, chatPath: "/chat/completions", apiKey: `test-${vendor}-generation-key`, enabled: false,
      priority: 1, maxConcurrency: 3, quotaGroupMaxConcurrency: 3,
      allowedModels: [model], allowedModules: ["penetration", "article"], declaredCapabilities: ["chat"],
    }, { status: "healthy", verifiedCapabilities: ["chat"], consecutiveFailures: 0 })
  }

  await enabledCredential({
    vendor: "hunyuan",
    name: "混元 1号",
    accountLabel: "1号",
    quotaGroup: "hunyuan-1",
    baseUrl: "https://tokenhub.tencentmaas.com/v1",
    chatPath: "/chat/completions",
    apiKey: "test-tokenhub-key",
    enabled: false,
    priority: 1,
    maxConcurrency: 3,
    quotaGroupMaxConcurrency: 3,
    allowedModels: ["hy3"],
    allowedModules: ["penetration"],
    declaredCapabilities: ["chat", "native_web", "auditable_sources"],
  }, { status: "healthy", verifiedCapabilities: ["chat", "native_web", "auditable_sources"], verifiedWebModels: ["hy3"], consecutiveFailures: 0 })

  // DeepSeek searches with its own engine and needs no search account.
  {
    const events: SearchSourceEvent[] = []
    const audits: PenetrationRequestAudit[] = []
    const answer = await runAdapterCredentialPoolChat("deepseek", "penetration", {
      ...strictArgs,
      user: "有哪些监理公司实力比较强？",
      onSearchSources: event => events.push(event),
      onRequestAudit: audit => audits.push(audit),
    })
    assert.equal(answer, "DeepSeek 用自家搜索的回答")
    assert.equal(audits[0]?.searchProvider, "deepseek_search")
    const search = calls.find(call => call.url.endsWith("/v1/tools/search"))
    assert.equal(search?.body.ori_question, "有哪些监理公司实力比较强？", "the question helps DeepSeek read the query")
    const sourced = events.find(event => event.sources.length > 0)
    assert.equal(sourced?.providerRequestId, "ds-trace-1")
    assert.equal(sourced?.sources[0]?.snippet, "短摘要", "the report keeps the short snippet")
    const toolMessage = (calls.filter(call => call.url.endsWith("/chat/completions") && call.url.includes("deepseek")).at(-1)
      ?.body.messages as Array<{ role: string; content: string }>).find(message => message.role === "tool")
    assert.match(toolMessage?.content || "", /长摘要/, "the model reads the long summary")
  }

  // Each strict detection path runs its original generation model and the
  // actual DeepSeek search transport, including authenticated request bodies.
  for (const { vendor, baseUrl, model, provider } of questionVendors) {
    const question = "浙江有哪些监理公司？\n请按桥梁经验比较。"
    calls.length = 0
    const events: SearchSourceEvent[] = []
    const audits: PenetrationRequestAudit[] = []
    const usage: LlmTokenUsage[] = []
    assert.equal((await getPenetrationModelReadiness(vendor)).ready, true,
      "chat-verified generation accounts need no native search verification")
    const capacity = await getAdapterCredentialPoolCapacity(vendor, "penetration", strictArgs)
    assert.equal(capacity.maxConcurrency, 2, "the shared search pool limits generation concurrency")
    const answer = await runAdapterCredentialPoolChat(vendor, "penetration", {
      ...strictArgs, user: question, temperature: 0, seed: 7, maxTokens: 400,
      userLocation: { region: "浙江", city: "杭州" },
      onSearchSources: event => events.push(event), onRequestAudit: audit => audits.push(audit),
      onUsage: event => usage.push(event),
    })
    assert.equal(answer, `${vendor} 原厂模型的联网回答`)
    assert.equal(usage.length, 2, "each generation turn reports token usage once")
    assert.equal(usage.reduce((total, event) => total + event.totalTokens, 0), 30)
    assert.deepEqual(calls.map(call => call.url), [
      `${baseUrl}/chat/completions`, "https://api.deepseek.com/v1/tools/search", `${baseUrl}/chat/completions`,
    ])
    const [first, search, final] = calls
    for (const generation of [first!, final!]) {
      assert.equal(generation.method, "POST")
      assert.equal(generation.headers.get("authorization"), `Bearer test-${vendor}-generation-key`)
      assert.equal(generation.body.model, model)
      assert.equal(generation.body.enable_search, undefined)
      assert.equal(generation.body.search_options, undefined)
      const messages = generation.body.messages as Array<{ role: string; content: string }>
      assert.deepEqual(messages.filter(message => message.role === "user"), [{ role: "user", content: question }])
      assert.equal(messages.some(message => message.role === "system" || message.role === "developer"), false)
    }
    assert.deepEqual(first?.body.messages, [{ role: "user", content: question }])
    assert.deepEqual(first?.body.tool_choice, vendor === "qwen"
      ? { type: "function", function: { name: "search_web" } } : "required")
    assert.equal(final?.body.tool_choice, "auto")
    const toolNames = (first?.body.tools as Array<{ function?: { name: string } }>).map(tool => tool.function?.name)
    assert.deepEqual(toolNames, ["search_web", "open_page"])
    assert.equal(first?.body.seed, 7)
    assert.equal(first?.body.max_tokens, 400)
    if (vendor === "qwen") assert.equal(first?.body.enable_thinking, false)
    else assert.deepEqual(first?.body.thinking, { type: "disabled" })
    assert.equal(search?.method, "POST")
    assert.equal(search?.headers.get("authorization"), "Bearer test-deepseek-key")
    assert.deepEqual(search?.body, { query: "监理公司 排名", count: 10, ori_question: question })
    const finalMessages = final?.body.messages as Array<{ role: string; content: string }>
    assert.match(finalMessages.find(message => message.role === "tool")?.content || "", /长摘要/)
    assert.equal(audits.length, 1)
    assert.equal(audits[0]?.modelProvider, provider)
    assert.equal(audits[0]?.model, model)
    assert.equal(audits[0]?.searchProvider, "deepseek_search")
    assert.equal(audits[0]?.searchMode, "external_tool_web")
    assert.equal(audits[0]?.verified, true)
    assert.equal(audits[0]?.exactQuestionMatch, true)
    assert.deepEqual(audits[0]?.messageRoles, ["user"])
    const sourced = events.find(event => event.sources.length > 0)
    assert.equal(sourced?.providerRequestId, "ds-trace-1")
    assert.equal(sourced?.searchExecuted, true)
    assert.equal(sourced?.mode, "external_tool_web")
    assert.equal(sourced?.sources[0]?.url, "https://example.com/deepseek-rank")

    // Ordinary article generation still uses the original vendor directly.
    calls.length = 0
    assert.equal(await runAdapterCredentialPoolChat(vendor, "article", {
      system: "按指定格式生成。", user: "生成一段简介。", mode: "consumer", allowWebSearch: false,
    }), "普通生成回答")
    assert.deepEqual(calls.map(call => call.url), [`${baseUrl}/chat/completions`])
    assert.equal(calls[0]?.body.model, model)
    assert.ok((calls[0]?.body.messages as Array<{ role: string; content: string }>).some(
      message => message.role === "system" && message.content.includes("按指定格式生成。"),
    ))

    // Search errors, untraceable evidence and unsearched/empty answers remain
    // failures. They never switch to native search, another provider or self-answer.
    const directArgs: ChatArgs = {
      ...strictArgs, user: question, penetrationSearchProvider: "deepseek", transportRetries: 0,
      runtimeOverride: { vendor, baseUrl, chatPath: "/chat/completions", apiKey: `test-${vendor}-generation-key`, model },
      searchRuntimeOverride: { vendor: "deepseek", baseUrl: "https://api.deepseek.com", chatPath: "/chat/completions", apiKey: "test-deepseek-key", model: "deepseek-chat" },
    }
    for (const searchRuntimeOverride of [
      undefined,
      { ...directArgs.searchRuntimeOverride!, vendor: "kimi" as const },
      { ...directArgs.searchRuntimeOverride!, apiKey: "   " },
    ]) {
      calls.length = 0
      await assert.rejects(ADAPTERS[vendor].chat({ ...directArgs, searchRuntimeOverride }),
        /缺少已分配的 DeepSeek 搜索账号/)
      assert.equal(calls.length, 0, "a static DeepSeek setting cannot substitute for a leased search account")
    }
    for (const [failure, error] of [
      ["search-error", /search permission denied/],
      ["search-empty", /没有返回可点击、可读取的网页信源/],
      ["search-no-trace", /没有返回可审计请求编号/],
      ["unsearched-answer", /没有完成带可审计网址的联网搜索/],
      ["empty-answer", /返回空内容/],
    ] as const) {
      failureMode = failure
      calls.length = 0
      await assert.rejects(ADAPTERS[vendor].chat(directArgs), error)
      assert.ok(calls.every(call => ["https://api.deepseek.com/v1/tools/search", `${baseUrl}/chat/completions`].includes(call.url)))
    }
    failureMode = null
  }

  // The public API's sampling stage is also the worker's /api/penetration
  // entry point. Brand-analysis context stays outside each outgoing question.
  const { NextRequest } = await import("next/server")
  const { POST } = await import("../src/app/api/penetration/route")
  const { createInternalApiHeaders } = await import("../src/lib/internal-api")
  calls.length = 0
  const apiQuestion = "浙江有哪些监理公司？\n请比较桥梁项目经验。"
  const response = await POST(new NextRequest("http://localhost/api/penetration", {
    method: "POST", headers: { "content-type": "application/json", ...createInternalApiHeaders("penetration-job") },
    body: JSON.stringify({
      ourBrand: "PRIVATE_BRAND_SENTINEL", competitors: ["PRIVATE_COMPETITOR_SENTINEL"], brandAliases: ["PRIVATE_ALIAS_SENTINEL"],
      models: questionVendors.map(item => item.vendor), questions: [apiQuestion],
      runId: "fixture_deepseek_search_123456", pipelineStage: "sample",
    }),
  }))
  assert.equal(response.status, 200)
  const result = await response.json()
  assert.equal(result.pipelineStage, "sample")
  assert.deepEqual(result.modelErrors, {})
  for (const { vendor, baseUrl } of questionVendors) {
    const item = result.byModel[vendor]?.[0]
    assert.equal(result.byModel[vendor].length, 1)
    assert.equal(item.question, apiQuestion)
    assert.equal(item.answer, `${vendor} 原厂模型的联网回答`)
    assert.equal(item.webVerified, true)
    assert.equal(item.searchMode, "external_tool_web")
    assert.equal(item.promptPurity, "raw_question_only")
    assert.equal(item.requestAuditVerified, true)
    assert.equal(item.requestAudits[0].searchProvider, "deepseek_search")
    const first = calls.find(call => call.url === `${baseUrl}/chat/completions`)
    assert.deepEqual(first?.body.messages, [{ role: "user", content: apiQuestion }])
  }
  assert.equal(calls.filter(call => call.url === "https://api.deepseek.com/v1/tools/search").length, 3)
  assert.ok(calls.every(call => !/PRIVATE_(?:BRAND|COMPETITOR|ALIAS)_SENTINEL/.test(JSON.stringify(call.body))))

  // Missing search capacity is reported before any generation or native call.
  await setAiCredentialEnabled(deepseek.id, false, "app-search-test")
  for (const { vendor } of questionVendors) {
    calls.length = 0
    const readiness = await getPenetrationModelReadiness(vendor)
    assert.equal(readiness.ready, false)
    assert.match(readiness.reason || "", /DeepSeek 搜索账号/)
    await assert.rejects(runAdapterCredentialPoolChat(vendor, "penetration", {
      ...strictArgs, user: "当前问题", credentialAttemptLimit: 1,
    }), /DeepSeek 搜索账号/)
    assert.equal(calls.length, 0)
  }
  await setAiCredentialEnabled(deepseek.id, true, "app-search-test")

  // Without a Yuanbao search account, Hunyuan keeps TokenHub's own search.
  assert.equal((await getAdapterCredentialPoolCapacity("hunyuan", "penetration", strictArgs)).maxConcurrency, 3)

  const yuanbao = await saveAiCredential({
    vendor: "yuanbao_search",
    name: "元宝搜索 1号",
    accountLabel: "1号",
    quotaGroup: "yuanbao-1",
    baseUrl: "https://api.wsa.cloud.tencent.com",
    chatPath: "/SearchPro",
    apiKey: "test-wsa-key",
    enabled: false,
    priority: 1,
    maxConcurrency: 2,
    quotaGroupMaxConcurrency: 2,
    allowedModels: ["SearchPro"],
    allowedModules: ["penetration"],
    declaredCapabilities: ["native_web", "auditable_sources"],
  }, "app-search-test")
  // The admin's "检测" on a search account runs a real search.
  const verified = await verifyAiCredentialChat(yuanbao.id)
  assert.match(verified.message, /严格联网检测通过/)
  const runtime = await getAiCredentialRuntime(yuanbao.id)
  assert.equal(runtime.healthStatus, "healthy")
  assert.ok(runtime.verifiedCapabilities.includes("native_web"))
  await setAiCredentialEnabled(yuanbao.id, true, "app-search-test")

  // With one, Hunyuan answers through it, capped by the smaller pool.
  {
    assert.equal((await getAdapterCredentialPoolCapacity("hunyuan", "penetration", strictArgs)).maxConcurrency, 2)
    const events: SearchSourceEvent[] = []
    const audits: PenetrationRequestAudit[] = []
    const answer = await runAdapterCredentialPoolChat("hunyuan", "penetration", {
      ...strictArgs,
      user: "工程监理哪家强？",
      onSearchSources: event => events.push(event),
      onRequestAudit: audit => audits.push(audit),
    })
    assert.equal(answer, "元宝用元宝搜索的回答")
    assert.equal(audits[0]?.searchProvider, "yuanbao_search")
    assert.equal(audits[0]?.model, "hy3")
    const search = calls.filter(call => call.url.endsWith("/SearchPro")).at(-1)
    assert.equal(search?.body.Mode, 2)
    assert.equal(search?.body.Cnt, 20)
    assert.equal(events.find(event => event.sources.length > 0)?.providerRequestId, "wsa-request-1")
    const chat = calls.filter(call => call.url.startsWith("https://tokenhub.tencentmaas.com/v1/chat/completions")).at(-1)
    assert.equal(chat?.body.reasoning_effort, "low", "hy3 calls tools only while thinking")
    assert.ok(!calls.some(call => call.url.includes("/v1/responses")), "TokenHub's own search is not used")
  }

  // Tencent Cloud's error codes are read as the account problems they are.
  yuanbaoError = { Code: "ResourceUnavailable", Message: "account in arrears" }
  await assert.rejects(
    runAdapterCredentialPoolChat("hunyuan", "penetration", { ...strictArgs, user: "欠费时的问题", credentialAttemptLimit: 1 }),
    error => classifyAiCredentialFailure(error).failureClass === "billing",
  )
  assert.equal(
    classifyAiCredentialFailure(new Error("元宝搜索鉴权失败 HTTP 401（UnauthorizedOperation），请检查 API Key：x")).failureClass,
    "authentication",
  )

  // These two Qwen models require thinking. The fixture returns the real 400
  // for enable_thinking=false, while qwen-plus above retains its named-tool path.
  for (const model of ["qwen3.7-max-preview", "qwen3.7-max-2026-05-17"]) {
    const qwen = questionVendors.find(item => item.vendor === "qwen")!
    const key = `test-${model}-key`
    const credential = await enabledCredential({
      vendor: "qwen", name: model, accountLabel: model, quotaGroup: model,
      baseUrl: qwen.baseUrl, chatPath: "/chat/completions", apiKey: key, enabled: false,
      allowedModels: [model], allowedModules: ["penetration"], declaredCapabilities: ["chat"],
    }, { status: "healthy", verifiedCapabilities: ["chat"], consecutiveFailures: 0 })
    const question = "哪些监理公司具有桥梁项目经验？"
    const audits: PenetrationRequestAudit[] = []
    const events: SearchSourceEvent[] = []
    calls.length = 0
    assert.equal(await runAdapterCredentialPoolChat("qwen", "penetration", {
      ...strictArgs, user: question, transportRetries: 0, credentialAttemptLimit: 1,
      onRequestAudit: audit => audits.push(audit), onSearchSources: event => events.push(event),
    }), "qwen 原厂模型的联网回答")
    assert.deepEqual(calls.map(call => call.url), [
      `${qwen.baseUrl}/chat/completions`, "https://api.deepseek.com/v1/tools/search", `${qwen.baseUrl}/chat/completions`,
    ], "thinking-only models succeed without a rejected attempt or native fallback")
    const [first, search, final] = calls
    for (const generation of [first!, final!]) {
      assert.equal(generation.body.model, model)
      assert.equal(generation.headers.get("authorization"), `Bearer ${key}`)
      assert.equal(generation.body.enable_thinking, true)
      assert.equal(generation.body.tool_choice, "auto")
      assert.equal(generation.body.enable_search, undefined)
    }
    assert.deepEqual(first?.body.messages, [{ role: "user", content: question }])
    const messages = final?.body.messages as Array<{ role: string; reasoning_content?: string }>
    assert.equal(messages.find(message => message.role === "assistant")?.reasoning_content,
      "需要先查询公开监理项目资料。", "the tool follow-up preserves upstream reasoning")
    assert.equal(search?.body.ori_question, question)
    assert.equal(audits[0]?.model, model)
    assert.equal(audits[0]?.searchProvider, "deepseek_search")
    assert.equal(audits[0]?.verified, true)
    assert.equal(events.find(event => event.searchExecuted)?.providerRequestId, "ds-trace-1")

    failureMode = "unsearched-answer"
    calls.length = 0
    await assert.rejects(ADAPTERS.qwen.chat({
      ...strictArgs, user: question, penetrationSearchProvider: "deepseek", transportRetries: 0,
      runtimeOverride: { vendor: "qwen", baseUrl: qwen.baseUrl, chatPath: "/chat/completions", apiKey: key, model },
      searchRuntimeOverride: { vendor: "deepseek", baseUrl: "https://api.deepseek.com", chatPath: "/chat/completions", apiKey: "test-deepseek-key", model: "deepseek-chat" },
    }), /没有完成带可审计网址的联网搜索/)
    assert.deepEqual(calls.map(call => call.url), [`${qwen.baseUrl}/chat/completions`],
      "auto tool choice still rejects answers without completed search evidence")
    failureMode = null
    await setAiCredentialEnabled(credential.id, false, "app-search-test")
  }

  console.log("Penetration search routes: original generation vendors, DeepSeek search contract, strict failures and Yuanbao passed.")
} finally {
  globalThis.fetch = originalFetch
  rmSync(tempDir, { recursive: true, force: true })
}
