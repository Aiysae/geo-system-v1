import type { ArticlePromptKey } from "@/types"
import type { ArticleOutputKind } from "@/types/content-output"

/** Infer historical requests; reject unopened forms before reserving any credits. */
export function resolveArticleOutputKind(
  promptKey: ArticlePromptKey,
  requested?: unknown,
): ArticleOutputKind {
  const inferred: ArticleOutputKind = promptKey === "shortVideoScript"
    || promptKey === "brandSingleQuestionVideoScript"
    ? "videoScript"
    : "article"
  if (requested === undefined) return inferred
  if (requested !== "article" && requested !== "videoScript") {
    throw new Error("当前创作入口支持文章和视频脚本，请选择已开放的内容形式。")
  }
  if (requested !== inferred) {
    throw new Error("内容形式与创作类型不一致，请选择对应的文章或视频脚本。")
  }
  return requested
}
