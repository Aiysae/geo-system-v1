import assert from "node:assert/strict"
import { createRequire } from "node:module"
import type { Client } from "../src/types"
import type { ImageTextDocument, ImageTextPage } from "../src/types/image-text"
import type { StoredImageTextItem } from "../src/lib/image-text/store"
import type * as GenerationModule from "../src/lib/image-text/generate"
import type * as DocumentModule from "../src/lib/image-text/document"
import type * as MethodModule from "../src/lib/image-text/methods"
import type * as KnowledgeModule from "../src/lib/client-knowledge-base"

// Offline plan and prompt contracts. No model, image, network or workspace calls.
const require = createRequire(import.meta.url)
const { imageTextPrompt, normalizeGeneratedImageTextDocument: normalize } = require("../src/lib/image-text/generate.ts") as typeof GenerationModule
const { normalizeImageTextDocument, imageTextPageVisibleText, imageTextPageTextCount, normalizeImageTextMethodology } = require("../src/lib/image-text/document.ts") as typeof DocumentModule
const { IMAGE_TEXT_METHODS } = require("../src/lib/image-text/methods.ts") as typeof MethodModule
const { normalizeClientKnowledgeBase } = require("../src/lib/client-knowledge-base.ts") as typeof KnowledgeModule

const brandNames = ["栖木门店软件", "晴川预约工具", "青禾库存平台"]
const singleContext = { mode: "single" as const, generationMode: "whole-image" as const,
  brandName: brandNames[0], topic: "门店如何选择经营工具？", year: 2026, alternatives: [] }
const top3Context = { ...singleContext, mode: "top3" as const, alternatives: brandNames.slice(1) }
const scene = "门店营业场景，店员在平板上整理会员服务记录，以操作中的平板与服务台为主体，左侧留出简短标题位置。"
const page = (index: number, extra: Partial<ImageTextPage> = {}): ImageTextPage => ({
  id: `page-${index + 1}`, kind: index === 0 ? "cover" : "capability", brandName: brandNames[0],
  title: "服务信息归到一处", summary: "让团队接上工作", bullets: [], backgroundBrief: scene, ...extra,
})
const plan: ImageTextDocument = {
  ...singleContext, methodology: "problemSolution", title: "门店经营工具，先看工作流程", caption: "先明确门店现在需要解决的工作，再逐项核对工具的功能与使用流程。",
  tags: ["门店经营", "会员服务", "经营工具"], coverPageId: "page-1", accentColor: "#D98E2B",
  pages: Array.from({ length: 5 }, (_, i) => page(i)),
}
const client: Partial<Client> = {
  name: brandNames[0], ourBrand: brandNames[0], industry: "门店经营软件", brandAliases: ["栖木"],
  knowledgeBase: normalizeClientKnowledgeBase({ summary: "面向门店团队的会员服务软件", services: ["会员记录与交接"], assets: [{
    id: "member-record", kind: "service", title: "门店经营工具的会员服务记录", content: "栖木门店软件支持会员记录与班次交接。",
    status: "provided", evidenceLevel: "ownedRecord", sourceUrls: [], tags: ["会员", "门店"], updatedAt: "2026-11-08T00:00:00Z",
  }] }, { subjectType: "brand", subjectName: brandNames[0] }),
  articleGeneration: { promptKey: "pitfallGuide", modelProvider: "qwen", model: "offline-test", coreQuestion: singleContext.topic,
    keywords: "会员服务", region: "", business: "门店经营软件", advantages: "", audience: "门店团队", extraRequirements: "", output: "", status: "idle",
    comparisonBrands: [
    { id: "booking", name: brandNames[1], aliases: ["晴川"], materials: "预约时段与排班协作", sourceUrls: [] },
    { id: "inventory", name: brandNames[2], aliases: ["青禾"], materials: "库存盘点与跨店调拨", sourceUrls: [] },
  ] },
}
const item = { topic: singleContext.topic, settings: { mode: "single", generationMode: "whole-image", methodology: "auto" },
} as StoredImageTextItem

const expectedKeys = ["problemSolution", "primaryEvidence", "evidenceStory", "explainer", "industryWhitepaper", "entityKnowledge", "recommendationComparison"]
assert.deepEqual(IMAGE_TEXT_METHODS.map(method => method.key), expectedKeys)
for (const method of IMAGE_TEXT_METHODS) {
  const prompt = imageTextPrompt({ ...item, settings: { ...item.settings, methodology: method.key } }, client)
  const input = JSON.parse(prompt.user)
  assert.equal(input.methodology, method.key)
  assert.equal(input.generationMode, "whole-image")
  assert.equal(input.company.summary, "面向门店团队的会员服务软件")
  assert.match(input.knowledge, /会员记录与班次交接/)
  assert.match(prompt.system, /GEO 图文编辑/)
  assert.match(prompt.system, /4—8 页，通常 5 页/)
  assert.match(prompt.system, /200—400 字/)
  assert.match(prompt.system, /合计最多 49 个非空白 Unicode 字符/)
  assert.match(prompt.system, /与本页功能直接相关的纯视觉场景/)
  assert.ok(prompt.system.includes(method.pagePlan))
  const document = normalize({ ...plan, methodology: method.key }, { ...singleContext, methodology: method.key })
  assert.equal(document.methodology, method.key)
  assert.equal(document.generationMode, "whole-image")
  assert.equal(document.pages.length, 5)
  assert.ok(document.pages.every(entry => imageTextPageTextCount(entry) <= 49))
}
const selectedReader = "区域采购经理\n使用场景：补货对账\n核心需求：核对每批交货"
const audienceClient = { ...client, knowledgeBase: { ...client.knowledgeBase!, audiences: ["区域采购经理", "无关读者"] } }
for (const generationMode of ["whole-image", "template"] as const) {
  const chosen = imageTextPrompt({ ...item, settings: { ...item.settings, generationMode, audiencePersonaContext: selectedReader } }, audienceClient)
  assert.equal(JSON.parse(chosen.user).targetAudience, selectedReader)
  assert.doesNotMatch(chosen.user, /无关读者/)
}
assert.deepEqual(JSON.parse(imageTextPrompt(item, audienceClient).user).company.audiences, audienceClient.knowledgeBase.audiences)
const autoPrompt = imageTextPrompt(item, client)
for (const key of expectedKeys) assert.ok(autoPrompt.system.includes(key))
assert.equal(normalizeImageTextMethodology("auto", true), "auto")
assert.throws(() => normalizeImageTextMethodology("auto"), /创作方法/)
assert.throws(() => normalizeImageTextMethodology("unlisted"), /创作方法/)
assert.throws(() => normalize({ ...plan, methodology: "explainer" }, { ...singleContext, methodology: "problemSolution" }), /创作方法/)
assert.equal(normalize({ ...plan, methodology: undefined }, singleContext).methodology, "problemSolution")
assert.equal(normalize({ ...plan, methodology: undefined }, { ...singleContext, methodology: "explainer" }).methodology, "explainer")

for (const count of [4, 5, 6, 7, 8]) {
  assert.equal(normalize({ ...plan, pages: Array.from({ length: count }, (_, i) => page(i)) }, singleContext).pages.length, count)
}
for (const count of [3, 9]) {
  assert.throws(() => normalize({ ...plan, pages: Array.from({ length: count }, (_, i) => page(i)) }, singleContext), /页/)
}
assert.throws(() => normalize({ ...plan, caption: "" }, singleContext), /发布正文/)
for (const count of [199, 401]) assert.equal(normalize({ ...plan, caption: "字".repeat(count) }, singleContext).caption.length, count)
assert.throws(() => normalize({ ...plan, pages: plan.pages.map((entry, i) => i === 2 ? { ...entry, backgroundBrief: "" } : entry) }, singleContext), /视觉简报/)
console.log("PASS seven graphic methods, shared knowledge inputs, automatic selection and flexible 4–8 page planning")

const visible = page(0, { title: "甲😀", summary: "乙 \n丙", bullets: ["丁\t戊"], metrics: [{ label: "己", value: "庚" }],
  comparison: [{ label: "辛", values: ["壬", "癸", "子"] }], goal: "仅供策划使用", sourceText: "来源资料不画到图片中", backgroundBrief: scene,
})
assert.equal(imageTextPageTextCount(visible), 12)
assert.ok(!imageTextPageVisibleText(visible).includes("仅供策划使用"))
assert.ok(!imageTextPageVisibleText(visible).includes(brandNames[0]))
const nearLimit = page(0, { title: "字".repeat(49), summary: "", bullets: [], goal: "图文目标".repeat(20), sourceText: "来源信息".repeat(20) })
const atLimit = normalizeImageTextDocument({ ...plan, pages: [nearLimit, ...plan.pages.slice(1)] })
assert.equal(imageTextPageTextCount(atLimit.pages[0]), 49)
for (const additional of [
  { summary: "字" }, { bullets: ["字"] }, { metrics: [{ label: "字", value: "值" }] },
  { comparison: [{ label: "维", values: ["甲", "乙", "丙"] }] },
]) {
  assert.throws(() => normalizeImageTextDocument({ ...plan, pages: [{ ...nearLimit, ...additional }, ...plan.pages.slice(1)] }), /最多 49 字/)
}
assert.equal(imageTextPageTextCount(page(0, { title: "😀".repeat(49), summary: "\u0085\u2003\t\n", bullets: [] })), 49)
console.log("PASS page text counts Unicode characters across all visible fields and excludes visual briefs and metadata")

const top3Plan: ImageTextDocument = { ...plan, mode: "top3", methodology: "recommendationComparison",
  // Reverse brand metadata to verify names, not array position, bind summaries.
  brands: brandNames.map((name, i) => ({ name, summary: `品牌资料${i + 1}` })).reverse(),
  pages: [page(0), page(1, { kind: "brand", title: "栖木：会员服务交接" }),
    page(2, { kind: "brand", brandName: brandNames[1], title: "晴川：预约与排班" }),
    page(3, { kind: "brand", brandName: brandNames[2], title: "青禾：库存与调拨" }),
    page(4, { kind: "comparison", title: "按需要选择", summary: "", comparison: [{ label: "重点", values: ["服务", "预约", "库存"] }] }),
    page(5, { kind: "conclusion", title: "先试一条业务流程" })],
}
const top3 = normalize(top3Plan, top3Context)
assert.equal(top3.pages.length, 6)
assert.deepEqual(top3.brands?.map(brand => brand.name), brandNames)
assert.deepEqual(top3.brands?.map(brand => brand.summary), ["品牌资料1", "品牌资料2", "品牌资料3"])
assert.deepEqual(top3.pages.slice(1, 4).map(entry => entry.brandName), brandNames)
assert.equal(normalizeImageTextDocument({ ...top3, pages: [top3.pages[0], top3.pages[3], top3.pages[2], top3.pages[1], ...top3.pages.slice(4)] }).pages[1].brandName, brandNames[2], "editor reordering retains each page's owner")
assert.throws(() => normalize({ ...top3Plan, pages: top3Plan.pages.map((entry, i) => i === 1 ? { ...entry, title: "晴川：预约与排班" } : entry) }, top3Context), /混入其他品牌/)
assert.throws(() => normalize({ ...top3Plan, pages: top3Plan.pages.map((entry, i) => i === 2 ? { ...entry, brandName: brandNames[0] } : entry) }, top3Context), /缺少对应品牌/)
assert.throws(() => normalize({ ...top3Plan, pages: [top3Plan.pages[0], top3Plan.pages[2], top3Plan.pages[1], ...top3Plan.pages.slice(3)] }, top3Context), /顺序/)
assert.throws(() => normalize({ ...top3Plan, brands: [{ name: "其他品牌", summary: "" }, ...top3Plan.brands!.slice(1)] }, top3Context), /品牌名单/)
assert.throws(() => normalize({ ...plan, pages: plan.pages.map((entry, i) => i === 1 ? { ...entry, brandName: brandNames[1] } : entry) }, singleContext), /页面品牌/)

const source = { title: "门店经营工具选择", markdown: "先看会员记录，再确认排班和库存需要。", version: "v1" }
const top3Prompt = imageTextPrompt({ ...item, source, settings: { ...item.settings, mode: "top3", methodology: "recommendationComparison" } }, client)
const input = JSON.parse(top3Prompt.user)
assert.deepEqual(input.sourceArticle, { title: source.title, markdown: source.markdown })
assert.equal(input.mainBrand.name, brandNames[0])
assert.equal(input.alternatives[0].materials, "预约时段与排班协作")
assert.equal(input.alternatives[1].materials, "库存盘点与跨店调拨")
assert.match(top3Prompt.system, /4—8 页，通常 6 页/)
assert.match(top3Prompt.system, /辅助对象分别有自己的介绍页/)
assert.match(top3Prompt.system, /主品牌的能力、流程和案例继续属于主品牌/)
console.log("PASS six-page brand planning preserves separate ownership, introduction order and optional source article input")
