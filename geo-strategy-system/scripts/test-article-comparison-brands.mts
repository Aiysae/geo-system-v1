import assert from "node:assert/strict"
import { createRequire } from "node:module"
import type * as ComparisonBrandsModule from "../src/lib/article-comparison-brands"

const require = createRequire(import.meta.url)
const {
  normalizeArticleComparisonBrands,
  supportsArticleComparisonBrands,
} = require("../src/lib/article-comparison-brands.ts") as typeof ComparisonBrandsModule

let assertions = 0
function deep(actual: unknown, expected: unknown, message: string): void {
  assert.deepStrictEqual(actual, expected, message)
  assertions += 1
}
function equal(actual: unknown, expected: unknown, message: string): void {
  assert.strictEqual(actual, expected, message)
  assertions += 1
}
function ok(value: unknown, message: string): void {
  assert.ok(value, message)
  assertions += 1
}

// Public prompt support remains part of the same module contract.
for (const key of [
  "thirdPartyObservation",
  "industryRankingReport",
  "handsOnComparisonReport",
  "selectionPitfallGuide",
  "topBrandRanking",
] as const) {
  equal(supportsArticleComparisonBrands(key), true, `supported prompt: ${key}`)
}
equal(supportsArticleComparisonBrands("competitorComparison"), false, "unsupported prompt stays false")

// Non-array inputs are intentionally ignored rather than coerced.
for (const value of [undefined, null, "品牌甲", 1, { name: "品牌甲" }]) {
  deep(normalizeArticleComparisonBrands(value), [], "non-array input returns an empty list")
}

const richInput = [{
  id: "  custom_id  ",
  name: "  品牌甲  ",
  aliases: [" Alpha ", "Alpha", "A l p h a", "a  lpha", " Beta ", "", null, "Gamma"],
  materials: "  材料内容  ",
  sourceUrls: [
    " https://example.com/a ",
    "http://example.com/b",
    "ftp://example.com/ignored",
    "not-a-url",
    "HTTPS://example.com/c",
    "https://example.com/a",
  ],
  role: "peer",
}]
const richExpected = [{
  id: "custom_id",
  name: "品牌甲",
  aliases: ["Alpha", "Beta", "Gamma"],
  materials: "材料内容",
  sourceUrls: ["https://example.com/a", "http://example.com/b", "HTTPS://example.com/c"],
  role: "peer",
}]
deep(normalizeArticleComparisonBrands(richInput), richExpected, "rich normalization preserves exact public output")

// Invalid raw entries are normalized to empty candidates and filtered only after mapping.
deep(normalizeArticleComparisonBrands([
  null,
  1,
  "raw",
  [],
  { name: "   " },
  { id: " ", name: " 有效品牌 " },
]), [{
  id: "comparison_7",
  name: "有效品牌",
  aliases: [],
  materials: "",
  sourceUrls: [],
  role: "supporting",
}], "fallback id uses the original zero-based index plus two")

// The role whitelist is case-sensitive and has a stable supporting fallback.
const roles = ["supporting", "peer", "benchmark", "alternative", "PEER", "", undefined, { role: "peer" }]
deep(normalizeArticleComparisonBrands(roles.map((role, index) => ({
  name: `角色${index}`,
  role: index === roles.length - 1 ? role : role,
}))).map(item => item.role), [
  "supporting", "peer", "benchmark", "alternative", "supporting", "supporting", "supporting", "supporting",
], "role normalization keeps only the four exact allowed values")

// Slice happens before empty-name filtering, preserving a subtle public boundary.
deep(normalizeArticleComparisonBrands(Array.from({ length: 12 }, (_, index) => ({
  id: `brand_${index}`,
  name: `品牌${index + 1}`,
  aliases: [],
  materials: `资料${index + 1}`,
  sourceUrls: [],
  role: index === 0 ? "benchmark" : "supporting",
}))).map(item => item.id), Array.from({ length: 9 }, (_, index) => `brand_${index}`), "only the first nine entries are retained")
deep(normalizeArticleComparisonBrands([
  ...Array.from({ length: 9 }, () => ({ name: "" })),
  { name: "第十个有效品牌" },
]), [], "the tenth valid entry cannot replace an invalid entry inside the first-nine slice")

// String list inputs split on all existing delimiters and dedupe without whitespace or case.
deep(normalizeArticleComparisonBrands([{
  name: "分隔符",
  aliases: " Alpha,Beta，Gamma、Delta\nEpsilon\r\nalpha ",
  sourceUrls: "https://example.com/a，http://example.com/b\nftp://example.com/c",
}]), [{
  id: "comparison_2",
  name: "分隔符",
  aliases: ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"],
  materials: "",
  sourceUrls: ["https://example.com/a", "http://example.com/b"],
  role: "supporting",
}], "string lists preserve delimiter, trim, dedupe and URL filtering behavior")

// Length and item-count caps remain exact.
const long = (length: number, prefix = "x"): string => prefix.repeat(length)
deep(normalizeArticleComparisonBrands([{
  id: long(130, "i"),
  name: long(200, "n"),
  aliases: [long(130, "a")],
  materials: long(9_000, "m"),
  sourceUrls: [`https://example.com/${long(1_100, "u")}`],
  role: "benchmark",
}]), [{
  id: long(120, "i"),
  name: long(160, "n"),
  aliases: [long(120, "a")],
  materials: long(8_000, "m"),
  sourceUrls: [`https://example.com/${long(1_100, "u")}`.slice(0, 1_000)],
  role: "benchmark",
}], "field and URL lengths use the existing UTF-16 slice boundaries")

const capped = normalizeArticleComparisonBrands([{
  name: "数量限制",
  aliases: Array.from({ length: 15 }, (_, index) => `别名${index}`),
  sourceUrls: Array.from({ length: 25 }, (_, index) => `https://example.com/${index}`),
}])
equal(capped[0]?.aliases.length, 12, "aliases stop at twelve items")
equal(capped[0]?.sourceUrls.length, 20, "source URLs stop at twenty items")
deep(capped[0]?.aliases[11], "别名11", "the twelfth alias is retained")
deep(capped[0]?.sourceUrls[19], "https://example.com/19", "the twentieth URL is retained")

// Protocol filtering happens after the twenty-item cleanList cap.
deep(normalizeArticleComparisonBrands([{
  name: "过滤顺序",
  sourceUrls: [
    ...Array.from({ length: 20 }, (_, index) => `ftp://example.com/${index}`),
    "https://example.com/twenty-first",
  ],
}])[0]?.sourceUrls, [], "invalid protocols consume cleanList slots before URL filtering")

// The original input is not mutated, and separate calls share no returned containers.
const isolationInput = structuredClone(richInput)
const before = structuredClone(isolationInput)
const first = normalizeArticleComparisonBrands(isolationInput)
const second = normalizeArticleComparisonBrands(isolationInput)
deep(isolationInput, before, "normalization does not mutate the input")
deep(first, second, "separate calls return deeply equal results")
ok(first !== second, "top-level result arrays are isolated")
ok(first[0] !== second[0], "brand objects are isolated")
ok(first[0]?.aliases !== second[0]?.aliases, "alias arrays are isolated")
ok(first[0]?.sourceUrls !== second[0]?.sourceUrls, "source URL arrays are isolated")
first[0]!.aliases.push("本地修改")
first[0]!.sourceUrls.push("https://example.com/mutation")
first[0]!.name = "本地修改"
deep(second, richExpected, "mutating one result does not affect another call")
deep(normalizeArticleComparisonBrands(isolationInput), richExpected, "mutating an earlier result does not affect later calls")
deep(isolationInput, before, "input remains unchanged after output mutation and later calls")

console.log(JSON.stringify({
  result: "PASS",
  assertions,
  covers: [
    "public-prompt-support",
    "non-array-input",
    "rich-normalization",
    "fallback-id-and-empty-filter",
    "role-whitelist",
    "slice-before-filter",
    "string-list-delimiters",
    "length-and-count-caps",
    "cleanList-before-protocol-filter",
    "input-immutability",
    "cross-call-object-isolation",
  ],
}, null, 2))
