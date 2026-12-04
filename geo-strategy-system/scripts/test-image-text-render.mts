import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { mkdir, writeFile } from "node:fs/promises"
import { mock } from "node:test"
import path from "node:path"
import { chromium } from "playwright"
import sharp from "sharp"
import type { ImageTextDocument } from "../src/types/image-text"
import type * as DocumentModule from "../src/lib/image-text/document"
import type * as TemplateModule from "../src/lib/image-text/template"
import type * as RenderModule from "../src/lib/image-text/render"
import type * as FixtureModule from "./fixtures/image-text/documents"

const require = createRequire(import.meta.url)
const { normalizeImageTextDocument, ImageTextValidationError } = require("../src/lib/image-text/document.ts") as typeof DocumentModule
const { buildImageTextHtml } = require("../src/lib/image-text/template.ts") as typeof TemplateModule
const { renderImageTextPages } = require("../src/lib/image-text/render.ts") as typeof RenderModule
const { singleDocumentFixture, top3DocumentFixture } = require("./fixtures/image-text/documents.ts") as typeof FixtureModule

const outputDir = path.resolve(process.env.IMAGE_TEXT_TEST_OUTPUT_DIR || "tmp/image-text-render-acceptance")
await mkdir(outputDir, { recursive: true })
const background = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1440"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#173c58"/><stop offset="1" stop-color="#d5bd8e"/></linearGradient></defs><rect width="1080" height="1440" fill="url(#g)"/><path d="M0 940 330 370 500 1440M530 1440 810 240 1080 870" fill="none" stroke="#ffffff" stroke-opacity=".25" stroke-width="44"/></svg>')).png().toBuffer()
const backgrounds: Record<string, string> = { "fixture-photo": `data:image/png;base64,${background.toString("base64")}` }
for (let index = 0; index < 8; index++) {
  const buffer = await sharp(background).modulate({ hue: index * 35 }).png().toBuffer()
  backgrounds[`fixture-photo-${index + 1}`] = `data:image/png;base64,${buffer.toString("base64")}`
}

const browserLaunches: Array<Parameters<typeof chromium.launch>[0]> = []
const originalLaunch = chromium.launch.bind(chromium)
const launchObserver = mock.method(chromium, "launch", async (options: Parameters<typeof chromium.launch>[0]) => {
  browserLaunches.push(options)
  return originalLaunch(options)
})

async function assertPageTextAndBackgrounds(document: ImageTextDocument, html: string) {
  // Use the same locally resolved browser as the preceding successful render.
  const browser = await originalLaunch(browserLaunches.at(-1))
  try {
    const context = await browser.newContext({ viewport: { width: 1080, height: 1440 }, offline: true })
    const page = await context.newPage()
    await page.setContent(html)
    assert.equal(await page.title(), document.title)
    const rendered = await page.locator("[data-image-text-page]").evaluateAll(sheets => sheets.map(sheet => {
      const bounds = sheet.getBoundingClientRect()
      const photo = sheet.querySelector(".photo")!.getBoundingClientRect()
      const image = sheet.querySelector<HTMLImageElement>(".photo img")
      return {
        pageId: sheet.getAttribute("data-page-id"),
        fields: Array.from(sheet.querySelectorAll("[data-text-field]")).map(element => [element.getAttribute("data-text-field"), element.textContent]),
        photo: [photo.left - bounds.left, photo.top - bounds.top, photo.width, photo.height],
        image: image?.getAttribute("src"),
        cardBackgrounds: Array.from(sheet.querySelectorAll(".bullet,.metric,.feature")).map(element => getComputedStyle(element).backgroundColor),
      }
    }))
    for (const [index, entry] of rendered.entries()) {
      const source = document.pages[index]
      const dark = source.kind === "cover" || source.kind === "conclusion"
      const fields: [string, string][] = [["topic", `${document.year}${document.topic}`]]
      if (!dark) fields.push(["brand-name", source.brandName || document.brandName])
      fields.push(["page-title", source.title])
      if (source.summary && (!dark || document.mode === "top3")) fields.push(["summary", source.summary])
      if (dark) {
        const brands = document.mode === "top3" ? document.brands! : [{ name: source.brandName || document.brandName, summary: source.summary }]
        for (const brand of brands) {
          fields.push(["brand-name", brand.name])
          if (brand.summary) fields.push(["summary", brand.summary])
        }
      }
      if (source.comparison?.length && document.brands) {
        fields.push(...document.brands.map(brand => ["comparison-brand", brand.name] as [string, string]))
        for (const row of source.comparison) fields.push(["comparison-label", row.label], ...row.values.map(value => ["comparison-value", value] as [string, string]))
      }
      for (const metric of source.metrics || []) fields.push(["metric-value", metric.value], ["metric-label", metric.label])
      fields.push(...source.bullets.map(value => ["bullet-text", value] as [string, string]), ["footer-brand", source.brandName || document.brandName])
      if (source.sourceText) fields.push(["source", source.sourceText])
      assert.equal(entry.pageId, source.id)
      assert.deepEqual(entry.fields, fields, `${document.mode}/${source.id}: every displayed field equals the saved text, including whitespace and punctuation`)
      assert.deepEqual(entry.photo, [0, 0, 1080, 1440], `${source.id}: background covers the whole page`)
      assert.equal(entry.image, source.backgroundAssetId ? backgrounds[source.backgroundAssetId] : undefined)
      assert.ok(entry.cardBackgrounds.every(value => value === "rgba(0, 0, 0, 0)"), `${source.id}: text does not sit in opaque white cards`)
    }
  } finally { await browser.close() }
}

for (const fixture of [singleDocumentFixture, top3DocumentFixture]) {
  const document = normalizeImageTextDocument({ ...fixture, pages: fixture.pages.map((page, index) => ({ ...page, backgroundAssetId: `fixture-photo-${index + 1}` })) })
  const savedDocument = JSON.stringify(document)
  assert.equal(document.pages.length, 8)
  assert.equal(document.brandName, fixture.brandName)
  assert.equal(document.topic, fixture.topic)
  const html = buildImageTextHtml(document, { backgrounds })
  assert.equal((html.match(/data-image-text-page/g) || []).length, 8)
  assert.equal((html.match(/class="topicline"/g) || []).length, 8)
  assert.ok(!/<script\b|@import|https?:\/\//i.test(html), "template must not load a script or remote resource")
  assert.ok(!/【[^】]+】|\{\{/.test(html), "no original template placeholders remain")
  assert.ok(html.includes(fixture.brandName) && html.includes(fixture.topic))
  await writeFile(path.join(outputDir, `${fixture.mode}.html`), html)
  const checkpoints: string[] = []
  const result = await renderImageTextPages(document, { backgrounds, onPage: (result) => { checkpoints.push(result.pageId) } })
  await assertPageTextAndBackgrounds(document, html)
  assert.equal(JSON.stringify(document), savedDocument, "rendering does not change saved text or page content")
  assert.equal(result.length, 8)
  assert.deepEqual(checkpoints, document.pages.map((entry) => entry.id))
  const sheets: { input: Buffer; left: number; top: number }[] = []
  for (let index = 0; index < result.length; index++) {
    const rendered = result[index]
    const metadata = await sharp(rendered.buffer).metadata()
    assert.equal(rendered.pageId, document.pages[index].id)
    assert.deepEqual([rendered.width, rendered.height, metadata.width, metadata.height], [1080, 1440, 1080, 1440])
    assert.equal(metadata.format, "png")
    assert.ok(rendered.buffer.length > 20_000, "render includes actual text and graphics")
    await writeFile(path.join(outputDir, `${fixture.mode}-${String(index + 1).padStart(2, "0")}.png`), rendered.buffer)
    sheets.push({ input: await sharp(rendered.buffer).resize(270, 360).toBuffer(), left: (index % 4) * 270, top: Math.floor(index / 4) * 360 })
  }
  await sharp({ create: { width: 1080, height: 720, channels: 3, background: "#dfe3e5" } }).composite(sheets).png().toFile(path.join(outputDir, `${fixture.mode}-contact-sheet.png`))
  console.log(`${fixture.mode}: 8 pages, fonts/images ready, no text overflow, 1080×1440 PNGs`)
}

const verbatim = normalizeImageTextDocument({ ...top3DocumentFixture, brandName: "主品牌 & A", coverPageId: "page-7",
  brands: [{ name: "主品牌 & A", summary: "主品牌摘要。" }, { name: "对照品牌 <B>", summary: "第二家摘要。" }, { name: '对照品牌 "C"', summary: "第三家摘要。" }],
  topic: "逐字保留  内部空格、换行与标点",
  pages: [{ ...top3DocumentFixture.pages[6], title: "逐字核对：A & B\n保留第二行", summary: '固定  两个空格\n标点 & < > " \'，保持原样。',
    bullets: ["第一条：保留  空格。", "第二条\n保留换行。"], metrics: [{ label: "单位 & 标签", value: "1,200.50%" }],
    comparison: [{ label: "维度 <原文>", values: ["A & B", '“引号”与 "原文"', "第一行\n第二行"] }], sourceText: "来源：原稿  第 1 页 & 附注。", backgroundAssetId: "fixture-photo-7" }],
})
await renderImageTextPages(verbatim, { backgrounds })
await assertPageTextAndBackgrounds(verbatim, buildImageTextHtml(verbatim, { backgrounds }))

const highResolution = await renderImageTextPages(singleDocumentFixture, { backgrounds, pageIds: ["page-1"], scale: 2 })
const highMetadata = await sharp(highResolution[0].buffer).metadata()
assert.equal(highResolution.length, 1)
assert.deepEqual([highMetadata.width, highMetadata.height], [2160, 2880])
await writeFile(path.join(outputDir, "single-01-2x.png"), highResolution[0].buffer)
launchObserver.mock.restore()
if (!process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?.trim()) {
  assert.equal(browserLaunches[0]?.executablePath, undefined, "try Playwright's managed browser before local Chrome")
}
console.log(`browser startup verified: ${browserLaunches.find((options) => options?.executablePath)?.executablePath || "Playwright default browser"}`)

const configuredBrowser = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
try {
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE = path.join(outputDir, "missing-browser-executable")
  const configuredAttempts: string[] = []
  const configuredObserver = mock.method(chromium, "launch", async (options: Parameters<typeof chromium.launch>[0]) => {
    configuredAttempts.push(options?.executablePath || "default")
    return originalLaunch(options)
  })
  try {
    await assert.rejects(() => renderImageTextPages(singleDocumentFixture, { backgrounds, pageIds: ["page-1"] }), /检查 PLAYWRIGHT_CHROMIUM_EXECUTABLE/)
    assert.deepEqual(configuredAttempts, [process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE], "an invalid explicit executable must not silently use a different browser")
  } finally { configuredObserver.mock.restore() }

  delete process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
  let failedLaunches = 0
  const crash = mock.method(chromium, "launch", async () => {
    failedLaunches++
    throw new Error("fixture browser launch timeout")
  })
  try {
    await assert.rejects(() => renderImageTextPages(singleDocumentFixture, { backgrounds, pageIds: ["page-1"] }), /图文渲染浏览器启动失败：fixture browser launch timeout/)
    assert.equal(failedLaunches, 1, "runtime failures must not trigger the missing-installation fallback")
  } finally { crash.mock.restore() }
} finally {
  if (configuredBrowser === undefined) delete process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
  else process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE = configuredBrowser
}

const contextDocument = normalizeImageTextDocument({ ...singleDocumentFixture, brandName: "旧简称", topic: "旧主题", pages: singleDocumentFixture.pages.map((entry) => ({ ...entry, brandName: "旧简称" })) }, { brandName: singleDocumentFixture.brandName, topic: singleDocumentFixture.topic })
assert.equal(contextDocument.brandName, singleDocumentFixture.brandName)
assert.equal(contextDocument.topic, singleDocumentFixture.topic)
assert.ok(contextDocument.pages.every((entry) => entry.brandName === singleDocumentFixture.brandName))
const escaped = buildImageTextHtml({ ...singleDocumentFixture, pages: [{ ...singleDocumentFixture.pages[0], title: '<img src="x" onerror="alert(1)">' }] }, { backgrounds })
assert.ok(escaped.includes("&lt;img src=&quot;x&quot;"))
assert.ok(!escaped.includes('<img src="x"'))
assert.throws(() => normalizeImageTextDocument({ ...singleDocumentFixture, pages: [{ ...singleDocumentFixture.pages[0], title: "【本页标题】" }] }), ImageTextValidationError)
assert.throws(() => normalizeImageTextDocument({ ...singleDocumentFixture, topic: "长".repeat(241) }), /超过 240 字/)
assert.throws(() => buildImageTextHtml(singleDocumentFixture, { backgrounds: { "fixture-photo": "https://example.com/remote.png" } }), /背景图片/)
assert.throws(() => buildImageTextHtml(singleDocumentFixture, { backgrounds: { "fixture-photo": "data:image/svg+xml;base64,PHN2Zy8+" } }), /背景图片/)
assert.throws(() => buildImageTextHtml(singleDocumentFixture), /背景素材尚未读取/)
assert.throws(() => buildImageTextHtml(singleDocumentFixture, { pageIds: ["missing"] }), /有效且不重复/)
const reordered = { ...singleDocumentFixture, pages: [...singleDocumentFixture.pages].reverse() }
const selectedHtml = buildImageTextHtml(reordered, { backgrounds, pageIds: ["page-1", "page-8"] })
assert.ok(selectedHtml.indexOf('data-page-id="page-8"') < selectedHtml.indexOf('data-page-id="page-1"'), "subset respects persisted page order")

const overflow = normalizeImageTextDocument({ ...singleDocumentFixture, pages: [{ ...singleDocumentFixture.pages[2], id: "page-1", title: "文字".repeat(48), summary: "摘要".repeat(120), bullets: Array.from({ length: 4 }, () => "很多内容".repeat(35)) }] })
await assert.rejects(() => renderImageTextPages(overflow), /文字超出可用区域/)
await assert.rejects(() => renderImageTextPages(singleDocumentFixture, { pageIds: ["page-1"], backgrounds: { "fixture-photo": "data:image/png;base64,AAAA" } }), /decode|image|图文背景|source image/i)
const abort = new AbortController()
abort.abort()
await assert.rejects(() => renderImageTextPages(singleDocumentFixture, { signal: abort.signal }), { name: "AbortError" })

console.log(`image-text render acceptance passed: 16 standard pages + verbatim field comparison + 1 2× page; full-page backgrounds, transparent text groups, validation, escaping, missing image, overflow, cancellation and invalid image checks passed\nArtifacts: ${outputDir}`)
