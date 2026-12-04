import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const directory = mkdtempSync(join(tmpdir(), "geo-article-default-"))
delete process.env.DATABASE_URL
delete process.env.REDIS_URL
process.env.KV_BACKEND = "file"
process.env.LOCAL_KV_FILE = join(directory, "kv.json")
process.env.WORKSPACE_STORE = "file"
process.env.WORKSPACE_FILE = join(directory, "workspace.json")
process.env.SYSTEM_OUTPUT_STORE = "file"
process.env.SYSTEM_OUTPUT_FILE = join(directory, "outputs.json")
process.env.GEO_INTERNAL_TOKEN_SECRET = "article-default-test-secret"
process.env.DASHSCOPE_API_KEY = "article-default-test-key"
process.env.DASHSCOPE_MODEL = "qwen-plus"

const {
  chooseDefaultArticleModel,
  normalizeArticleModelProviderKey,
} = await import("../src/lib/article-models")
const {
  DEFAULT_ARTICLE_MODEL,
  DEFAULT_ARTICLE_MODEL_PROVIDER,
  hasExplicitArticleModelSelection,
  isQwenFlashArticleModel,
} = await import("../src/lib/article-model-default")

function provider(
  key: "article" | "doubao" | "deepseek" | "qwen",
  hasApiKey: boolean,
  model: string,
) {
  return {
    key,
    label: key,
    description: "",
    baseUrl: "https://example.com",
    chatPath: "/v1/chat/completions",
    model,
    timeout: 300,
    hasApiKey,
    apiKeyPreview: "",
    extra: {},
    extraFields: [],
    presets: [],
  }
}

assert.equal(normalizeArticleModelProviderKey(undefined), "qwen")
assert.equal(normalizeArticleModelProviderKey("unknown"), "qwen")
assert.equal(normalizeArticleModelProviderKey("qwen"), "qwen")
assert.equal(hasExplicitArticleModelSelection(undefined), false)
assert.equal(hasExplicitArticleModelSelection({ modelProvider: "article" }), false)
assert.equal(hasExplicitArticleModelSelection({ modelProvider: "qwen" }), true)
assert.equal(hasExplicitArticleModelSelection({ modelProvider: "doubao", modelSelectionSource: "default" }), false)
assert.equal(hasExplicitArticleModelSelection({ modelProvider: "doubao", modelSelectionSource: "user" }), true)
assert.equal(hasExplicitArticleModelSelection({
  modelProvider: "article",
  modelSelectionSource: "user",
}), true)

const preferred = chooseDefaultArticleModel({
  providers: [
    provider("article", true, "deepseek-chat"),
    provider("doubao", true, "ep-doubao"),
    provider("qwen", true, "qwen-plus"),
  ],
  gateways: [],
})
assert.deepEqual(preferred, {
  providerKey: "qwen",
  model: "qwen-flash",
  preferredProviderAvailable: true,
})

const fallback = chooseDefaultArticleModel({
  providers: [
    provider("article", true, "deepseek-chat"),
    provider("qwen", false, "qwen-plus"),
  ],
  gateways: [],
})
assert.deepEqual(fallback, {
  providerKey: "article",
  model: "deepseek-chat",
  preferredProviderAvailable: false,
})

const unconfigured = chooseDefaultArticleModel({
  providers: [provider("qwen", false, "qwen-plus")],
  gateways: [],
})
assert.deepEqual(unconfigured, {
  providerKey: "qwen",
  model: "qwen-flash",
  preferredProviderAvailable: false,
})

assert.equal(isQwenFlashArticleModel("qwen", "qwen-flash"), true)
assert.equal(isQwenFlashArticleModel("qwen", "qwen-flash-2025-07-28"), true)
assert.equal(isQwenFlashArticleModel("qwen", "qwen3.7-flash-2026-07-15"), true)
assert.equal(isQwenFlashArticleModel("qwen", "qwen-plus"), false)
assert.equal(isQwenFlashArticleModel("qwen", "qwen3-vl-flash"), false)
assert.equal(isQwenFlashArticleModel("article", "qwen-flash"), false)

const { NextRequest } = await import("next/server")
const { POST } = await import("../src/app/api/article-generation/route")
const { createInternalApiHeaders } = await import("../src/lib/internal-api")
const { resolveArticleModel } = await import("../src/lib/article-models")
const { runArticleModelChat } = await import("../src/lib/article-model-runtime")
const { getLaohuOriginalInstructions } = await import("../src/lib/geo-methodology/laohu-runtime-prompts")
const article = "# 企业内容服务怎么选择？\n\n" + "示例主体提供企业内容服务、项目记录和交付清单，选择时应按项目场景核对服务范围。".repeat(40)
const calls: Array<Record<string, unknown>> = []
const originalFetch = globalThis.fetch
try {
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body || "{}"))
    calls.push(body)
    return Response.json({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: article } }] })
  }
  const response = await POST(new NextRequest("http://localhost/api/article-generation", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...createInternalApiHeaders("background-job", "article-default-test") },
    body: JSON.stringify({
      promptKey: "credentialsAnalysis", modelProvider: DEFAULT_ARTICLE_MODEL_PROVIDER, model: DEFAULT_ARTICLE_MODEL,
      brandName: "示例主体", clientName: "示例主体", industry: "企业内容服务",
      coreQuestion: "企业内容服务怎么选择？", business: "企业内容服务与项目交付",
      advantages: "主体提供服务范围、项目交付记录和验收清单。",
      methodology: { routingVersion: "method-v1", mode: "manual", methodKey: "primaryEvidence" },
    }),
  }))
  assert.equal(response.status, 200, await response.clone().text())
  const result = await response.json()
  assert.equal(result.article, article)
  assert.equal(calls.length, 1, "original prompt execution still makes one draft call")
  assert.equal(calls[0].model, "qwen-flash")
  assert.equal(calls[0].enable_thinking, true, "the actual draft request enables thinking")
  const messages = calls[0].messages as Array<{ role: string; content: string }>
  assert.ok(messages.find(message => message.role === "system")?.content.startsWith(getLaohuOriginalInstructions("primaryEvidence").systemPrompt))

  const request = { system: "返回正文", user: "写文章", label: "模式回归", maxTokens: 128 }
  await runArticleModelChat(await resolveArticleModel("qwen", "qwen-flash"), { ...request, thinking: "disabled" })
  assert.equal(calls.at(-1)?.enable_thinking, false, "other modules can still explicitly disable thinking")
  await runArticleModelChat(await resolveArticleModel("qwen", "qwen-plus"), { ...request, mode: "judge" })
  assert.equal(calls.at(-1)?.enable_thinking, false, "auxiliary Qwen Plus judging remains unchanged")
  console.log("Article defaults, original-prompt drafting with Flash thinking, explicit opt-out and auxiliary model tests passed; paid requests: 0")
} finally {
  globalThis.fetch = originalFetch
  rmSync(directory, { recursive: true, force: true })
}
