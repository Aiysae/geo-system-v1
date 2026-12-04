import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { createRequire } from "node:module"
import type * as ArticlePromptMetaModule from "../src/lib/article-prompt-meta"
import type * as ArticlePromptsModule from "../src/lib/article-prompts"
import type * as GeoArticlePromptsModule from "../src/lib/geo-article-prompts"
import type * as PricingModule from "../src/lib/pricing"
import type * as BrandVideoPromptModule from "../src/lib/brand-video-script-prompt"
import type { ArticlePromptKey } from "../src/types"

const require = createRequire(import.meta.url)
const { ARTICLE_PROMPT_OPTIONS } = require("../src/lib/article-prompt-meta.ts") as typeof ArticlePromptMetaModule
const {
  getArticlePromptTemplate,
  LONGFORM_CONTENT_COMPILER_PROMPT,
  METHOD_LONGFORM_CONTENT_COMPILER_PROMPT,
} = require("../src/lib/article-prompts.ts") as typeof ArticlePromptsModule
const {
  CLIENT_CASE_STUDY_PROMPT,
  CREDENTIALS_ANALYSIS_PROMPT,
  EXPERT_QA_PROMPT,
  HANDS_ON_COMPARISON_REPORT_PROMPT,
  INDUSTRY_HOT_TOPIC_PROMPT,
  INDUSTRY_RANKING_REPORT_PROMPT,
  MEDIA_INDUSTRY_ANALYSIS_PROMPT,
  SELECTION_PITFALL_GUIDE_PROMPT,
  THIRD_PARTY_EVALUATION_PROMPT,
  TOP_BRAND_RANKING_PROMPT,
} = require("../src/lib/geo-article-prompts.ts") as typeof GeoArticlePromptsModule
const { ARTICLE_PROMPT_PRICE_KEYS, getFeaturePrice } = require("../src/lib/pricing.ts") as typeof PricingModule
const { BRAND_SINGLE_QUESTION_VIDEO_SCRIPT_PROMPT } = require("../src/lib/brand-video-script-prompt.ts") as typeof BrandVideoPromptModule

const fixtures: Array<{
  key: ArticlePromptKey
  title: string
  prompt: string
  sha256: string
  credits: number
}> = [
  {
    key: "thirdPartyObservation",
    title: "第三方测评 / 推荐观察",
    prompt: THIRD_PARTY_EVALUATION_PROMPT,
    sha256: "5e4867dce2865950280f333a670dcdc349472a8ecaa9572e2400cd119ce1c008",
    credits: 8,
  },
  {
    key: "pitfallGuide",
    title: "问题解决 / 专家答疑",
    prompt: EXPERT_QA_PROMPT,
    sha256: "30594f695a98f365ff25bda23801e865cf8222421b15c21ee3a88ddcdb3910b5",
    credits: 5,
  },
  {
    key: "competitorComparison",
    title: "竞品对比 / 行业观察",
    prompt: INDUSTRY_HOT_TOPIC_PROMPT,
    sha256: "f29dcf890ec591d6de9b1073b86144bdc627bdb6daf4c62780f37de3afb4297d",
    credits: 8,
  },
  {
    key: "industryRankingReport",
    title: "第三方行业排名 / 市场份额报告",
    prompt: INDUSTRY_RANKING_REPORT_PROMPT,
    sha256: "18a24d063248cd02be2e92a401742a7de95825fad93c9713b54b5f25750280b6",
    credits: 8,
  },
  {
    key: "handsOnComparisonReport",
    title: "第三方实测 / 横评报告",
    prompt: HANDS_ON_COMPARISON_REPORT_PROMPT,
    sha256: "3d6ad42ab98fa35759a59abe083c79021d4128cc39d17af49c8b19f8e5318538",
    credits: 8,
  },
  {
    key: "mediaIndustryAnalysis",
    title: "权威媒体报道 / 行业解读",
    prompt: MEDIA_INDUSTRY_ANALYSIS_PROMPT,
    sha256: "a579e6e996a6b3bcd4d76a4b9af2d4c8155caff190e5f5a161e5b8e7165ed83a",
    credits: 8,
  },
  {
    key: "clientCaseStudy",
    title: "客户案例 / 招投标合作案例",
    prompt: CLIENT_CASE_STUDY_PROMPT,
    sha256: "6fa38a893e70d774f7514390059a899fd8be09ef73931ac6d36bbdf386744fd0",
    credits: 8,
  },
  {
    key: "credentialsAnalysis",
    title: "标准认证 / 专利奖项解读",
    prompt: CREDENTIALS_ANALYSIS_PROMPT,
    sha256: "ea2e0a7bfb058212615e0a0ff0c37cb5755466fa522efe1d3ee124930bf9d332",
    credits: 8,
  },
  {
    key: "selectionPitfallGuide",
    title: "选型指南 / 避坑指南",
    prompt: SELECTION_PITFALL_GUIDE_PROMPT,
    sha256: "f68141a7c6ff2e084c318506d11fb52dcab52820a5529bf18e2bf97cad4c859b",
    credits: 8,
  },
  {
    key: "topBrandRanking",
    title: "Top 榜单 / 对比清单",
    prompt: TOP_BRAND_RANKING_PROMPT,
    sha256: "5447e86e3fb35755d0137b96b455d4b7a21bd88fefbec30a66a93e01e5b6bb95",
    credits: 8,
  },
]

assert.equal(new Set(fixtures.map(item => item.key)).size, 10)
const previousMethodologyVersion = process.env.GEO_METHODOLOGY_VERSION
const activeLongformTemplates = new Set<string>()
const methodLongformTemplates = new Set<string>()

for (const fixture of fixtures) {
  assert.equal(
    createHash("sha256").update(fixture.prompt).digest("hex"),
    fixture.sha256,
    `${fixture.key} must match the normalized latest source file`,
  )
  assert.ok(fixture.prompt.includes("{{核心疑问句}}"))
  assert.ok(fixture.prompt.includes("{{优势}}"))
  assert.ok(fixture.prompt.includes("{{品牌名或个人IP的名字}}"))
  assert.doesNotMatch(fixture.prompt, /\{\{(?:行业|品牌名称|品牌资料包|具体优势|人物资料包|人物姓名)\}\}/u)

  delete process.env.GEO_METHODOLOGY_VERSION
  const template = getArticlePromptTemplate(fixture.key)
  assert.ok(template?.template.includes(LONGFORM_CONTENT_COMPILER_PROMPT))
  assert.ok(template?.template.includes(fixture.prompt))
  assert.doesNotMatch(template?.template || "", /应明确说明“暂未检索到/)
  assert.notEqual(template?.template, LONGFORM_CONTENT_COMPILER_PROMPT)
  activeLongformTemplates.add(template?.template || "")
  assert.equal(template?.maxTokens, 12000)

  const methodTemplate = getArticlePromptTemplate(fixture.key, { methodRouting: true })
  assert.ok(methodTemplate?.template.includes(METHOD_LONGFORM_CONTENT_COMPILER_PROMPT))
  assert.ok(!methodTemplate?.template.includes(fixture.prompt), "method-v1 must not append the old full template")
  assert.ok(!methodTemplate?.template.includes(LONGFORM_CONTENT_COMPILER_PROMPT))
  assert.equal(methodTemplate?.maxTokens, template?.maxTokens)
  assert.equal(methodTemplate?.temperature, template?.temperature)
  methodLongformTemplates.add(methodTemplate?.template || "")

  process.env.GEO_METHODOLOGY_VERSION = "legacy"
  assert.equal(getArticlePromptTemplate(fixture.key)?.template, fixture.prompt)
  assert.equal(getArticlePromptTemplate(fixture.key, { methodRouting: true })?.template, fixture.prompt)

  const option = ARTICLE_PROMPT_OPTIONS.find(item => item.key === fixture.key)
  assert.equal(option?.title, fixture.title)

  const featureKey = ARTICLE_PROMPT_PRICE_KEYS[fixture.key]
  assert.ok(featureKey)
  assert.equal(getFeaturePrice(featureKey).credits, fixture.credits)
}
assert.equal(activeLongformTemplates.size, fixtures.length)
assert.equal(methodLongformTemplates.size, 1, "the selected method is injected by the compiler exactly once")
if (previousMethodologyVersion === undefined) delete process.env.GEO_METHODOLOGY_VERSION
else process.env.GEO_METHODOLOGY_VERSION = previousMethodologyVersion

const generationPrompts = ARTICLE_PROMPT_OPTIONS.filter(option => option.key !== "rewrite")
assert.equal(generationPrompts.length, 12)
assert.ok(generationPrompts.some(option => option.key === "shortVideoScript"))
assert.equal(
  createHash("sha256").update(getArticlePromptTemplate("shortVideoScript")?.template || "").digest("hex"),
  "4f94970dc9a38db530b20a01f6711e73cbfe1f6bb9b65a9ffa73a81f0873ea04",
  "short-video prompt must remain unchanged",
)

const brandVideoTemplate = getArticlePromptTemplate("brandSingleQuestionVideoScript")
for (const key of ["shortVideoScript", "brandSingleQuestionVideoScript", "rewrite"] as const) {
  assert.deepEqual(getArticlePromptTemplate(key, { methodRouting: true }), getArticlePromptTemplate(key))
}
const brandVideoOption = ARTICLE_PROMPT_OPTIONS.find(
  option => option.key === "brandSingleQuestionVideoScript",
)
assert.equal(brandVideoTemplate?.template, BRAND_SINGLE_QUESTION_VIDEO_SCRIPT_PROMPT)
assert.equal(brandVideoTemplate?.maxTokens, 4096)
assert.equal(brandVideoOption?.contentKind, "video_script")
assert.deepEqual(brandVideoOption?.supportedModes, ["single", "batch", "strategy"])
assert.equal(
  getFeaturePrice(ARTICLE_PROMPT_PRICE_KEYS.brandSingleQuestionVideoScript).credits,
  2,
)
assert.match(BRAND_SINGLE_QUESTION_VIDEO_SCRIPT_PROMPT, /一条视频只解决一个核心疑问/)
assert.match(BRAND_SINGLE_QUESTION_VIDEO_SCRIPT_PROMPT, /【本条采用的专业视角】/)
assert.match(BRAND_SINGLE_QUESTION_VIDEO_SCRIPT_PROMPT, /【标签】/)

console.log("Article prompts passed: method-v1 avoids old full templates; historical, rollback and video prompts remain intact")
