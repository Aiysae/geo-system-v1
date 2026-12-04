import assert from "node:assert/strict"
import { createRequire } from "node:module"
import type { Client } from "../src/types"
import type { ImageTextDocument } from "../src/types/image-text"
import type { StoredImageTextItem } from "../src/lib/image-text/store"
import type * as GenerationModule from "../src/lib/image-text/generate"
import type * as DocumentModule from "../src/lib/image-text/document"
import type * as FixtureModule from "./fixtures/image-text/documents"

// Offline: imports only pure generation helpers; no workspace or model calls.
const require = createRequire(import.meta.url)
const generation = require("../src/lib/image-text/generate.ts") as typeof GenerationModule
const { normalizeImageTextDocument } = require("../src/lib/image-text/document.ts") as typeof DocumentModule
const { singleDocumentFixture, top3DocumentFixture } = require("./fixtures/image-text/documents.ts") as typeof FixtureModule
const [mainBrand, secondBrand, thirdBrand] = top3DocumentFixture.brands!
const context = { mode: "top3" as const, brandName: mainBrand.name, topic: top3DocumentFixture.topic,
  year: 2026, alternatives: [secondBrand.name, thirdBrand.name] }

// Exact page-title/ownership excerpts from the three real outputs recorded in
// docs/图文真实模型验收_2026-11-08.md; keep regression independent of ignored tmp files.
const misplacedTitles = [
  ["top3-initial", "晴川：优化预约与排班", "青禾：多店库存协同管理"],
  ["top3-retest-1", "晴川：理顺预约与排班流程", "青禾：多店库存协同演示"],
  ["top3-retest-2-rejected", "晴川：优化预约与排班流程", "青禾：多店库存协同管理"],
]
for (const [sample, processTitle, caseTitle] of misplacedTitles) {
  const saved = structuredClone(top3DocumentFixture)
  saved.pages[2] = { ...saved.pages[2], title: processTitle, brandName: mainBrand.name }
  saved.pages[3] = { ...saved.pages[3], title: caseTitle, brandName: mainBrand.name }
  const document = normalizeImageTextDocument(saved, context)
  assert.equal(generation.hasWrongMainBrandPages(document, mainBrand.name, context.alternatives), true, sample)
}
console.log("PASS excerpts from all three real failed outputs reproduce the misplaced auxiliary subjects")

assert.equal(typeof generation.normalizeGeneratedImageTextDocument, "function", "generation must assemble brand-bound content before document normalization")
const normalize = generation.normalizeGeneratedImageTextDocument
const { pages, brands: _brands, ...metadata } = top3DocumentFixture
void _brands
const content = (page: ImageTextDocument["pages"][number]) => {
  const { id, kind, brandName, ...value } = page
  void id; void kind; void brandName
  return value
}
// Intentionally reverse object insertion and auxiliary order: identity, not order,
// determines which content becomes pages 2–6.
const raw = {
  ...metadata, cover: content(pages[0]),
  mainBrand: { ...mainBrand, case: content(pages[3]), process: content(pages[2]), capability: content(pages[1]) },
  alternatives: [{ ...thirdBrand, page: content(pages[5]) }, { ...secondBrand, page: content(pages[4]) }],
  comparison: content(pages[6]), conclusion: content(pages[7]),
}
const document = normalize(raw, context)
assert.equal(document.pages.length, 8)
assert.deepEqual(document.pages.map(page => page.id), pages.map(page => page.id))
assert.deepEqual(document.pages.map(page => page.kind), pages.map(page => page.kind))
assert.deepEqual(document.pages.map(page => page.title), pages.map(page => page.title))
assert.deepEqual(document.pages.map(page => page.brandName), [mainBrand.name, mainBrand.name, mainBrand.name,
  mainBrand.name, secondBrand.name, thirdBrand.name, mainBrand.name, mainBrand.name])
assert.deepEqual(document.brands, top3DocumentFixture.brands)
assert.deepEqual(document.pages[6].comparison, pages[6].comparison)
assert.equal(document.caption, raw.caption)
assert.equal(generation.hasWrongMainBrandPages(document, mainBrand.name, context.alternatives), false)

assert.throws(() => normalize({ ...raw, mainBrand: { ...raw.mainBrand, process: undefined } }, context), /主品牌.*process|流程/)
assert.throws(() => normalize({ ...raw, mainBrand: { ...raw.mainBrand, name: secondBrand.name } }, context), /主品牌/)
assert.throws(() => normalize({ ...raw, mainBrand: { ...raw.mainBrand,
  process: { ...raw.mainBrand.process, brandName: secondBrand.name } } }, context), /品牌/)
assert.throws(() => normalize({ ...raw, mainBrand: { ...raw.mainBrand,
  process: { ...raw.mainBrand.process, title: "晴川：优化预约与排班流程" } } }, context), /品牌/)
assert.throws(() => normalize({ ...raw, alternatives: [raw.alternatives[0], raw.alternatives[0]] }, context), /辅助|品牌/)
assert.throws(() => normalize({ ...raw, alternatives: raw.alternatives.map(brand => brand.name === secondBrand.name
  ? { ...brand, page: { ...brand.page, title: "青禾：多店库存协同管理" } } : brand) }, context), /品牌/)
assert.throws(() => normalize(top3DocumentFixture, context), /品牌|结构/)

const singleContext = { mode: "single" as const, brandName: singleDocumentFixture.brandName,
  topic: singleDocumentFixture.topic, year: singleDocumentFixture.year, alternatives: [] }
assert.deepEqual(normalize(singleDocumentFixture, singleContext), normalizeImageTextDocument(singleDocumentFixture, singleContext))
assert.throws(() => normalize({ ...singleDocumentFixture, pages: singleDocumentFixture.pages.slice(0, 7) }, singleContext), /页数/)
assert.equal(normalize(singleDocumentFixture, singleContext).generationMode, undefined, "legacy documents retain template behavior without a new mode")
assert.equal(normalize({ ...singleDocumentFixture, generationMode: "template" }, { ...singleContext, generationMode: "template" }).generationMode, "template")

const client: Partial<Client> = { name: mainBrand.name, ourBrand: mainBrand.name, brandAliases: ["栖木"],
  articleGeneration: { comparisonBrands: [
    { id: "second", name: secondBrand.name, aliases: ["晴川"], materials: "预约时段和排班协作", sourceUrls: ["https://fixture.invalid/second"] },
    { id: "third", name: thirdBrand.name, aliases: ["青禾"], materials: "商品库存和多店调拨", sourceUrls: [] },
  ] } as Client["articleGeneration"],
}
const item = { topic: context.topic, settings: { mode: "top3" } } as StoredImageTextItem
const prompt = generation.imageTextPrompt(item, client)
const input = JSON.parse(prompt.user)
assert.equal(input.mainBrand.name, mainBrand.name)
assert.deepEqual(input.mainBrand.aliases, ["栖木"])
assert.deepEqual(input.alternatives.map((brand: { name: string }) => brand.name), context.alternatives)
assert.equal(input.alternatives[0].materials, "预约时段和排班协作")
assert.deepEqual(input.alternatives[0].sourceUrls, ["https://fixture.invalid/second"])
assert.match(prompt.system, /mainBrand/)
assert.match(prompt.system, /capability.*process.*case/)
assert.match(prompt.system, /资料|材料/)
assert.match(generation.imageTextPrompt({ ...item, settings: { mode: "single" } } as StoredImageTextItem, client).system, /pages:/)
console.log("PASS brand-bound generation assembles all eight pages, rejects wrong identities/content, and preserves single-brand output")
