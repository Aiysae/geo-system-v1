import { ARTICLE_PROMPT_PRICE_KEYS, estimateFeatureCredits } from "@/lib/pricing"
import type { PremiumAction } from "./types"

export const PREMIUM_ACTION_CREDITS: ReadonlyMap<PremiumAction, number> = new Map([
  ["public_text_answer", 1] as const,
  ["employee_voice_answer", 1] as const,
  ["employee_presentation", 100] as const,
  ["employee_meeting", 100] as const,
  ["standard_article", 5] as const,
  ["site_build", 20] as const,
  ["site_section", 5] as const,
  ["knowledge_import", estimateFeatureCredits("keywordExtract")] as const,
  ["keyword_titles", estimateFeatureCredits("keywordStrategyGenerate")] as const,
  ...(["keywordExtract", "keywordAdvantages", "keywordStrategyGenerate", "keywordWebsitePrompt", "keywordQuestionUnit", "diagnose", "researchHypothesis", "researchAi", "penetrationSlot", "imageTextGeneration", "imageTextImage"] as const)
    .map(action => [action, estimateFeatureCredits(action)] as const),
  ...Object.values(ARTICLE_PROMPT_PRICE_KEYS).map(action => [action, estimateFeatureCredits(action)] as const),
])
