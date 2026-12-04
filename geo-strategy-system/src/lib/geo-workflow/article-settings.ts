import { getArticlePromptOption, ARTICLE_PROMPT_OPTIONS } from "@/lib/article-prompt-meta"
import { normalizeArticleMethodologySelection } from "@/lib/geo-methodology/compiler"
import { estimateBackgroundJob } from "@/lib/background-job-definitions"
import { ARTICLE_PROMPT_PRICE_KEYS, estimateFeatureCredits } from "@/lib/pricing"
import type { ArticleBatchQuestionTask, Client } from "@/types"
import type { GeoWorkflowInput } from "./types"

/** Reuse the saved article settings; rewrite and video have separate existing entry points. */
export function workflowArticleSettings(client: Client) {
  const saved = client.articleGeneration
  const option = saved?.promptKey && getArticlePromptOption(saved.promptKey)
  const promptKey = option && option.contentKind === "article" && option.supportedModes.includes("batch")
    ? option.key : "selectionPitfallGuide"
  return { promptKey, methodology: normalizeArticleMethodologySelection(saved?.methodology) }
}

export function estimateWorkflowArticleCredits(client: Client, input: GeoWorkflowInput, tasks: ArticleBatchQuestionTask[] = []): number {
  const settings = workflowArticleSettings(client)
  const questions = tasks.length ? tasks.map(task => task.question) : input.writing ? [] : input.questions || []
  const count = input.articleCount || 1
  let perPlatform = 0
  if (!questions.length && settings.methodology.routingVersion === "method-v1" && settings.methodology.mode !== "manual") {
    // Until questions exist, any existing article route may be selected by the original methodology router.
    const ceiling = Math.max(...ARTICLE_PROMPT_OPTIONS.filter(option => option.contentKind === "article")
      .map(option => estimateFeatureCredits(ARTICLE_PROMPT_PRICE_KEYS[option.key])))
    perPlatform = ceiling * count
  } else {
    for (let index = 0; index < count; index++) {
      perPlatform += estimateBackgroundJob("articleGeneration", {
        ...settings, outputKind: "article", coreQuestion: questions[index % questions.length] || "",
        questionIntent: tasks[index % tasks.length]?.intent,
        questionCategory: tasks[index % tasks.length]?.category,
        questionKeyword: tasks[index % tasks.length]?.keyword,
        brandName: client.ourBrand || client.name,
      }).credits
    }
  }
  return perPlatform * (input.platforms?.length || 1)
}
