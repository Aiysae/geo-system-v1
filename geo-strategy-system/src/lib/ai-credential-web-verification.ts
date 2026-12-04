import "server-only"

import { sanitizeAiUpstreamMessage } from "@/lib/ai-secrets"
import { classifyAiCredentialFailure } from "@/lib/ai-credential-failure-classifier"
import {
  buildAiCredentialRouteIdentity,
  clearAiCredentialBillingFailures,
  recordAiCredentialRouteFailure,
  recordAiCredentialRouteSuccess,
} from "@/lib/ai-credential-route-health"
import {
  getAiCredentialRuntime,
  prioritizeAiCredentialModel,
  updateAiCredentialHealth,
} from "@/lib/ai-credential-store"
import { ADAPTERS } from "@/lib/llm"
import { searchYuanbaoWeb } from "@/lib/llm/yuanbao-web-search"
import { isSearchOnlyCredentialVendor } from "@/lib/ai-credential-presets"
import { observeAiUsage } from "@/lib/ai-usage"
import type { ModelKey } from "@/types"
import type {
  AiCredentialCapability,
  AiCredentialModule,
  AiCredentialVendor,
} from "@/types/ai-credentials"
import type { AiCredentialVerificationResult } from "@/lib/ai-credential-verification"
import type { AiCredentialModelVerification } from "@/lib/ai-credential-verification"

const STRICT_WEB_MODEL_BY_VENDOR: Partial<Record<AiCredentialVendor, ModelKey>> = {
  doubao: "doubao",
  qwen: "qwen",
  ernie: "ernie",
  hunyuan: "hunyuan",
  kimi: "kimi",
  zhipu: "zhipu",
  yuanbao_search: "hunyuan",
}

const WEB_PROBE_QUESTION = "请联网查询今天的日期，并给出至少一个可访问的公开网页来源。"

// GLM answers a date question from its own clock and never searches, which
// failed a working account; news it cannot know triggers the search every time.
const WEB_PROBE_QUESTION_BY_VENDOR: Partial<Record<AiCredentialVendor, string>> = {
  zhipu: "最近有哪些值得关注的新能源汽车新闻？",
}

export async function verifyAiCredentialWeb(
  credentialId: string,
  options: {
    allModels?: boolean
    model?: string
    module?: AiCredentialModule
    isProbe?: boolean
  } = {},
): Promise<AiCredentialVerificationResult> {
  const credential = await getAiCredentialRuntime(credentialId)
  const modelKey = STRICT_WEB_MODEL_BY_VENDOR[credential.vendor]
  if (!modelKey) throw new Error("该供应商暂不支持可审计的官方联网能力检测")
  if (credential.allowedModels.length === 0) {
    throw new Error("请先为该账号填写至少一个可用模型")
  }
  if (
    !credential.declaredCapabilities.includes("native_web")
    || !credential.declaredCapabilities.includes("auditable_sources")
  ) {
    throw new Error("该账号未声明同时具备官方联网和可审计信源能力")
  }
  if (credential.vendor === "kimi") {
    throw new Error("Kimi 严格联网由 Moonshot 生成与官方搜索接口承载，请运行完整联网冒烟检测")
  }

  const requestedModel = String(options.model || "").trim()
  if (requestedModel && !credential.allowedModels.includes(requestedModel)) {
    throw new Error("指定模型不在该账号的允许模型列表中")
  }
  const modelsToTest = requestedModel
    ? [requestedModel]
    : credential.allowedModels

  const startedAt = Date.now()
  const routeModule = options.module || "penetration"
  const models: AiCredentialModelVerification[] = []
  let lastError: unknown
  let accountFailure = false
  const failedWebModels = new Set<string>()
  for (const model of modelsToTest) {
    const modelStartedAt = Date.now()
    const sourceUrls = new Set<string>()
    const requestIds = new Set<string>()
    let searchExecuted = false
    try {
      await observeAiUsage({
        userId: options.isProbe ? "system-health-monitor" : "system-credential-verification",
        task: options.isProbe ? "credential_health_probe_web" : "credential_verify_web",
        providerKey: credential.vendor,
        providerName: credential.vendor,
        modelId: model,
        credentialId: credential.id,
        usedFallback: false,
      }, async onUsage => {
        // A search-only account is checked by searching.
        if (isSearchOnlyCredentialVendor(credential.vendor)) {
          const search = await searchYuanbaoWeb({
            apiKey: credential.apiKey,
            baseUrl: credential.baseUrl,
            query: "最近有哪些值得关注的新能源汽车新闻",
            timeoutSec: 30,
            count: 10,
          })
          searchExecuted = true
          for (const source of search.sources) sourceUrls.add(source.url)
          requestIds.add(search.requestId)
          return
        }
        const answer = await ADAPTERS[modelKey].chat({
          system: "",
          user: WEB_PROBE_QUESTION_BY_VENDOR[credential.vendor] ?? WEB_PROBE_QUESTION,
          temperature: 0,
          // Thinking models (Doubao Seed Pro) spend 300+ tokens reasoning even
          // here; 512 left the answer empty and marked a working model broken.
          maxTokens: 2048,
          mode: "consumer",
          forceWebSearch: true,
          rawQuestionOnly: true,
          requireWebEvidence: true,
          officialWebOnly: true,
          timeoutSec: 120,
          transportRetries: 0,
          onUsage,
          runtimeOverride: {
            vendor: credential.vendor,
            baseUrl: credential.baseUrl,
            chatPath: credential.chatPath,
            apiKey: credential.apiKey,
            model,
            timeout: 120,
            extra: credential.vendor === "ernie"
              ? { enableSearch: true, penetrationSearchProvider: "baidu" }
              : credential.vendor === "qwen" ? { enableSearch: true } : undefined,
          },
          onSearchSources: event => {
            searchExecuted ||= event.searchExecuted === true || event.sources.length > 0
            for (const source of event.sources) {
              if (/^https?:\/\//i.test(source.url)) sourceUrls.add(source.url)
            }
            if (event.providerRequestId?.trim()) requestIds.add(event.providerRequestId.trim())
          },
        })
        if (!answer.trim()) throw new Error("官方联网返回空内容")
        if (!searchExecuted) throw new Error("厂商未确认执行官方联网搜索")
        if (sourceUrls.size === 0) throw new Error("官方联网未返回可点击的网页信源")
        if (requestIds.size === 0) throw new Error("厂商未返回可审计请求编号")
      })
      models.push({
        model,
        status: "passed",
        capabilities: ["chat", "native_web", "auditable_sources"],
        latencyMs: Date.now() - modelStartedAt,
      })
      await recordAiCredentialRouteSuccess(
        buildAiCredentialRouteIdentity(credential, {
          module: routeModule,
          model,
          requiredCapabilities: ["native_web", "auditable_sources"],
        }),
        Date.now() - modelStartedAt,
        options.isProbe === true,
      )
      if (!options.allModels) break
    } catch (error) {
      lastError = error
      const failure = classifyAiCredentialFailure(error)
      await recordAiCredentialRouteFailure(
        buildAiCredentialRouteIdentity(credential, {
          module: routeModule,
          model,
          requiredCapabilities: ["native_web", "auditable_sources"],
        }),
        failure,
        options.isProbe === true,
      )
      models.push({
        model,
        status: "failed",
        capabilities: [],
        latencyMs: Date.now() - modelStartedAt,
        error: sanitizeAiUpstreamMessage(
          error instanceof Error ? error.message : String(error),
          240,
        ),
      })
      if (failure.scope === "credential") {
        accountFailure = true
        break
      }
      // An uncited answer, a cancelled probe or a full lane says nothing
      // about whether this model can search, so it keeps its verification.
      if (failure.scope !== "ignored") failedWebModels.add(model)
    }
  }

  const passedModels = models.filter(item => item.status === "passed")
  const verifiedWebModels = new Set(credential.verifiedWebModels)
  for (const result of models) {
    if (failedWebModels.has(result.model)) verifiedWebModels.delete(result.model)
    if (result.status === "passed") verifiedWebModels.add(result.model)
  }
  if (passedModels.length > 0 && !accountFailure) {
    await clearAiCredentialBillingFailures(credential.id, startedAt)
    const preferred = passedModels[0]
    if (!requestedModel) {
      if (!options.isProbe) await prioritizeAiCredentialModel(credential.id, preferred.model)
    }
    const verified = new Set<AiCredentialCapability>(credential.verifiedCapabilities)
    verified.add("chat")
    verified.add("native_web")
    verified.add("auditable_sources")
    const latencyMs = Date.now() - startedAt
    const updated = await updateAiCredentialHealth(credential.id, {
      status: "healthy",
      verifiedCapabilities: [...verified],
      verifiedWebModels: [...verifiedWebModels],
      latencyMs,
      consecutiveFailures: 0,
    })
    return {
      credential: updated,
      message: options.allModels
        ? `严格联网检测完成 · ${passedModels.length}/${models.length} 个型号可用 · ${latencyMs}ms`
        : requestedModel
          ? `严格联网检测通过 · ${requestedModel} · ${latencyMs}ms`
          : `严格联网检测通过 · ${preferred.model} · ${latencyMs}ms`,
      models,
    }
  }

  const message = sanitizeAiUpstreamMessage(
    lastError instanceof Error ? lastError.message : String(lastError || ""),
    240,
  )
  const verified = verifiedWebModels.size > 0
    ? credential.verifiedCapabilities
    : credential.verifiedCapabilities.filter(
        capability => capability !== "native_web" && capability !== "auditable_sources",
      )
  const diagnosis = classifyAiCredentialFailure(lastError)
  await updateAiCredentialHealth(credential.id, {
    status: accountFailure ? "unhealthy"
      : verified.includes("chat") || verifiedWebModels.size > 0 ? "healthy" : "degraded",
    verifiedCapabilities: verified,
    verifiedWebModels: [...verifiedWebModels],
    latencyMs: Date.now() - startedAt,
    consecutiveFailures: credential.consecutiveFailures + (accountFailure ? 1 : 0),
    cooldownUntil: accountFailure
      ? new Date(Date.now() + Math.max(30 * 60_000, diagnosis.cooldownMs)).toISOString()
      : undefined,
  })
  throw new Error(message || "严格联网能力检测失败")
}
