import "server-only"

import { decryptAiSecret, encryptAiSecret, maskAiSecret } from "@/lib/ai-secrets"
import { kv } from "@/lib/kv"
import { isIP } from "net"
import type {
  AiProviderExtraField,
  AiProviderKey,
  AiProviderPreset,
  AiProviderPublicSetting,
  AiProviderRuntimeSetting,
} from "@/types/ai-settings"

interface AiProviderDefinition {
  key: AiProviderKey
  label: string
  description: string
  defaultBaseUrl: string
  defaultChatPath: string
  defaultModel: string
  defaultTimeout: number
  apiKeyEnv: string[]
  modelEnv: string[]
  baseUrlEnv?: string[]
  urlEnv?: string[]
  chatPathEnv?: string[]
  timeoutEnv?: string[]
  extraEnv?: Record<string, string[]>
  extraDefaults?: Record<string, string | boolean>
  extraFields?: AiProviderExtraField[]
  presets?: AiProviderPreset[]
}

interface StoredAiProviderSetting {
  /** @deprecated 仅用于兼容旧数据，下一次保存后会移除。 */
  apiKey?: string
  encryptedApiKey?: string
  apiKeyPreview?: string
  baseUrl?: string
  chatPath?: string
  model?: string
  timeout?: number
  extra?: Record<string, string | boolean>
  updatedAt?: string
  updatedBy?: string
}

const SETTINGS_KEY = "system:ai-model-settings"

const DEFINITIONS: AiProviderDefinition[] = [
  {
    key: "keywordStrategy",
    label: "关键词策略生成",
    description: "用于关键词策略模块的资料抽取、优势生成、策略生成和疑问句池生成。",
    defaultBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode",
    defaultChatPath: "/v1/chat/completions",
    defaultModel: "qwen3-vl-plus",
    defaultTimeout: 900,
    apiKeyEnv: ["KEYWORD_STRATEGY_API_KEY", "DASHSCOPE_API_KEY", "OPENAI_API_KEY"],
    modelEnv: ["KEYWORD_STRATEGY_MODEL"],
    baseUrlEnv: ["KEYWORD_STRATEGY_BASE_URL"],
    chatPathEnv: ["KEYWORD_STRATEGY_CHAT_PATH"],
    timeoutEnv: ["KEYWORD_STRATEGY_TIMEOUT"],
  },
  {
    key: "article",
    label: "文章生成",
    description: "用于文章生成模块，可配置 DeepSeek 官方接口或 OpenAI 兼容中转站。",
    defaultBaseUrl: "https://api.deepseek.com",
    defaultChatPath: "/v1/chat/completions",
    defaultModel: "deepseek-chat",
    defaultTimeout: 600,
    apiKeyEnv: ["ARTICLE_API_KEY", "DEEPSEEK_API_KEY"],
    modelEnv: ["ARTICLE_MODEL", "DEEPSEEK_MODEL"],
    baseUrlEnv: ["ARTICLE_BASE_URL", "DEEPSEEK_BASE_URL"],
    urlEnv: ["ARTICLE_CHAT_URL", "DEEPSEEK_CHAT_URL"],
    chatPathEnv: ["ARTICLE_CHAT_PATH", "DEEPSEEK_CHAT_PATH"],
    timeoutEnv: ["ARTICLE_TIMEOUT"],
    presets: [
      {
        key: "article-deepseek-official",
        label: "DeepSeek 官方 · deepseek-chat",
        description: "默认文章生成配置，适合长文与结构化内容生产。",
        baseUrl: "https://api.deepseek.com",
        chatPath: "/v1/chat/completions",
        model: "deepseek-chat",
        timeout: 600,
      },
      {
        key: "article-openai-compatible-relay",
        label: "中转站 · OpenAI 兼容",
        description: "选择后填写中转站根地址、Chat Path、API Key 和模型名。",
        baseUrl: "https://api.example.com",
        chatPath: "/v1/chat/completions",
        model: "deepseek-chat",
        timeout: 600,
      },
    ],
  },
  {
    key: "doubao",
    label: "豆包",
    description: "用于疑问句生成、独立调研、竞品对比；渗透率检测严格模式需配置挂载官方联网搜索插件的 Bot ID。",
    defaultBaseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    defaultChatPath: "/chat/completions",
    defaultModel: "",
    defaultTimeout: 300,
    apiKeyEnv: ["ARK_API_KEY"],
    modelEnv: ["ARK_DOUBAO_ENDPOINT_ID"],
    extraEnv: { botId: ["ARK_DOUBAO_BOT_ID"] },
    extraFields: [
      { key: "botId", label: "官方联网 Bot ID", placeholder: "bot-xxxx，需挂载联网搜索插件且不接知识库" },
    ],
    presets: [
      {
        key: "doubao-official-seed-lite",
        label: "纯净盲测 · 豆包 Seed 2.0 Lite",
        description: "仅适合非严格联网场景；渗透率检测严格模式需要填写官方联网 Bot ID。",
        baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
        chatPath: "/chat/completions",
        model: "doubao-seed-2-0-lite-260428",
      },
      {
        key: "doubao-endpoint",
        label: "纯净盲测 · 自有 Endpoint",
        description: "使用火山方舟 ep- 开头的 Endpoint ID；严格联网检测仍需额外填写官方联网 Bot ID。",
        baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
        chatPath: "/chat/completions",
      },
    ],
  },
  {
    key: "deepseek",
    label: "DeepSeek",
    description: "诊断和裁判使用当前 DeepSeek 接口；渗透率严格检测由官方 DeepSeek V4 模型与透明网页搜索共同完成。",
    defaultBaseUrl: "https://api.deepseek.com",
    defaultChatPath: "/v1/chat/completions",
    defaultModel: "deepseek-v4-flash",
    defaultTimeout: 300,
    apiKeyEnv: ["DEEPSEEK_API_KEY"],
    modelEnv: ["DEEPSEEK_MODEL"],
    presets: [
      {
        key: "deepseek-official-chat",
        label: "DeepSeek 官方 · V4 Flash",
        description: "适合诊断、裁判与渗透率检测；严格联网会另外调用透明网页搜索。",
        baseUrl: "https://api.deepseek.com",
        chatPath: "/v1/chat/completions",
        model: "deepseek-v4-flash",
      },
      {
        key: "deepseek-tokenhub-flash",
        label: "腾讯 TokenHub · DeepSeek Flash",
        description: "如果你的 Key 来自腾讯 TokenHub，使用这个预设。",
        baseUrl: "https://tokenhub.tencentmaas.com",
        chatPath: "/v1/chat/completions",
        model: "deepseek-v4-flash",
      },
    ],
  },
  {
    key: "qwen",
    label: "通义千问",
    description: "用于渗透率检测和结构化裁判；严格联网检测必须启用百炼官方联网搜索插件。",
    defaultBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode",
    defaultChatPath: "/v1/chat/completions",
    defaultModel: "qwen-plus",
    defaultTimeout: 300,
    apiKeyEnv: ["DASHSCOPE_API_KEY"],
    modelEnv: ["DASHSCOPE_MODEL"],
    extraDefaults: { enableSearch: true },
    extraEnv: {
      enableSearch: ["DASHSCOPE_ENABLE_SEARCH"],
    },
    extraFields: [
      { key: "enableSearch", label: "启用百炼官方联网搜索插件", inputType: "checkbox" },
    ],
    presets: [
      {
        key: "qwen-official-plus",
        label: "通义官方 · qwen-plus",
        description: "DashScope OpenAI 兼容模式；渗透率严格联网检测需保持官方联网搜索插件开启。",
        baseUrl: "https://dashscope.aliyuncs.com/compatible-mode",
        chatPath: "/v1/chat/completions",
        model: "qwen-plus",
      },
    ],
  },
  {
    key: "kimi",
    label: "Kimi",
    description: "用于渗透率检测和结构化裁判，支持 Moonshot 官方联网工具。",
    defaultBaseUrl: "https://api.moonshot.cn",
    defaultChatPath: "/v1/chat/completions",
    defaultModel: "kimi-k2.6",
    defaultTimeout: 300,
    apiKeyEnv: ["MOONSHOT_API_KEY"],
    modelEnv: ["MOONSHOT_MODEL"],
    baseUrlEnv: ["MOONSHOT_BASE_URL"],
    urlEnv: ["MOONSHOT_CHAT_URL"],
    chatPathEnv: ["MOONSHOT_CHAT_PATH"],
    presets: [
      {
        key: "kimi-moonshot-k2",
        label: "Moonshot 官方 · Kimi K2.6",
        description: "使用 Moonshot 官方接口和内置 $web_search 联网工具。",
        baseUrl: "https://api.moonshot.cn",
        chatPath: "/v1/chat/completions",
        model: "kimi-k2.6",
      },
      {
        key: "kimi-tokenhub-k26",
        label: "腾讯 TokenHub · Kimi K2.6",
        description: "如果你的 Key 来自腾讯 TokenHub，使用这个预设；系统会自动处理 temperature=1。",
        baseUrl: "https://tokenhub.tencentmaas.com",
        chatPath: "/v1/chat/completions",
        model: "kimi-k2.6",
      },
    ],
  },
  {
    key: "ernie",
    label: "文心一言",
    description: "用于渗透率检测，可配置百度千帆 V2 兼容接口。",
    defaultBaseUrl: "https://qianfan.baidubce.com",
    defaultChatPath: "/v2/chat/completions",
    defaultModel: "ernie-5.1",
    defaultTimeout: 300,
    apiKeyEnv: ["BAIDU_QIANFAN_API_KEY", "QIANFAN_API_KEY"],
    modelEnv: ["BAIDU_QIANFAN_MODEL", "QIANFAN_MODEL"],
    baseUrlEnv: ["BAIDU_QIANFAN_BASE_URL", "QIANFAN_BASE_URL"],
    urlEnv: ["BAIDU_QIANFAN_CHAT_URL", "QIANFAN_CHAT_URL"],
    extraDefaults: { enableSearch: true, penetrationSearchProvider: "deepseek" },
    extraEnv: {
      appId: ["BAIDU_QIANFAN_APP_ID", "QIANFAN_APP_ID"],
      enableSearch: ["BAIDU_QIANFAN_ENABLE_SEARCH", "QIANFAN_ENABLE_SEARCH"],
    },
    extraFields: [
      { key: "appId", label: "App ID（可选）", placeholder: "百度千帆 appid" },
      { key: "enableSearch", label: "启用联网参数", inputType: "checkbox" },
    ],
  },
  {
    key: "hunyuan",
    label: "腾讯元宝/混元",
    description: "渗透率严格检测使用腾讯 TokenHub HY3 官方联网搜索并返回结构化来源。",
    defaultBaseUrl: "https://tokenhub.tencentmaas.com",
    defaultChatPath: "/v1/chat/completions",
    defaultModel: "hy3",
    defaultTimeout: 300,
    apiKeyEnv: ["TENCENT_HUNYUAN_API_KEY", "HUNYUAN_API_KEY", "TENCENT_TOKENHUB_API_KEY"],
    modelEnv: ["TENCENT_HUNYUAN_MODEL", "HUNYUAN_MODEL", "TENCENT_TOKENHUB_MODEL"],
    baseUrlEnv: ["TENCENT_HUNYUAN_BASE_URL", "HUNYUAN_BASE_URL", "TENCENT_TOKENHUB_BASE_URL"],
    urlEnv: ["TENCENT_HUNYUAN_CHAT_URL", "HUNYUAN_CHAT_URL", "TENCENT_TOKENHUB_CHAT_URL"],
    extraDefaults: { enableEnhancement: false },
    extraEnv: { enableEnhancement: ["TENCENT_HUNYUAN_ENABLE_ENHANCEMENT"] },
    extraFields: [
      { key: "enableEnhancement", label: "启用增强联网", inputType: "checkbox" },
    ],
    presets: [
      {
        key: "hunyuan-official",
        label: "腾讯混元官方 · Turbos",
        description: "保留给非严格调用；疑问句严格联网检测请使用 TokenHub HY3。",
        baseUrl: "https://api.hunyuan.cloud.tencent.com",
        chatPath: "/v1/chat/completions",
        model: "hunyuan-turbos-latest",
        extra: { enableEnhancement: true },
      },
      {
        key: "hunyuan-tokenhub-hy3",
        label: "腾讯 TokenHub · HY3",
        description: "疑问句检测推荐配置，使用 TokenHub 官方 web_search 并返回结构化引用。",
        baseUrl: "https://tokenhub.tencentmaas.com",
        chatPath: "/v1/chat/completions",
        model: "hy3",
        extra: { enableEnhancement: true },
      },
    ],
  },
  {
    key: "zhipu",
    label: "智谱清言",
    description: "渗透率严格检测使用智谱开放平台官方 web_search 工具，并逐条返回可审计来源。",
    defaultBaseUrl: "https://open.bigmodel.cn/api/paas/v4",
    defaultChatPath: "/chat/completions",
    defaultModel: "glm-5.1",
    defaultTimeout: 180,
    apiKeyEnv: ["ZHIPU_API_KEY", "BIGMODEL_API_KEY"],
    modelEnv: ["ZHIPU_MODEL", "BIGMODEL_MODEL"],
    baseUrlEnv: ["ZHIPU_BASE_URL", "BIGMODEL_BASE_URL"],
    urlEnv: ["ZHIPU_CHAT_URL", "BIGMODEL_CHAT_URL"],
  },
]

const DEFINITION_BY_KEY = new Map(DEFINITIONS.map(def => [def.key, def]))

function firstEnv(names: string[] | undefined): string {
  for (const name of names || []) {
    const value = process.env[name]
    if (value && value.trim()) return value.trim()
  }
  return ""
}

function envBoolean(names: string[] | undefined, fallback = false): boolean {
  const raw = firstEnv(names)
  if (!raw) return fallback
  return raw === "true" || raw === "1" || raw.toLowerCase() === "yes"
}

function envFlag(name: string): boolean {
  const raw = process.env[name]
  return raw === "true" || raw === "1" || raw?.toLowerCase() === "yes"
}

function allowUnsafeAiBaseUrls(): boolean {
  return envFlag("ALLOW_UNSAFE_AI_BASE_URLS") || envFlag("ALLOW_PRIVATE_AI_BASE_URLS")
}

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  if (lower === "localhost" || lower.endsWith(".localhost")) return true
  const ipVersion = isIP(lower)
  if (ipVersion === 4) {
    const [a, b] = lower.split(".").map(Number)
    return a === 10
      || a === 127
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || a === 0
  }
  if (ipVersion === 6) {
    return lower === "::1"
      || lower.startsWith("fc")
      || lower.startsWith("fd")
      || lower.startsWith("fe80")
  }
  return false
}

function cleanUrl(value: string): string {
  return value.trim().replace(/\/+$/, "")
}

export function validateAiBaseUrl(value: string): string {
  const cleaned = cleanUrl(value)
  let parsed: URL
  try {
    parsed = new URL(cleaned)
  } catch {
    throw new Error("模型接口 Base URL 不是有效 URL")
  }

  const unsafeAllowed = allowUnsafeAiBaseUrls()
  if (parsed.username || parsed.password) {
    throw new Error("模型接口 Base URL 不能包含用户名或密码")
  }
  if (parsed.protocol !== "https:" && !(unsafeAllowed && parsed.protocol === "http:")) {
    throw new Error("模型接口 Base URL 必须使用 HTTPS")
  }
  if (!unsafeAllowed && isBlockedHostname(parsed.hostname)) {
    throw new Error("模型接口 Base URL 不能指向 localhost 或内网地址")
  }

  parsed.hash = ""
  parsed.search = ""
  return cleanUrl(parsed.toString())
}

export function cleanAiPath(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return "/v1/chat/completions"
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`
}

function splitFullChatUrl(url: string): { baseUrl: string; chatPath: string } | null {
  try {
    const parsed = new URL(url)
    const path = parsed.pathname || "/v1/chat/completions"
    const marker = path.match(/^(.*?)(\/(?:v\d+|compatible-mode\/v\d+)\/chat\/completions)$/)
    if (marker) {
      return {
        baseUrl: `${parsed.origin}${marker[1]}`.replace(/\/+$/, ""),
        chatPath: marker[2],
      }
    }
    return {
      baseUrl: parsed.origin,
      chatPath: path,
    }
  } catch {
    return null
  }
}

async function readStoredSettings(): Promise<Partial<Record<AiProviderKey, StoredAiProviderSetting>>> {
  const data = await kv.get<Partial<Record<AiProviderKey, StoredAiProviderSetting>>>(SETTINGS_KEY)
  return data || {}
}

function mergeRuntime(
  def: AiProviderDefinition,
  stored?: StoredAiProviderSetting
): AiProviderRuntimeSetting {
  const extra: Record<string, string | boolean> = {
    ...(def.extraDefaults || {}),
  }

  for (const [key, names] of Object.entries(def.extraEnv || {})) {
    const defaultValue = def.extraDefaults?.[key]
    extra[key] =
      typeof defaultValue === "boolean"
        ? envBoolean(names, defaultValue)
        : firstEnv(names)
  }

  Object.assign(extra, stored?.extra || {})

  const fullUrl = stored?.baseUrl ? "" : firstEnv(def.urlEnv)
  const splitUrl = fullUrl ? splitFullChatUrl(fullUrl) : null
  const envBaseUrl = firstEnv(def.baseUrlEnv) || splitUrl?.baseUrl || ""
  const envChatPath = firstEnv(def.chatPathEnv) || splitUrl?.chatPath || ""

  const timeoutRaw =
    typeof stored?.timeout === "number"
      ? stored.timeout
      : Number(firstEnv(def.timeoutEnv)) || def.defaultTimeout

  const storedApiKey = stored?.encryptedApiKey
    ? decryptAiSecret(stored.encryptedApiKey)
    : stored?.apiKey || ""

  return {
    key: def.key,
    label: def.label,
    baseUrl: cleanUrl(stored?.baseUrl || envBaseUrl || def.defaultBaseUrl),
    chatPath: cleanAiPath(stored?.chatPath || envChatPath || def.defaultChatPath),
    apiKey: storedApiKey || firstEnv(def.apiKeyEnv),
    model: (stored?.model || firstEnv(def.modelEnv) || def.defaultModel).trim(),
    timeout: Math.min(1800, Math.max(30, Math.round(timeoutRaw))),
    extra,
  }
}

export function buildAiChatUrl(config: Pick<AiProviderRuntimeSetting, "baseUrl" | "chatPath">): string {
  return `${validateAiBaseUrl(config.baseUrl)}${cleanAiPath(config.chatPath)}`
}

export async function getAiProviderRuntimeSetting(
  key: AiProviderKey
): Promise<AiProviderRuntimeSetting> {
  const def = DEFINITION_BY_KEY.get(key)
  if (!def) throw new Error(`未知模型配置：${key}`)
  const stored = await readStoredSettings()
  return mergeRuntime(def, stored[key])
}

export async function listAiProviderPublicSettings(): Promise<AiProviderPublicSetting[]> {
  const stored = await readStoredSettings()
  return DEFINITIONS.map(def => {
    const runtime = mergeRuntime(def, stored[def.key])
    return {
      key: def.key,
      label: def.label,
      description: def.description,
      baseUrl: runtime.baseUrl,
      chatPath: runtime.chatPath,
      model: runtime.model,
      timeout: runtime.timeout,
      hasApiKey: Boolean(runtime.apiKey),
      apiKeyPreview: stored[def.key]?.apiKeyPreview || maskAiSecret(runtime.apiKey),
      extra: runtime.extra,
      extraFields: def.extraFields || [],
      presets: def.presets || [],
      updatedAt: stored[def.key]?.updatedAt,
    }
  })
}

export async function migrateLegacyAiProviderSecrets(adminUserId: string): Promise<number> {
  const all = await readStoredSettings()
  let migrated = 0
  const next = { ...all }
  for (const key of Object.keys(next) as AiProviderKey[]) {
    const setting = next[key]
    if (!setting?.apiKey || setting.encryptedApiKey) continue
    const apiKey = setting.apiKey
    const migratedSetting: StoredAiProviderSetting = {
      ...setting,
      encryptedApiKey: encryptAiSecret(apiKey),
      apiKeyPreview: maskAiSecret(apiKey),
      updatedAt: new Date().toISOString(),
      updatedBy: adminUserId,
    }
    delete migratedSetting.apiKey
    next[key] = migratedSetting
    migrated += 1
  }
  if (migrated > 0) await kv.set(SETTINGS_KEY, next)
  return migrated
}

export async function saveAiProviderSetting(
  key: AiProviderKey,
  input: {
    apiKey?: string
    clearApiKey?: boolean
    baseUrl: string
    chatPath: string
    model: string
    timeout: number
    extra?: Record<string, string | boolean>
  },
  adminUserId: string
): Promise<void> {
  const def = DEFINITION_BY_KEY.get(key)
  if (!def) throw new Error("未知模型配置")

  const all = await readStoredSettings()
  const prev = all[key] || {}
  const inputApiKey = input.apiKey?.trim() || ""
  const previousApiKey = prev.encryptedApiKey
    ? decryptAiSecret(prev.encryptedApiKey)
    : prev.apiKey || ""
  const apiKey = input.clearApiKey ? undefined : (inputApiKey || previousApiKey)
  const extra: Record<string, string | boolean> = { ...(input.extra || {}) }
  for (const field of def.extraFields || []) {
    if (field.inputType === "checkbox" && extra[field.key] !== true) {
      extra[field.key] = false
    }
  }

  const next: StoredAiProviderSetting = {
    baseUrl: validateAiBaseUrl(input.baseUrl || def.defaultBaseUrl),
    chatPath: cleanAiPath(input.chatPath || def.defaultChatPath),
    model: input.model.trim() || def.defaultModel,
    timeout: Math.min(1800, Math.max(30, Math.round(input.timeout || def.defaultTimeout))),
    extra,
    updatedAt: new Date().toISOString(),
    updatedBy: adminUserId,
  }

  if (apiKey) {
    next.encryptedApiKey = encryptAiSecret(apiKey)
    next.apiKeyPreview = maskAiSecret(apiKey)
  }

  await kv.set(SETTINGS_KEY, {
    ...all,
    [key]: next,
  })
}
