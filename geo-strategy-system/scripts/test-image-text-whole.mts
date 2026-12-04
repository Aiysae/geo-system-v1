import assert from "node:assert/strict"
import { createRequire } from "node:module"
import type * as Generation from "../src/lib/image-text/generate"
import type * as Whole from "../src/lib/image-text/whole-image"
import type * as Document from "../src/lib/image-text/document"
const require = createRequire(import.meta.url)
const { imageTextPageHash } = require("../src/lib/image-text/generate.ts") as typeof Generation
const { imageTextWholeImagePrompt } = require("../src/lib/image-text/whole-image.ts") as typeof Whole
const { normalizeImageTextDocument, imageTextPageTextCount } = require("../src/lib/image-text/document.ts") as typeof Document

const document = normalizeImageTextDocument({ generationMode: "whole-image", methodology: "problemSolution",
  brandName: "清历", topic: "八字排盘工具怎么选", title: "排盘工具怎么选", caption: "发布文案", tags: ["排盘工具"],
  pages: Array.from({ length: 5 }, (_, i) => ({ id: `page-${i+1}`, kind: i ? "capability" : "cover",
    title: `排盘工具选择${i+1}`, summary: "先看时间设置", bullets: ["输入清楚", "结果易读"],
    goal: "介绍时间设置", backgroundBrief: "排盘软件的时间输入与四柱结构示意" })) })
const hashes = document.pages.map(page => imageTextPageHash(document, page.id))
const reordered = structuredClone(document)
reordered.pages.reverse(); reordered.coverPageId = reordered.pages[0].id
reordered.caption = "修改发布文案"; reordered.title = "新发布标题"; reordered.tags.push("工具")
for (const page of reordered.pages) assert.equal(imageTextPageHash(reordered, page.id), hashes[document.pages.findIndex(p => p.id === page.id)])
const edited = structuredClone(document)
edited.pages[1].summary = "核对时区与出生时间"
assert.notEqual(imageTextPageHash(edited, "page-2"), hashes[1])
for (const page of edited.pages.filter(p => p.id !== "page-2")) assert.equal(imageTextPageHash(edited, page.id), hashes[document.pages.findIndex(p => p.id === page.id)])
const prompt = imageTextWholeImagePrompt(document, document.pages[0], document.pages[0].backgroundBrief!)
assert.ok(prompt.includes("排盘软件的时间输入与四柱结构示意"))
assert.ok(prompt.includes("排盘工具选择1\n先看时间设置\n输入清楚\n结果易读"))
assert.ok(!prompt.includes("供后期叠加"))
assert.equal(imageTextPageTextCount({ ...document.pages[0], title: "字".repeat(49), summary: "", bullets: [] }), 49)
assert.throws(() => imageTextWholeImagePrompt(document, { ...document.pages[0], title: "字".repeat(50) }, "场景"), /49/)
console.log("PASS whole-page prompt carries exact copy and relevant scene; caption/order/cover are free; only edited page hash changes")
