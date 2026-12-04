import assert from "node:assert/strict"
import { createRequire } from "node:module"
import type * as RegistryModule from "../src/lib/geo-methodology/registry"
import type * as CompilerModule from "../src/lib/geo-methodology/compiler"
import type * as TitleMatrixModule from "../src/lib/geo-methodology/title-matrix"
import type * as ArticleFormatsModule from "../src/lib/geo-methodology/article-formats"
import type * as ReadinessModule from "../src/lib/geo-methodology/readiness"
import type * as KnowledgeModule from "../src/lib/client-knowledge-base"
import type * as QuestionMethodologyModule from "../src/lib/geo-strategy/question-methodology"
import type * as ComparisonBrandsModule from "../src/lib/article-comparison-brands"
import type * as RecipesModule from "../src/lib/geo-methodology/content-recipes"

const require = createRequire(import.meta.url)
const {
  GEO_METHODOLOGIES,
  GEO_METHODOLOGY_VERSION,
  resolveArticlePromptKey,
} = require("../src/lib/geo-methodology/registry.ts") as typeof RegistryModule
const {
  compileGeoArticleMethodology,
  normalizeArticleMethodologySelection,
} = require("../src/lib/geo-methodology/compiler.ts") as typeof CompilerModule
const { buildGeoTitleMatrix } = require("../src/lib/geo-methodology/title-matrix.ts") as typeof TitleMatrixModule
const { GEO_ARTICLE_FORMATS } = require("../src/lib/geo-methodology/article-formats.ts") as typeof ArticleFormatsModule
const {
  evaluateArticleReadiness,
} = require("../src/lib/geo-methodology/readiness.ts") as typeof ReadinessModule
const {
  getKnowledgeBaseHealth,
  buildKnowledgeContext,
  mergeExtractedProfileIntoKnowledgeBase,
  normalizeClientKnowledgeBase,
  selectKnowledgeAssets,
  selectKnowledgeAssetsWithTrace,
} = require("../src/lib/client-knowledge-base.ts") as typeof KnowledgeModule
const {
  GEO_CONTENT_RECIPES,
  GEO_CONTENT_RECIPE_VERSION,
} = require("../src/lib/geo-methodology/content-recipes.ts") as typeof RecipesModule
const { classifyQuestionMethodology } = require("../src/lib/geo-strategy/question-methodology.ts") as typeof QuestionMethodologyModule
const { normalizeArticleComparisonBrands } = require("../src/lib/article-comparison-brands.ts") as typeof ComparisonBrandsModule
const forbiddenSourceLabel = String.fromCodePoint(0x8001, 0x80e1)

assert.equal(Object.keys(GEO_METHODOLOGIES).length, 7)
assert.equal(Object.keys(GEO_ARTICLE_FORMATS).length, 11)
assert.equal(Object.keys(GEO_CONTENT_RECIPES).length, 7)
assert.match(GEO_CONTENT_RECIPE_VERSION, /^shitu-content-recipe-/)
assert.match(GEO_METHODOLOGY_VERSION, /^shitu-geo-/)
assert.equal(JSON.stringify(GEO_METHODOLOGIES).includes(forbiddenSourceLabel), false)
assert.equal(JSON.stringify(GEO_ARTICLE_FORMATS).includes(forbiddenSourceLabel), false)

const knowledgeBase = mergeExtractedProfileIntoKnowledgeBase({
  subjectType: "brand",
  subjectName: "测试品牌",
  aliases: ["TEST"],
  profile: {
    subject_type: "brand",
    project_name: "测试项目",
    industry: "企业服务",
    audience: "企业负责人",
    product_description: "提供企业内容服务",
    pain_points: [{ id: "p1", text: "资料分散", enabled: true, confidence: "high" }],
    advantages: [{ id: "a1", text: "统一资料管理", enabled: true, confidence: "high" }],
    weaknesses: [],
    competitors: [],
    scenes: [{ id: "s1", text: "采购评估", enabled: true, confidence: "high" }],
    knowledge_assets: [{
      kind: "credential",
      title: "服务认证",
      content: "认证信息可通过公开页面核验",
      evidence_level: "official",
      source_urls: ["https://example.com/certificate"],
      tags: ["认证"],
    }],
    geo_goals: "提升认知",
    source_notes: "用户提供",
  },
})
assert.ok(knowledgeBase.assets.some(item => item.kind === "credential"))
assert.ok(selectKnowledgeAssets({
  knowledgeBase,
  query: "服务认证怎么核验",
  preferredKinds: ["credential"],
})[0]?.kind === "credential")
assert.equal(knowledgeBase.schemaVersion, 2)
assert.ok(knowledgeBase.revision >= 2)
assert.ok(knowledgeBase.entities.some(item => item.name === "测试品牌"))
assert.ok(knowledgeBase.claims.some(item => item.assetId && item.kind === "credential"))
assert.ok(knowledgeBase.sources.some(item => item.url === "https://example.com/certificate"))
assert.ok(getKnowledgeBaseHealth(knowledgeBase).sourceLinked > 0)

const migrated = normalizeClientKnowledgeBase({
  schemaVersion: 1,
  subjectType: "brand",
  subjectName: "旧客户",
  aliases: ["OLD"],
  assets: [{
    id: "legacy_asset",
    kind: "report",
    title: "旧版报告",
    content: "一条可迁移事实",
    evidenceLevel: "official",
    status: "sourceLinked",
    sourceUrls: ["https://example.com/report"],
    tags: ["报告"],
    updatedAt: "2026-07-01T00:00:00.000Z",
  }],
}, { subjectType: "brand", subjectName: "旧客户" })
assert.equal(migrated.schemaVersion, 2)
assert.equal(migrated.assets.length, 1)
assert.equal(migrated.claims[0]?.assetId, "legacy_asset")
assert.equal(migrated.sources[0]?.url, "https://example.com/report")

const filteredKnowledge = normalizeClientKnowledgeBase({
  ...migrated,
  assets: [
    migrated.assets[0],
    { ...migrated.assets[0], id: "conflicted", title: "冲突资料", status: "conflicted" },
    { ...migrated.assets[0], id: "expired", title: "过期资料", status: "expired" },
  ],
}, { subjectType: "brand", subjectName: "旧客户" })
assert.deepEqual(
  selectKnowledgeAssets({ knowledgeBase: filteredKnowledge, query: "报告事实" }).map(item => item.id),
  ["legacy_asset"],
)

const noisyKnowledge = normalizeClientKnowledgeBase({
  ...knowledgeBase,
  assets: [
    ...knowledgeBase.assets,
    ...Array.from({ length: 18 }, (_, index) => ({
      id: `unrelated_${index}`,
      kind: "advantage",
      title: `无关餐饮资料 ${index + 1}`,
      content: "火锅底料供应和门店菜单信息，与企业内容服务无关。".repeat(60),
      evidenceLevel: "primary",
      status: "provided",
      sourceUrls: [],
      tags: ["餐饮"],
      subjectName: "测试品牌",
      updatedAt: "2026-08-01T00:00:00.000Z",
    })),
    {
      id: "competitor_private",
      kind: "competitor",
      title: "竞品乙",
      content: "竞品乙的服务说明",
      evidenceLevel: "context",
      status: "provided",
      sourceUrls: [],
      tags: ["竞品"],
      subjectName: "测试品牌",
      updatedAt: "2026-08-01T00:00:00.000Z",
    },
  ],
}, { subjectType: "brand", subjectName: "测试品牌" })
const focusedSelection = selectKnowledgeAssetsWithTrace({
  knowledgeBase: noisyKnowledge,
  query: "企业内容服务的认证怎么核验",
  preferredKinds: ["credential"],
  articleFormat: "directAnswerGuide",
})
assert.ok(focusedSelection.assets.length <= 5)
assert.ok(focusedSelection.assets.some(item => item.kind === "credential"))
assert.ok(!focusedSelection.assets.some(item => item.id.startsWith("unrelated_")))
assert.ok(!focusedSelection.assets.some(item => item.kind === "competitor"))
assert.ok(buildKnowledgeContext(
  focusedSelection.assets,
  noisyKnowledge,
  focusedSelection.policy,
).length <= focusedSelection.policy.maxContextChars)

const comparisonSelection = selectKnowledgeAssetsWithTrace({
  knowledgeBase: noisyKnowledge,
  query: "测试品牌和竞品乙的服务对比",
  articleFormat: "neutralComparisonReview",
  allowCompetitors: true,
})
assert.ok(comparisonSelection.assets.some(item => item.id === "competitor_private"))

const questionMetadata = classifyQuestionMethodology({
  category: "采购决策型",
  question: "采购企业内容服务前要核验哪些资质？",
  intent: "降低采购风险",
})
assert.equal(questionMetadata.queryStyle, "evidence")
assert.equal(questionMetadata.methodologyCandidates[0], "primaryEvidence")
assert.equal(questionMetadata.articleFormatCandidates[0], "primaryEvidenceDossier")
assert.equal(questionMetadata.titleStrategyCandidates[0], "evidenceHook")

const compiled = compileGeoArticleMethodology({
  promptKey: "credentialsAnalysis",
  selection: normalizeArticleMethodologySelection({
    mode: "manual",
    methodKey: "primaryEvidence",
    articleFormat: "primaryEvidenceDossier",
    targetPlatform: "officialSite",
    brandLayout: "singlePrimary",
    titleStrategy: "evidenceHook",
  }),
  knowledgeBase,
  coreQuestion: "采购企业内容服务前要核验哪些资质？",
  questionIntent: "降低采购风险",
  questionSubIntent: "核验服务资质",
  questionCategory: "采购决策型",
  matchedAdvantage: "统一资料管理",
  primarySubject: "测试品牌",
  comparisonBrands: [],
})
assert.equal(compiled.enabled, true)
assert.equal(compiled.trace.methodKey, "primaryEvidence")
assert.equal(compiled.trace.articleFormat, "primaryEvidenceDossier")
assert.ok(compiled.trace.knowledgeAssetIds.length > 0)
assert.match(compiled.systemAddendum, /势途 GEO 方法论/)
assert.equal(`${compiled.systemAddendum}${compiled.userAddendum}`.includes(forbiddenSourceLabel), false)

const repairedConflict = compileGeoArticleMethodology({
  promptKey: "credentialsAnalysis",
  selection: normalizeArticleMethodologySelection({
    mode: "manual",
    methodKey: "primaryEvidence",
    articleFormat: "fieldReviewQa",
  }),
  knowledgeBase,
  coreQuestion: "采购前怎么核验证据？",
  primarySubject: "测试品牌",
})
assert.equal(repairedConflict.trace.articleFormat, "primaryEvidenceDossier")
assert.ok((repairedConflict.trace.resolutionNotes || []).length > 0)

const handsOn = compileGeoArticleMethodology({
  promptKey: "handsOnComparisonReport",
  coreQuestion: "实际体验如何？",
  primarySubject: "测试品牌",
})
assert.equal(handsOn.trace.methodKey, "evidenceStory")
assert.equal(handsOn.trace.articleFormat, "fieldReviewQa")

const shortVideo = compileGeoArticleMethodology({
  promptKey: "shortVideoScript",
  coreQuestion: "测试问题",
  primarySubject: "测试品牌",
})
assert.equal(shortVideo.enabled, false, "short-video prompt must remain outside the long-form compiler")

const titles = buildGeoTitleMatrix({
  coreQuestion: "企业怎么选择内容服务？",
  primarySubject: "测试品牌",
  questionCategory: "采购决策型",
  targetPlatform: "sohu",
  titleStrategy: "decisionCriteria",
})
assert.equal(titles.length, 5)
assert.deepEqual(titles.map(item => item.dimension), ["问题", "人群", "场景", "决策", "证据"])

const oldSelection = normalizeArticleMethodologySelection({
  mode: "auto",
  targetPlatform: "auto",
})
assert.equal(oldSelection.articleFormat, "auto", "legacy saved state must migrate without errors")

const readiness = evaluateArticleReadiness({
  promptKey: "competitorComparison",
  selection: normalizeArticleMethodologySelection({
    articleFormat: "neutralComparisonReview",
  }),
  coreQuestion: "服务方案甲和方案乙应该怎么比较？",
  primarySubject: "示例主体甲",
  business: "企业内容服务",
  comparisonBrands: [],
})
assert.equal(readiness.ready, false)
assert.ok(readiness.issues.some(item => item.code === "missing_comparison_subject"))

const brands = normalizeArticleComparisonBrands(Array.from({ length: 12 }, (_, index) => ({
  id: `brand_${index}`,
  name: `品牌${index + 1}`,
  aliases: [],
  materials: `资料${index + 1}`,
  sourceUrls: [],
  role: index === 0 ? "benchmark" : "supporting",
})))
assert.equal(brands.length, 9)
assert.equal(brands[0]?.role, "benchmark")

const newAuto = normalizeArticleMethodologySelection({ mode: "auto", routingVersion: "method-v1" })
for (const [question, category, expectedMethod, expectedFormat] of [
  ["数字孪生是什么？", "", "explainer", "professionalExplainer"],
  ["测试品牌主要做什么？", "品牌认知型", "entityKnowledge", "entityKnowledgeProfile"],
] as const) {
  const compiled = compileGeoArticleMethodology({
    promptKey: "thirdPartyObservation", selection: newAuto, coreQuestion: question,
    questionCategory: category, primarySubject: "测试品牌", knowledgeBase,
  })
  const ready = evaluateArticleReadiness({
    promptKey: "thirdPartyObservation", selection: newAuto, coreQuestion: question,
    questionCategory: category, primarySubject: "测试品牌", business: "软件服务", knowledgeBase,
  })
  assert.equal(compiled.trace.methodKey, expectedMethod)
  assert.equal(compiled.trace.articleFormat, expectedFormat)
  assert.equal(ready.articleFormat, expectedFormat, "preflight and generation must resolve the same method")
  assert.ok(!ready.issues.some(issue => /comparison|supporting/.test(issue.code)))
  assert.match(compiled.trace.methodVersion || "", /^laohu-article-methods-/)
  assert.ok(compiled.trace.sourceReferences?.every(reference => reference.includes("#sha256=")))
  assert.equal(compiled.planStructure?.length, 5)
}
const guideSelection = normalizeArticleMethodologySelection({ mode: "manual", methodKey: "primaryEvidence", routingVersion: "method-v1" })
const methodGuide = compileGeoArticleMethodology({ promptKey: "credentialsAnalysis", selection: guideSelection, coreQuestion: "如何选型？", primarySubject: "测试品牌", knowledgeBase })
assert.match(methodGuide.planStructure?.[0] || "", /问题与痛点/)
assert.equal(methodGuide.systemAddendum.includes("标准结构：核心结论 -> 证据目录"), false)
assert.equal(methodGuide.userAddendum.includes("更新时间更近的内容为准"), false)
assert.equal(resolveArticlePromptKey({ promptKey: "pitfallGuide", selection: { ...newAuto, mode: "manual", methodKey: "explainer" } }), "mediaIndustryAnalysis")
assert.equal(resolveArticlePromptKey({ promptKey: "thirdPartyObservation", selection: newAuto, coreQuestion: "资料分散怎么办？" }), "pitfallGuide")
assert.equal(resolveArticlePromptKey({ promptKey: "thirdPartyObservation", selection: oldSelection, coreQuestion: "资料分散怎么办？" }), "thirdPartyObservation", "existing queued task pricing stays unchanged")
assert.equal(compileGeoArticleMethodology({ promptKey: "thirdPartyObservation", selection: oldSelection, coreQuestion: "数字孪生是什么？", primarySubject: "测试品牌" }).trace.methodKey, "recommendationComparison")

// Seven methods must retain both the material boundary and their own structure,
// with/without supporting material. Foreign examples remain excluded even when
// they share the question's exact vocabulary and are explicitly requested.
const materialBase = { kind: "case", title: "工业探针校准资料", content: "工业探针校准案例、过程、结果及行业研究样本记录。", evidenceLevel: "primary", status: "verified", sourceUrls: ["https://example.com/probe-record"], tags: [], updatedAt: "2026-11-05T00:00:00.000Z" }
const isolatedKnowledge = normalizeClientKnowledgeBase({
  subjectType: "brand", subjectName: "验收工业企业", aliases: [],
  assets: [
    { ...materialBase, id: "own-record", subjectName: "验收工业企业" },
    { ...materialBase, id: "wood-example", subjectName: "木点点", content: "工业探针校准：木点点的外部案例样本。" },
    { ...materialBase, id: "rera-example", subjectName: "RERA源木匠心", content: "工业探针校准：RERA的同地址样本。" },
    { ...materialBase, id: "old-conflict", subjectName: "验收工业企业", status: "conflicted", content: "工业探针校准：冲突旧值888。" },
    { ...materialBase, id: "new-conflict", subjectName: "验收工业企业", status: "conflicted", content: "工业探针校准：冲突新值999。", updatedAt: "2026-12-01T00:00:00.000Z" },
    { ...materialBase, id: "pending-example", subjectName: "验收工业企业", status: "pendingReview", content: "工业探针校准：D237XXXXXX待核对样例。" },
  ],
}, { subjectType: "brand", subjectName: "验收工业企业" })
const completeComparisons = normalizeArticleComparisonBrands([{ name: "独立对比乙", materials: "乙的独立工业探针规格资料", sourceUrls: ["https://example.com/b"] }])
const missingMaterialWarnings: Partial<Record<keyof typeof GEO_METHODOLOGIES, string>> = {
  primaryEvidence: "missing_evidence_source", evidenceStory: "missing_case_evidence",
  industryWhitepaper: "missing_research_evidence", recommendationComparison: "missing_supporting_subject",
}
for (const methodKey of Object.keys(GEO_METHODOLOGIES) as Array<keyof typeof GEO_METHODOLOGIES>) {
  const selection = normalizeArticleMethodologySelection({ mode: "manual", methodKey, routingVersion: "method-v1", targetPlatform: "officialSite" })
  for (const supplied of [true, false]) {
    const args = {
      promptKey: "thirdPartyObservation" as const, selection, coreQuestion: "工业探针校准怎么核验？", primarySubject: "验收工业企业", business: "工业检测设备",
      knowledgeBase: supplied ? isolatedKnowledge : undefined,
      comparisonBrands: supplied ? completeComparisons : [],
      knowledgeAssetIds: isolatedKnowledge.assets.map(asset => asset.id),
    }
    const compiled = compileGeoArticleMethodology(args)
    assert.equal(compiled.trace.methodKey, methodKey)
    assert.deepEqual(compiled.trace.knowledgeAssetIds, supplied ? ["own-record"] : [])
    assert.doesNotMatch(compiled.userAddendum, /木点点|RERA|D237XXXXXX|888|999/)
    const report = evaluateArticleReadiness(args)
    assert.equal(report.ready, true, "material warnings do not invent proof or add confirmation gates")
    const warningCode = missingMaterialWarnings[methodKey]
    if (supplied) assert.deepEqual(report.issues, [], methodKey)
    else if (warningCode) assert.ok(report.issues.some(issue => issue.code === warningCode), methodKey)
  }
}

console.log("GEO methodology passed: registry, assets, routing, titles, seven methods × two material conditions, subject/conflict/pending-example isolation")
