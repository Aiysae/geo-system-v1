import type { ArticleModelProviderKey } from "@/types"

export const DEFAULT_ARTICLE_MODEL_PROVIDER = "qwen" satisfies ArticleModelProviderKey
export const DEFAULT_ARTICLE_MODEL = "qwen-flash"

export function isQwenFlashArticleModel(provider: ArticleModelProviderKey, model: string): boolean {
  return provider === "qwen" && /^qwen(?:[\d.]+)?-flash(?:-|$)/i.test(model)
}

export function hasExplicitArticleModelSelection(value: {
  modelProvider?: ArticleModelProviderKey
  modelSelectionSource?: "default" | "user"
} | undefined): boolean {
  if (!value?.modelProvider) return false
  if (value.modelSelectionSource === "user") return true
  if (value.modelSelectionSource === "default") return false
  return value.modelProvider !== "article"
}
