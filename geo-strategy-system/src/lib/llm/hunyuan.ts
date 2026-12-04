import { nativeCityTool } from "./quote-geo-tool"
import { fastJudgeExtraBody, openaiCompatChat, type ChatArgs } from "./openai-compat"
import { chatWithLocalWebSearchTool } from "./tool-loop"
import { chatWithAuditableExternalSearch, yuanbaoAuditableSearch } from "./auditable-external-search"
import { extractSourcesFromUnknown } from "./source-extract"
import { completedNativeSearch, attachSearchLocationReceipt, emitPenetrationRequestAudit } from "./blind-request-audit"
import { buildAiChatUrl, getAiProviderRuntimeSetting } from "@/lib/ai-settings"
import { getChatRuntimeSetting } from "@/lib/llm/runtime-config"
import type { AiProviderRuntimeSetting } from "@/types/ai-settings"
import { sanitizeAiUpstreamMessage } from "@/lib/ai-secrets"

const LABEL = "腾讯元宝/混元"

interface TokenHubUrlCitation {
  type?: string
  url?: string
  title?: string
}

interface TokenHubOutputItem {
  type?: string
  id?: string
  status?: string
  action?: {
    query?: string
    queries?: string[]
  }
  content?: Array<{
    type?: string
    text?: string
    annotations?: TokenHubUrlCitation[]
  }>
}

interface TokenHubResponse {
  id?: string
  status?: string
  error?: { message?: string; code?: string } | string
  message?: string
  output?: TokenHubOutputItem[]
  usage?: {
    tool_usage?: { web_search_call?: number }
  }
}

interface TokenHubStreamEvent {
  type?: string
  delta?: string
  text?: string
  item?: TokenHubOutputItem
  response?: TokenHubResponse
  error?: { message?: string } | string
}

export async function isHunyuanConfigured(): Promise<boolean> {
  const config = await getAiProviderRuntimeSetting("hunyuan")
  return !!config.apiKey
}

function isTokenHub(baseUrl: string): boolean {
  return /tokenhub\.tencentmaas\.com/i.test(baseUrl)
}

function tokenHubResponsesUrl(chatUrl: string): string {
  const parsed = new URL(chatUrl)
  if (!/\/chat\/completions\/?$/.test(parsed.pathname)) {
    throw new Error(`${LABEL} TokenHub 地址不是受支持的 Chat Completions 端点。`)
  }
  parsed.pathname = parsed.pathname.replace(/\/chat\/completions\/?$/, "/responses")
  return parsed.toString()
}

function safeError(text: string): string {
  return sanitizeAiUpstreamMessage(text, 240)
}

function tokenHubErrorMessage(value: TokenHubResponse["error"] | TokenHubStreamEvent["error"]): string {
  if (typeof value === "string") return value
  return value?.message || ""
}

function parseTokenHubResponse(data: TokenHubResponse, streamedAnswer = "") {
  const output = data.output || []
  const annotations: TokenHubUrlCitation[] = []
  const queries = new Set<string>()
  let answer = ""
  let searchExecuted = (data.usage?.tool_usage?.web_search_call || 0) > 0

  for (const item of output) {
    if (item.type === "web_search_call") {
      searchExecuted = true
      if (item.action?.query?.trim()) queries.add(item.action.query.trim())
      for (const query of item.action?.queries || []) {
        if (query.trim()) queries.add(query.trim())
      }
    }
    if (item.type !== "message") continue
    for (const part of item.content || []) {
      if (part.type === "output_text" && part.text) answer += part.text
      annotations.push(...(part.annotations || []))
    }
  }

  return {
    answer: answer || streamedAnswer,
    annotations,
    queries: [...queries],
    searchExecuted,
    providerRequestId: data.id,
  }
}

async function readTokenHubEventStream(response: Response): Promise<{
  response: TokenHubResponse
  streamedAnswer: string
  searchObserved: boolean
  searchCompleted: boolean
}> {
  if (!response.body) throw new Error(`${LABEL} TokenHub 流式响应为空。`)

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let streamedAnswer = ""
  let searchObserved = false
  let searchCompleted = false
  let finalResponse: TokenHubResponse | undefined
  let providerRequestId = ""
  let streamError = ""

  const processBlock = (block: string) => {
    const lines = block.split(/\r?\n/)
    const eventName = lines.find(line => line.startsWith("event:"))?.slice(6).trim()
    const rawData = lines
      .filter(line => line.startsWith("data:"))
      .map(line => line.slice(5).trimStart())
      .join("\n")
    if (!rawData || rawData === "[DONE]") return

    let event: TokenHubStreamEvent
    try {
      event = JSON.parse(rawData) as TokenHubStreamEvent
    } catch {
      return
    }
    const type = event.type || eventName || ""
    if (type === "response.output_text.delta" && event.delta) streamedAnswer += event.delta
    if (type === "response.output_text.done" && event.text) streamedAnswer = event.text
    if (type === "response.web_search_call.completed" || completedNativeSearch(event.item)) searchCompleted = true
    if (type.startsWith("response.web_search_call.")) searchObserved = true
    if (event.item?.type === "web_search_call") searchObserved = true
    if (event.response?.id && !providerRequestId) providerRequestId = event.response.id
    if (type === "response.completed" && event.response) finalResponse = event.response
    if (type === "response.failed" || type === "error") {
      streamError = tokenHubErrorMessage(event.error)
        || tokenHubErrorMessage(event.response?.error)
        || `${LABEL} TokenHub 流式响应失败。`
    }
  }

  while (true) {
    const { done, value } = await reader.read()
    buffer += decoder.decode(value, { stream: !done })
    const blocks = buffer.split(/\r?\n\r?\n/)
    buffer = blocks.pop() || ""
    for (const block of blocks) processBlock(block)
    if (done) break
  }
  if (buffer.trim()) processBlock(buffer)
  if (streamError) throw new Error(streamError)

  return {
    response: finalResponse || {
      id: providerRequestId || undefined,
      status: "completed",
      output: [],
    },
    streamedAnswer,
    searchObserved, searchCompleted,
  }
}

async function chatTokenHubNativeSearch(
  args: ChatArgs,
  config: AiProviderRuntimeSetting,
): Promise<string> {
  if (!config.apiKey) {
    throw new Error(`${LABEL} TokenHub API Key 未配置。`)
  }
  const chatUrl = buildAiChatUrl(config)
  if (!isTokenHub(chatUrl)) {
    throw new Error(`${LABEL} 严格联网必须使用腾讯 TokenHub 官方地址。`)
  }
  const url = tokenHubResponsesUrl(chatUrl)

  const timeoutMs = Math.max(30, args.timeoutSec ?? config.timeout) * 1000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  // Standard search (the default source) is what Yuanbao users get; the lite
  // tier returned about half as many sources.
  const tools = [nativeCityTool("hunyuan_native", args.userLocation)]
  const payload = {
    model: config.model,
    input: args.user,
    tools,
    reasoning: { effort: "no_think" },
    max_output_tokens: args.maxTokens ?? 1200,
    stream: true,
  }
  const audit = emitPenetrationRequestAudit(args, {
    endpoint: url,
    model: config.model,
    modelProvider: "tencent_tokenhub",
    searchProvider: "tencent_tokenhub",
    searchMode: "native_web",
    messages: [{ role: "user", content: payload.input }],
    tools,
  })
  try {
    const response = await fetch(url, {
      method: "POST",
      cache: "no-store",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(payload),
    })
    if (!response.ok) {
      const text = await response.text()
      let data: TokenHubResponse = {}
      try {
        data = JSON.parse(text) as TokenHubResponse
      } catch {
        // The redacted response excerpt below remains useful for provider support.
      }
      const upstream = tokenHubErrorMessage(data.error) || data.message || safeError(text) || "(无响应体)"
      throw new Error(`${LABEL} TokenHub 调用失败 HTTP ${response.status}：${upstream}`)
    }

    const contentType = response.headers.get("content-type") || ""
    let data: TokenHubResponse
    let streamedAnswer = ""
    let searchObserved = false
    let searchCompleted = false
    if (contentType.includes("text/event-stream")) {
      const streamed = await readTokenHubEventStream(response)
      data = streamed.response
      streamedAnswer = streamed.streamedAnswer
      searchObserved = streamed.searchObserved
      searchCompleted = streamed.searchCompleted
    } else {
      data = await response.json() as TokenHubResponse
    }

    if (data.status === "failed" || data.error) {
      throw new Error(tokenHubErrorMessage(data.error) || `${LABEL} TokenHub 响应失败。`)
    }
    const parsed = parseTokenHubResponse(data, streamedAnswer)
    const sources = extractSourcesFromUnknown(parsed.annotations, args.user)
    const searchExecuted = searchObserved || parsed.searchExecuted
    attachSearchLocationReceipt(audit, payload.tools, parsed.providerRequestId, searchCompleted || (data.output || []).some(completedNativeSearch))
    args.onSearchSources?.({
      query: parsed.queries[0] || args.user,
      sources,
      mode: "native_web",
      searchExecuted,
      providerRequestId: parsed.providerRequestId,
      failureReason: searchExecuted
        ? undefined
        : "腾讯 TokenHub 未执行 web_search；请检查联网搜索资源包状态。",
    })

    if (!parsed.answer.trim()) {
      throw new Error(`${LABEL} TokenHub 返回空内容。`)
    }
    if (args.requireWebEvidence && !searchExecuted && parsed.providerRequestId) {
      // hy3 decides per question whether to search; questions addressed to the
      // assistant itself ("你们公司是本地的吗") never trigger it, whatever
      // tool_choice says. That is the question, not the account.
      args.onSearchSources?.({
        query: args.user,
        sources: [],
        mode: "native_web",
        searchExecuted: false,
        providerRequestId: parsed.providerRequestId,
        declinedAnswer: parsed.answer,
      })
      throw new Error(`${LABEL} 判断这个问题不需要联网，直接用自身知识作答（模型自行决定，未执行搜索）。`)
    }
    if (args.requireWebEvidence && sources.length === 0) {
      // A search that ran but was not cited says nothing about the account.
      throw new Error(searchExecuted
        ? `${LABEL} 已执行联网搜索，但本次回答没有引用网页来源，已改为重新提问。`
        : `${LABEL} TokenHub 未返回可审计网页来源，已阻断模型自答。`)
    }
    return parsed.answer
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error(`${LABEL} TokenHub 联网请求超时 (${timeoutMs / 1000}s)。`)
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

// Answers the way the Yuanbao App does: hy3 searches Yuanbao search itself,
// several times per question, and reads the pages' summaries. TokenHub's
// built-in web_search ran one search of about 8 pages, so answers named about
// half the companies the App names.
const YUANBAO_MAX_SEARCHES = 4
const YUANBAO_SEARCH_RESULTS = 20
// Thinking counts against the limit; at 2048 one answer in seven was cut off.
const YUANBAO_ANSWER_MAX_TOKENS = 4096

async function chatHunyuanWithYuanbaoSearch(
  args: ChatArgs,
  config: AiProviderRuntimeSetting,
): Promise<string> {
  if (!config.apiKey) throw new Error(`${LABEL} TokenHub API Key 未配置。`)
  const chatUrl = buildAiChatUrl(config)
  if (!isTokenHub(chatUrl)) throw new Error(`${LABEL} 严格联网需要切换到腾讯 TokenHub · HY3。`)
  const searchConfig = args.searchRuntimeOverride
  if (!searchConfig?.apiKey) throw new Error(`${LABEL} 严格联网缺少元宝搜索 API Key。`)
  const timeoutSec = args.timeoutSec ?? config.timeout
  return chatWithAuditableExternalSearch({
    // Detection keeps Hunyuan to 1200 tokens because TokenHub's search stream
    // broke on longer answers; this path does not stream, and the App's
    // answers run longer.
    args: { ...args, maxTokens: Math.max(args.maxTokens ?? 0, YUANBAO_ANSWER_MAX_TOKENS) },
    endpoint: chatUrl,
    apiKey: config.apiKey,
    model: config.model,
    label: LABEL,
    modelProvider: "tencent_tokenhub",
    search: yuanbaoAuditableSearch(searchConfig.apiKey, searchConfig.baseUrl, timeoutSec, YUANBAO_SEARCH_RESULTS),
    requestTimeoutSec: timeoutSec,
    temperature: args.temperature,
    // With thinking off, hy3 ignores the search tool and answers from memory;
    // light thinking plans several searches at once, as the App does.
    extraBody: { reasoning_effort: "low" },
    maxSearches: YUANBAO_MAX_SEARCHES,
  })
}

export async function chatHunyuan(args: ChatArgs): Promise<string> {
  const config = await getChatRuntimeSetting("hunyuan", args)
  if (args.forceWebSearch && args.searchRuntimeOverride?.vendor === "yuanbao_search") {
    return chatHunyuanWithYuanbaoSearch(args, config)
  }
  if (args.forceWebSearch) {
    if (!isTokenHub(config.baseUrl)) {
      throw new Error(`${LABEL} 严格联网需要切换到腾讯 TokenHub · HY3。`)
    }
    return chatTokenHubNativeSearch(args, config)
  }

  if (isTokenHub(config.baseUrl)) {
    return chatWithLocalWebSearchTool({
      url: buildAiChatUrl(config),
      apiKey: config.apiKey,
      model: config.model,
      label: LABEL,
      allowSpecifiedToolChoice: false,
      extraBody: fastJudgeExtraBody(args),
      ...args,
      timeoutSec: args.timeoutSec ?? config.timeout,
    })
  }

  const enableEnhancement = config.extra.enableEnhancement === true
  const extraBody =
    args.allowWebSearch !== false && args.mode === "consumer" && enableEnhancement
      ? { enable_enhancement: true }
      : undefined

  return openaiCompatChat({
    url: buildAiChatUrl(config),
    apiKey: config.apiKey,
    model: config.model,
    label: LABEL,
    ...args,
    extraBody,
    timeoutSec: args.timeoutSec ?? config.timeout,
  })
}
