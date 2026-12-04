import type { ModelKey } from "@/types"

/** These question-detection models answer with their own vendor and search with DeepSeek. */
export function isDeepSeekQuestionSearchModel(model: ModelKey): boolean {
  return model === "doubao" || model === "kimi" || model === "qwen"
}
