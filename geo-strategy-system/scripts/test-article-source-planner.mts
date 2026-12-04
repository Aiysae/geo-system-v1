import assert from "node:assert/strict"
import { createRequire } from "node:module"
import type * as PlannerModule from "../src/lib/article-source-planner"

const require = createRequire(import.meta.url)
const {
  parseArticleSourcePlan,
  articleSourcePlanQueries,
  buildArticleSourcePlanningPrompt,
} = require("../src/lib/article-source-planner.ts") as typeof PlannerModule

let assertions = 0
function deep(actual: unknown, expected: unknown, message: string): void {
  assert.deepStrictEqual(actual, expected, message)
  assertions += 1
}
function ok(value: unknown, message: string): void {
  assert.ok(value, message)
  assertions += 1
}
function planJson(laws: unknown, standards: unknown): string {
  return JSON.stringify({ laws, standards })
}

// The public parser ignores prose outside the first opening and last closing brace.
deep(parseArticleSourcePlan('说明文字 {"laws":["《中华人民共和国民法典》"],"standards":["GB/T 35273 信息安全技术 个人信息安全规范"]} 尾随说明'), {
  laws: ["中华人民共和国民法典"],
  standards: ["GB/T 35273 信息安全技术 个人信息安全规范"],
}, "surrounding prose is ignored")
deep(parseArticleSourcePlan('```json\n{"laws":["中华人民共和国政府采购法"],"standards":[]}\n```'), {
  laws: ["中华人民共和国政府采购法"], standards: [],
}, " fenced JSON remains supported")

// Location and JSON failures all use the same empty fallback.
for (const content of [
  "",
  "not json",
  "{",
  "}",
  "}{",
  '{"laws":[]',
  '{"laws":[]} trailing {"standards":[]}',
  '{"laws":[invalid]}',
]) {
  deep(parseArticleSourcePlan(content), { laws: [], standards: [] }, `invalid JSON fallback: ${content}`)
}

// Valid JSON primitives still produce empty plans rather than throwing.
for (const content of ["null", "1", '"text"', "[]", "true"]) {
  deep(parseArticleSourcePlan(content), { laws: [], standards: [] }, `primitive JSON fallback: ${content}`)
}

// Non-array fields are ignored without coercion.
deep(parseArticleSourcePlan(planJson("中华人民共和国民法典", { name: "标准" })), {
  laws: [], standards: [],
}, "non-array laws and standards are ignored")

// Cleaning removes the exact quote set, collapses whitespace, filters lengths,
// dedupes after cleaning and caps each category at three.
deep(parseArticleSourcePlan(planJson([
  " 《中华人民共和国   民法典》 ",
  "中华人民共和国 民法典",
  "“政府采购需求管理办法”",
  '"中华人民共和国政府采购法"',
  "政府采购法实施条例",
  "短",
  "甲乙丙",
], [
  "GB/T 35273   信息安全技术 个人信息安全规范",
  "GB 12345 测试标准",
  "GB 23456 第二标准",
  "GB 34567 第四标准",
])), {
  laws: ["中华人民共和国 民法典", "政府采购需求管理办法", "中华人民共和国政府采购法"],
  standards: ["GB/T 35273 信息安全技术 个人信息安全规范", "GB 12345 测试标准", "GB 23456 第二标准"],
}, "name cleaning, dedupe and three-item caps stay exact")

// Boundary lengths and primitive array values preserve String-based behavior.
deep(parseArticleSourcePlan(planJson(["甲乙丙", "甲乙丙丁", "法".repeat(60), "法".repeat(61)], [1234, true, null, { name: "object" }])), {
  laws: ["甲乙丙丁", "法".repeat(60)],
  standards: ["1234", "true", "[object Object]"],
}, "length boundaries and String conversion stay unchanged")

// Query generation is an ordered pure mapping over the parsed plan.
const parsed = parseArticleSourcePlan(planJson(["中华人民共和国民法典", "中华人民共和国政府采购法"], ["GB 12345 测试标准"]))
deep(articleSourcePlanQueries(parsed), [
  "中华人民共和国民法典 site:gov.cn",
  "中华人民共和国政府采购法 site:gov.cn",
  "GB 12345 测试标准 site:samr.gov.cn",
], "law queries precede standard queries and use exact official domains")
deep(articleSourcePlanQueries({ laws: [], standards: [] }), [], "empty plans produce no queries")

// Prompt construction is not part of the refactor but protects the module boundary.
const prompt = buildArticleSourcePlanningPrompt({ coreQuestion: "怎样签订服务合同？" })
ok(prompt.includes("怎样签订服务合同？"), "prompt includes the core question")
ok(prompt.includes("行业：未填写"), "prompt keeps the industry fallback")
ok(prompt.includes("地域：未填写"), "prompt keeps the region fallback")
ok(prompt.includes("各最多 3 个"), "prompt keeps the name cap")
const detailedPrompt = buildArticleSourcePlanningPrompt({ coreQuestion: "验收标准", industry: "企业内容服务", region: "北京" })
ok(detailedPrompt.includes("行业：企业内容服务"), "prompt includes a supplied industry")
ok(detailedPrompt.includes("地域：北京"), "prompt includes a supplied region")

// Separate calls return independent objects and arrays; input plans are not mutated.
const before = structuredClone(parsed)
const first = parseArticleSourcePlan(planJson(["中华人民共和国民法典"], ["GB 12345 测试标准"]))
const second = parseArticleSourcePlan(planJson(["中华人民共和国民法典"], ["GB 12345 测试标准"]))
deep(first, second, "separate parser calls return equal plans")
ok(first !== second, "plan objects are isolated")
ok(first.laws !== second.laws && first.standards !== second.standards, "plan arrays are isolated")
first.laws.push("本地修改")
deep(second, { laws: ["中华人民共和国民法典"], standards: ["GB 12345 测试标准"] }, "mutating one plan does not affect another call")
deep(articleSourcePlanQueries(parsed), articleSourcePlanQueries(parsed), "query calls are deterministic")
deep(parsed, before, "query generation does not mutate the input plan")

console.log(JSON.stringify({
  result: "PASS",
  assertions,
  covers: [
    "brace-location",
    "invalid-json-fallback",
    "primitive-json",
    "non-array-fields",
    "name-cleaning-dedupe-caps",
    "length-and-string-conversion",
    "official-query-mapping",
    "prompt-boundary",
    "result-and-input-isolation",
  ],
}, null, 2))
