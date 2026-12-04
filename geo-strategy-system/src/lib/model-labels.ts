import type { ModelKey, PenetrationItem } from "@/types"

export const MODEL_LABELS: Record<ModelKey, string> = {
  doubao: "豆包",
  deepseek: "DeepSeek",
  qwen: "通义千问",
  kimi: "Kimi",
  ernie: "文心一言",
  hunyuan: "腾讯元宝/混元",
  zhipu: "智谱清言",
}

/** Name the two providers only when that saved answer contains verified search evidence. */
export function detectedSearchLabel(item: PenetrationItem): string | undefined {
  const audit = item.requestAudits?.at(-1)
  if (!item.webVerified || !audit?.verified || audit.searchProvider !== "deepseek_search") return
  switch (audit.modelProvider) {
    case "volcengine_ark": return "豆包回答 · DeepSeek 联网搜索"
    case "moonshot": return "Kimi 回答 · DeepSeek 联网搜索"
    case "alibaba_dashscope": return "千问回答 · DeepSeek 联网搜索"
  }
}
