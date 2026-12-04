import assert from "node:assert/strict"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { PenetrationItem } from "../src/types"
const { RecommendationLeaderboard } = await import("../src/components/penetration/recommendation-details")
const { aggregatePenetration } = await import("../src/lib/score-utils")
const { buildPenetrationBatchResult, replacePenetrationModelAnswers } = await import("../src/lib/penetration/result-merge")
const { buildPenetrationModelStats } = await import("../src/lib/penetration/model-diagnostics")
const { penetrationOverviewResult, rankRecommendedBrands, summarizeRecommendations } = await import("../src/lib/penetration/recommendation-summary")

const brand = "青峦工程咨询有限公司"
const peers = ["星桥工程咨询有限公司", "白鹭监理有限公司", "东港项目管理有限公司"]
const config = { ourBrand: brand, competitors: peers, brandAliases: [] }
const question = "本地有哪些工程监理公司？"
function reply(text: string, names: string[], id: string): PenetrationItem {
  return {
    sampleId: id, question, answer: text, mentionedBrands: names,
    topRecommended: null, hitOur: names.includes(brand),
    extraction: { version: 2, attempts: 1, status: "succeeded" },
  }
}
const ordered = [...peers, brand]
const fourth = reply(ordered.join("、"), ordered.toReversed(), "fourth")
const first = reply([brand, ...peers].join("、"), ordered, "first")
const empty = { ...reply("", [], "error"), question: "另一个问题？" }
const noBrands = reply("建议先核验企业资质。", [], "empty-list")
const base = buildPenetrationBatchResult({
  ...config, operation: "replace", incomingByModel: { qwen: [empty, fourth, first], deepseek: [noBrands] },
  generatedAt: "2026-11-23T06:00:00Z",
})
const result = base.aggregated.recommendation!
assert.deepEqual(summarizeRecommendations(result.samples), { total: 3, hits: 1, pending: 0, rate: 1 / 3 })
assert.deepEqual(result.samples.map(s => [s.itemIndex, s.targetRank]), [[1, 4], [2, 1], [0, null]])
assert.equal(base.aggregated.penetrationRate, 2 / 3)
assert.equal(base.aggregated.questionStats![0].recommendation!.hits, 1)
assert.equal(buildPenetrationModelStats(base).find(m => m.model === "qwen")!.recommendation!.rate, 0.5)
assert.equal(rankRecommendedBrands(result.samples).filter(row => row.rank === 1).length, 2)
assert.equal(rankRecommendedBrands(result.samples).find(row => row.isTarget)!.rank, 3)
const cutoffSamples = Array.from({ length: 12 }, (_, i) => {
  const name = `测试品牌[${i + 1}]`
  const count = i < 9 ? 3 : i < 11 ? 2 : 1
  return Array.from({ length: count }, () => ({
    ...result.samples[0], targetRank: null,
    top3: [{ brand: name, key: name, isTarget: false, evidence: name }],
  }))
}).flat()
const leaderboard = renderToStaticMarkup(createElement(RecommendationLeaderboard, { samples: cutoffSamples }))
assert.ok(leaderboard.includes("品牌推荐率前十"))
assert.equal((leaderboard.match(/scope="row"/g) || []).length, 11)
assert.ok(leaderboard.includes("测试品牌[10]") && leaderboard.includes("测试品牌[11]"))
assert.ok(!leaderboard.includes("测试品牌[12]"))
assert.deepEqual(penetrationOverviewResult(base, false).byModel, {})
assert.ok(penetrationOverviewResult(base, false).aggregated.recommendation!.samples.every(s => s.top3.every(x => x.evidence === "")))
assert.ok(base.aggregated.recommendation!.samples[0].top3[0].evidence)
const replacement = replacePenetrationModelAnswers({
  ...config, base, model: "qwen", incoming: [first, { ...first, sampleId: "new" }],
  generatedAt: "2026-11-23T07:00:00Z", rerun: { model: "qwen", question, jobId: "replace", rerunAt: "2026-11-23T07:00:00Z", questionCount: 1, samplesPerQuestion: 2 },
})
assert.equal(replacement.aggregated.recommendation!.hits, 2)
assert.equal(replacement.aggregated.recommendation!.total, 3)
assert.equal(base.aggregated.recommendation!.hits, 1)
const failedJudge = { ...first, extraction: { ...first.extraction!, status: "failed" as const } }
const incomplete = aggregatePenetration({ qwen: [first, failedJudge] }, brand).recommendation!
assert.equal(incomplete.pending, 1)
assert.equal(incomplete.rate, null)
assert.equal(incomplete.total, 2)
const conflicting = aggregatePenetration({ kimi: [reply(brand, [], "inconsistent")] }, brand)
assert.equal(conflicting.ourMentions, 0)
assert.equal(conflicting.recommendation!.pending, 1)
assert.equal(conflicting.recommendation!.rate, null)
assert.equal(aggregatePenetration({ qwen: [empty] }, brand).recommendation!.rate, null)
assert.equal(aggregatePenetration({ qwen: [noBrands] }, brand).recommendation!.rate, 0)
assert.equal(aggregatePenetration({ qwen: [first] }, "黄老师", [], [], "person").recommendation, undefined)
console.log("Recommendation totals, primary metric, sample links, ties, reruns and overview visibility passed.")
