import type { BackgroundJobKind } from "@/types"
import type { TeamModuleKey } from "@/lib/team-permissions"

const BACKGROUND_JOB_MODULE = {
  articleGeneration: "article",
  queryGeneration: "penetration",
  research: "research",
  diagnosis: "diagnosis",
  competitorCompare: "research",
  keywordExtract: "keyword",
  knowledgeImport: "keyword",
  keywordAdvantages: "keyword",
  keywordStrategy: "keyword",
  keywordTitles: "keyword",
  keywordWebsitePrompt: "keyword",
  videoProduction: "article",
  imageTextGeneration: "article",
  imageTextImage: "article",
} satisfies Record<BackgroundJobKind, TeamModuleKey>

export function moduleForBackgroundJob(kind: BackgroundJobKind): TeamModuleKey {
  return BACKGROUND_JOB_MODULE[kind]
}
