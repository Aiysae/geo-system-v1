import { openaiCompatChat, type ChatArgs } from "./openai-compat"
import { buildAiChatUrl, getAiProviderRuntimeSetting } from "@/lib/ai-settings"
import { getChatRuntimeSetting } from "@/lib/llm/runtime-config"
import { chatBaiduAiSearch } from "./baidu-ai-search"
import { chatWithAuditableExternalSearch, deepseekAuditableSearch, moonshotAuditableSearch } from "./auditable-external-search"

// 文心一言 / 百度千帆 V2 适配器（OpenAI 兼容接口）。
// 默认使用 ERNIE 5.1；严格联网检测按内部配置选择搜索模式。

export async function isErnieConfigured(): Promise<boolean> {
  const config = await getAiProviderRuntimeSetting("ernie")
  return !!config.apiKey
}

export async function chatErnie(args: ChatArgs): Promise<string> {
  const config = await getChatRuntimeSetting("ernie", args)
  const enableSearch = config.extra.enableSearch !== false
  const appId = typeof config.extra.appId === "string" ? config.extra.appId : ""
  const strictPenetrationSearch =
    args.forceWebSearch === true
    && args.officialWebOnly === true
    && args.requireWebEvidence === true
    && args.mode === "consumer"

  if (strictPenetrationSearch) {
    const deepseekSearch = config.extra.penetrationSearchProvider === "deepseek"
    if (deepseekSearch || config.extra.penetrationSearchProvider === "moonshot") {
      const searchConfig = await getChatRuntimeSetting(deepseekSearch ? "deepseek" : "kimi", {
        runtimeOverride: args.searchRuntimeOverride,
      })
      if (!searchConfig.apiKey) {
        throw new Error(`文心一言严格联网缺少 ${deepseekSearch ? "DeepSeek" : "Kimi / Moonshot"} 搜索 API Key。`)
      }
      return chatWithAuditableExternalSearch({
        args,
        endpoint: buildAiChatUrl(config),
        apiKey: config.apiKey,
        model: config.model,
        label: "文心一言",
        modelProvider: "baidu_qianfan",
        search: deepseekSearch
          ? deepseekAuditableSearch(searchConfig.apiKey, args.timeoutSec ?? searchConfig.timeout, 10, args.user)
          : moonshotAuditableSearch(
              searchConfig.apiKey,
              searchConfig.baseUrl,
              args.timeoutSec ?? searchConfig.timeout,
            ),
        requestTimeoutSec: args.timeoutSec ?? config.timeout,
        temperature: args.temperature,
        extraHeaders: appId ? { appid: appId } : undefined,
        maxSearches: deepseekSearch ? 4 : undefined,
        pageReads: deepseekSearch ? 5 : undefined,
      })
    }
    return chatBaiduAiSearch({
      ...args,
      apiKey: config.apiKey,
      model: config.model,
      label: "文心一言",
      timeoutSec: args.timeoutSec ?? config.timeout,
      modelAppId: appId,
    })
  }

  const extraHeaders = appId ? { appid: appId } : undefined
  const extraBody =
    args.forceWebSearch || (args.allowWebSearch !== false && args.mode === "consumer" && enableSearch)
      ? { web_search: { enable: true, enable_trace: true } }
      : undefined

  return openaiCompatChat({
    url: buildAiChatUrl(config),
    apiKey: config.apiKey,
    model: config.model,
    label: "文心一言",
    ...args,
    extraBody,
    extraHeaders,
    timeoutSec: args.timeoutSec ?? config.timeout,
  })
}
