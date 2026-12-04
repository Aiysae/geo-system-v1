import assert from "node:assert/strict"
import { createRequire } from "node:module"
import type { ArticleGenerationState, ArticleQuestionMaterial, Client } from "../src/types"
import type { GeoWorkflowInput } from "../src/lib/geo-workflow/types"
import type { GeoStrategyPlan } from "../src/types/geo-strategy"
const require = createRequire(import.meta.url)
const { resolveQuestionAdvantage } = require("../src/lib/geo-strategy/question-advantages.ts") as typeof import("../src/lib/geo-strategy/question-advantages")
const { activeArticleQuestionTask, articleQuestionFields, changeArticleQuestion, resolveArticleBatchQuestionTasks } = require("../src/lib/article-batch-question-tasks.ts") as typeof import("../src/lib/article-batch-question-tasks")
const { workflowWritingTasks } = require("../src/lib/geo-workflow/writing.ts") as typeof import("../src/lib/geo-workflow/writing")
const { parseArticleQuestionMatrix } = require("../src/lib/article-question-import.ts") as typeof import("../src/lib/article-question-import")

assert.equal(
  resolveQuestionAdvantage({ question: "如何核验项目交付？", matched_advantage: "每个项目提供分阶段验收记录" }, ["工厂直销"]),
  "每个项目提供分阶段验收记录",
  "An explicitly paired advantage must survive even when it is absent from the profile advantage pool",
)
assert.equal(resolveQuestionAdvantage({ question: "温度传感器怎么校准？" }, ["家具免费安装"]), "",
  "Unrelated advantages must not be selected by a hash fallback")
assert.deepEqual(resolveArticleBatchQuestionTasks({
  topicText: "如何核验项目交付？", count: 1,
  availableTasks: [
    { questionId: "old", question: "如何核验项目交付？", matchedAdvantage: "旧策略优势" },
    { materialId: "imported", question: "如何核验项目交付？", matchedAdvantage: "导入优势" },
  ],
}), [{ question: "如何核验项目交付？" }], "A text match must not choose between different advantage pairings")

const oldTask = { questionId: "old", question: "如何核验项目交付？", matchedAdvantage: "旧策略优势", keyword: "旧关键词", intent: "旧意图" }
const rows = parseArticleQuestionMatrix([
  ["疑问句", "优势"], [oldTask.question, "分阶段提供验收记录"], [oldTask.question, "可按批次查询交付记录"],
]).rows
const materials = rows.map((row, index) => ({ ...row, id: "aqm_" + index, clientId: "client-current" })) as ArticleQuestionMaterial[]
const client = {
  id: "client-current", name: "本轮客户", industry: "仪器", questions: ["检测范围里的另一个问题？"],
  keywordStrategy: { questions: [{ id: oldTask.questionId, question: oldTask.question, keyword: oldTask.keyword,
    matched_advantage: oldTask.matchedAdvantage, intent: oldTask.intent }], strategyPlan: null },
  articleGeneration: { coreQuestion: "上篇旧问题", keywords: "上篇旧关键词", advantages: "上篇旧优势" },
} as Client
const input: GeoWorkflowInput = { clientId: client.id, maxCredits: 100, questions: client.questions,
  writing: { source: "materials", materialIds: [materials[1].id, materials[0].id] } }
const tasks = workflowWritingTasks(client, input, materials)
assert.deepEqual(tasks.map(task => [task.materialId, task.question, task.matchedAdvantage]), [
  ["aqm_1", oldTask.question, "可按批次查询交付记录"], ["aqm_0", oldTask.question, "分阶段提供验收记录"],
])
assert.ok(tasks.every(task => !task.keyword && !task.intent), "Two-column imports never borrow same-question strategy metadata")
assert.throws(() => workflowWritingTasks(client, { ...input, writing: { source: "materials", materialIds: ["foreign"] } }, materials), /不属于当前客户/)
assert.deepEqual(workflowWritingTasks(client, { ...input, writing: { source: "custom", topics: ["本轮指定关键词"] } }, materials)
  .map(task => task.question), ["本轮指定关键词"], "Writing scope stays independent of the detection scope")
const ambiguous = workflowWritingTasks(client, { ...input, writing: { source: "custom", topics: [oldTask.question] } }, materials)[0]
assert.equal(ambiguous.matchedAdvantage, "", "Ambiguous text cannot pick another record's advantage")
const auto = workflowWritingTasks(client, { ...input, writing: { source: "auto" } }, materials)
assert.equal(auto[0].questionId, "old", "Existing strategy questions remain available")
const noStrategy = { ...client, keywordStrategy: undefined }
assert.equal(workflowWritingTasks(noStrategy, { ...input, writing: { source: "auto" } }, materials).length, 2,
  "Minimal imported pairs are sufficient without a full strategy")
assert.deepEqual(workflowWritingTasks(noStrategy, { ...input, writing: { source: "auto" } }, []), [],
  "Without writing materials auto mode must generate strategy instead of reusing detection questions")
const keywordOnly = { ...noStrategy, keywordStrategy: { strategyPlan: {
  profile: { advantages: ["校准记录逐台可查"] },
  keyword_strategy: { core_keywords: [{ keyword: "校准记录" }], secondary_keywords: [{ keyword: "未选中的扩展词" }] },
} as unknown as GeoStrategyPlan } } as Client
assert.deepEqual(workflowWritingTasks(keywordOnly, { ...input, writing: { source: "auto" } }, []), [
  { question: "校准记录", keyword: "校准记录", matchedAdvantage: "校准记录逐台可查" },
], "Core-keyword fallback creates individual tasks without importing the rest of a strategy")
assert.equal(workflowWritingTasks(noStrategy, { ...input, writing: undefined }, [])[0].question, client.questions[0],
  "Legacy API input keeps its old dual-purpose questions behavior")

const selected = { ...client.articleGeneration, ...articleQuestionFields(tasks[0]) } as ArticleGenerationState
assert.equal(selected.keywords, "")
assert.equal(activeArticleQuestionTask(selected, [oldTask])?.materialId, "aqm_1")
assert.equal(activeArticleQuestionTask({ ...selected, coreQuestion: "不同的新问题？" }, [oldTask]), undefined)
const changed = changeArticleQuestion(selected, "不同的新问题？")
assert.equal(changed.advantages, "")
assert.equal(changed.keywords, "")
assert.equal(changed.selectedQuestionTask, undefined)
assert.equal(changeArticleQuestion(selected, " 如何核验项目交付？ ").selectedQuestionTask?.materialId, "aqm_1")
assert.equal(materials[1].matchedAdvantage, "可按批次查询交付记录", "Resolving tasks must not mutate imported materials")

console.log("article input lock regression tests passed")
