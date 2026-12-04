import { MODEL_LABELS } from "@/lib/model-labels"

/** Local brand assets and their provenance are documented in public/model-logos/README.md. */
export const MODEL_BRANDS = {
  doubao: { label: MODEL_LABELS.doubao, logo: "/model-logos/doubao.png" },
  deepseek: { label: MODEL_LABELS.deepseek, logo: "/model-logos/deepseek.ico" },
  qwen: { label: MODEL_LABELS.qwen, logo: "/model-logos/qwen.png" },
  kimi: { label: MODEL_LABELS.kimi, logo: "/model-logos/kimi.ico" },
  ernie: { label: MODEL_LABELS.ernie, logo: "/model-logos/ernie.ico" },
  hunyuan: { label: MODEL_LABELS.hunyuan, logo: "/model-logos/hunyuan.ico" },
  zhipu: { label: MODEL_LABELS.zhipu, logo: "/model-logos/zhipu.svg" },
  openai: { label: "OpenAI", logo: "/model-logos/openai.svg" },
  anthropic: { label: "Claude", logo: "/model-logos/claude.svg" },
  gemini: { label: "Gemini", logo: "/model-logos/gemini.svg" },
  zimage: { label: "Z-Image", logo: "/model-logos/tongyi-mai.png" },
  minimax: { label: "MiniMax", logo: "/model-logos/minimax.svg" },
} as const

export type ModelBrand = keyof typeof MODEL_BRANDS

const MODEL_PATTERNS: Array<[ModelBrand, RegExp]> = [
  ["deepseek", /(?:^|[\s/:])deepseek(?:$|[-_\s/])/i],
  ["doubao", /(?:^|[\s/:])(?:doubao|seed)(?:$|[-_\s/])|豆包/i],
  ["qwen", /(?:^|[\s/:])qwen(?:\d|$|[-_\s/])|通义|千问/i],
  ["kimi", /(?:^|[\s/:])(?:kimi|moonshot)(?:$|[-_\s/])/i],
  ["ernie", /(?:^|[\s/:])ernie(?:$|[-_\s/])|文心/i],
  ["hunyuan", /(?:^|[\s/:])(?:hunyuan|yuanbao)(?:$|[-_\s/])|混元|元宝/i],
  ["zhipu", /(?:^|[\s/:])(?:zhipu|glm)(?:$|[-_\s/])|智谱/i],
  ["openai", /(?:^|[\s/:])(?:openai|gpt(?:-?\d)?|chatgpt|o[134])(?:$|[-_.\s/])/i],
  ["anthropic", /(?:^|[\s/:])(?:anthropic|claude)(?:$|[-_\s/])/i],
  ["gemini", /(?:^|[\s/:])gemini(?:$|[-_\s/])/i],
  ["zimage", /^z-image(?:$|[-_ ])/i],
  ["minimax", /(?:^|[\s/:])minimax(?:$|[-_\s/])/i],
]

export function resolveModelBrand(model: string, provider?: string): ModelBrand | undefined {
  const normalized = model.trim().toLowerCase()
  if (normalized.startsWith("gateway:") || ["relay", "openai-compatible", "bai"].includes(normalized)) return undefined
  if (Object.hasOwn(MODEL_BRANDS, normalized)) return normalized as ModelBrand
  const matched = MODEL_PATTERNS.find(([, pattern]) => pattern.test(normalized))?.[0]
  if (matched) return matched
  if (provider) {
    const key = provider.trim().toLowerCase()
    if (Object.hasOwn(MODEL_BRANDS, key)) return key as ModelBrand
    if (key === "yuanbao_search") return "hunyuan"
  }
  return undefined
}

export function getModelLabel(model: string, provider?: string): string {
  const brand = resolveModelBrand(model, provider)
  // Keep a concrete model ID visible; only normalize bare provider keys.
  return brand && (model === brand || model === "yuanbao_search")
    ? MODEL_BRANDS[brand].label
    : model
}
