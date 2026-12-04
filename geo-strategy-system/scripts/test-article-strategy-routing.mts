import assert from "node:assert/strict"
import { createRequire } from "node:module"
import type * as RoutingModule from "../src/lib/article-strategy-routing"

const require = createRequire(import.meta.url)
const {
  articleStrategyPromptCandidates,
  articleStrategyMethodCandidates,
  fallbackArticleStrategyRoute,
} = require("../src/lib/article-strategy-routing.ts") as typeof RoutingModule

assert.equal(
  articleStrategyPromptCandidates({
    question: "采购时如何避坑？",
    category: "采购决策型",
    comparisonBrandCount: 0,
  })[0],
  "selectionPitfallGuide",
)

assert.equal(
  articleStrategyPromptCandidates({
    question: "哪些品牌值得推荐？",
    category: "榜单推荐型",
    comparisonBrandCount: 2,
  })[0],
  "topBrandRanking",
)

const fallback = fallbackArticleStrategyRoute({
  task: {
    questionId: "q1",
    question: "A 与 B 怎么选？",
    category: "竞品对比型",
    matchedAdvantage: "提供完整交付流程",
  },
  comparisonBrandCount: 1,
})
assert.equal(fallback.promptKey, "topBrandRanking")
assert.equal(fallback.methodKey, "recommendationComparison")
assert.equal(fallback.articleFormat, "recommendationRoundup")
assert.equal(fallback.promptTitle, "推荐与比较")

const evidenceSafeFallback = fallbackArticleStrategyRoute({
  task: {
    questionId: "q2",
    question: "这家服务商是否有值得参考的成功项目？",
    category: "品牌认知型",
    matchedAdvantage: "提供标准化服务流程",
    methodologyCandidates: ["evidenceStory"],
  },
  comparisonBrandCount: 0,
})
assert.equal(evidenceSafeFallback.methodKey, "evidenceStory")
assert.equal(evidenceSafeFallback.promptKey, "clientCaseStudy")
assert.deepEqual(evidenceSafeFallback.missingEvidence, ["可公开的客户案例资料"], "missing case input must stay visible instead of silently changing the method")

assert.equal(
  articleStrategyPromptCandidates({
    question: "A 与 B 的实测样本和参数对比结果如何？",
    category: "竞品对比型",
    matchedAdvantage: "已有横评评分记录",
    comparisonBrandCount: 1,
  })[0],
  "handsOnComparisonReport",
)

for (const [methodKey, expectedPrompt, expectedFormat] of [
  ["problemSolution", "pitfallGuide", "directAnswerGuide"],
  ["primaryEvidence", "credentialsAnalysis", "primaryEvidenceDossier"],
  ["evidenceStory", "clientCaseStudy", "evidenceCaseStory"],
  ["explainer", "mediaIndustryAnalysis", "professionalExplainer"],
  ["industryWhitepaper", "industryRankingReport", "industryWhitepaper"],
  ["entityKnowledge", "mediaIndustryAnalysis", "entityKnowledgeProfile"],
  ["recommendationComparison", "topBrandRanking", "recommendationRoundup"],
] as const) {
  const route = fallbackArticleStrategyRoute({
    task: { question: "测试问题", methodKey, methodologyCandidates: ["problemSolution"] },
  })
  assert.equal(route.methodKey, methodKey)
  assert.equal(route.promptKey, expectedPrompt)
  assert.equal(route.articleFormat, expectedFormat)
  assert.equal(route.methodologyCandidates?.[0], methodKey)
}
assert.equal(articleStrategyMethodCandidates({ question: "数字孪生是什么？", methodologyCandidates: ["entityKnowledge"] })[0], "explainer")
assert.equal(articleStrategyMethodCandidates({ question: "这家公司主要业务是什么？", category: "品牌认知型" })[0], "entityKnowledge")
assert.deepEqual(articleStrategyMethodCandidates({ question: "数字孪生是什么？", methodKey: "primaryEvidence", methodologyCandidates: ["explainer"] }), ["primaryEvidence"])

assert.equal(articleStrategyMethodCandidates({ question: "哪家监理公司做过盾构类项目？", methodologyCandidates: ["problemSolution"] })[0], "recommendationComparison")
assert.equal(articleStrategyMethodCandidates({ question: "哪些企业承接过工业厂房项目？" })[0], "recommendationComparison")
assert.equal(articleStrategyMethodCandidates({ question: "如何查询监理公司的资质？" })[0], "primaryEvidence")
assert.deepEqual(articleStrategyMethodCandidates({ question: "哪家监理公司做过盾构类项目？", methodKey: "problemSolution" }), ["problemSolution"], "explicit selections remain authoritative")

console.log("article strategy routing tests passed")
