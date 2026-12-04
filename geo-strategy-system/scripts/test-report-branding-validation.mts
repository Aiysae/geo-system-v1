import assert from "node:assert/strict"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const { DEFAULT_REPORT_BRANDING } = require("../src/lib/report-branding.ts") as typeof import("../src/lib/report-branding")
const { ReportBrandingValidationError, validateReportBranding } = require("../src/lib/report-branding-validation.ts") as typeof import("../src/lib/report-branding-validation")

let assertions = 0
function deep(actual: unknown, expected: unknown, message: string): void {
  assert.deepStrictEqual(actual, expected, message)
  assertions += 1
}
function notSame(actual: unknown, expected: unknown, message: string): void {
  assert.notStrictEqual(actual, expected, message)
  assertions += 1
}
function expectError(action: () => unknown, message: string): void {
  assert.throws(action, (error: unknown) => {
    assert.ok(error instanceof ReportBrandingValidationError)
    assert.strictEqual(error.message, message)
    return true
  })
  assertions += 1
}
function png(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0)
  buffer.writeUInt32BE(width, 16)
  buffer.writeUInt32BE(height, 20)
  return buffer
}
function jpeg(width: number, height: number): Buffer {
  const buffer = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00])
  buffer.writeUInt16BE(height, 7)
  buffer.writeUInt16BE(width, 9)
  return buffer
}
function dataUrl(mime: string, buffer: Buffer): string {
  return `data:${mime};base64,${buffer.toString("base64")}`
}
function validBranding(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    mode: "custom",
    companyName: "测试公司",
    website: "example.com",
    logoDataUrl: dataUrl("image/png", png(16, 16)),
    ...overrides,
  }
}

for (const value of [undefined, null, {}, { mode: "shitu", companyName: "忽略" }, "custom", 1]) {
  deep(validateReportBranding(value), DEFAULT_REPORT_BRANDING, "non-custom input returns defaults")
}
const defaultA = validateReportBranding(undefined)
const defaultB = validateReportBranding(undefined)
notSame(defaultA, defaultB, "default results are isolated")
defaultA.companyName = "本地修改"
deep(defaultB, DEFAULT_REPORT_BRANDING, "default shared object is not mutated")

deep(validateReportBranding(validBranding({
  companyName: "  杭州\u0000   势途\u001f  数字科技  ",
})), {
  mode: "custom",
  companyName: "杭州 势途 数字科技",
  website: "https://example.com/",
  logoDataUrl: dataUrl("image/png", png(16, 16)),
}, "company controls and whitespace are cleaned")
deep(validateReportBranding(validBranding({ companyName: "甲".repeat(140) })).companyName.length, 120, "company name cap")
deep(validateReportBranding(validBranding({ website: " http://user:pass@example.com/path?q=1#x " })).website, "http://example.com/path?q=1#x", "credentials are removed")
deep(validateReportBranding(validBranding({ website: 42 })).website, "", "non-string website is empty")
deep(validateReportBranding(validBranding({ logoDataUrl: "  " })).logoDataUrl, undefined, "blank logo is omitted")
deep(validateReportBranding(validBranding({ logoDataUrl: dataUrl("image/jpeg", jpeg(32, 48)) })).logoDataUrl, dataUrl("image/jpeg", jpeg(32, 48)), "JPEG dimensions pass")
deep(validateReportBranding(validBranding({ logoDataUrl: dataUrl("image/png", png(2400, 2400)) })).logoDataUrl, dataUrl("image/png", png(2400, 2400)), "maximum dimensions pass")

expectError(() => validateReportBranding(validBranding({ companyName: " \u0000 " })), "请填写报告出品方的公司名称")
expectError(() => validateReportBranding({ mode: "custom", companyName: "", website: "javascript:alert(1)", logoDataUrl: "bad" }), "请填写报告出品方的公司名称")
expectError(() => validateReportBranding(validBranding({ website: "javascript:alert(1)" })), "公司官网格式不正确，请填写可访问的网址")
expectError(() => validateReportBranding(validBranding({ website: "http://[", logoDataUrl: "bad" })), "公司官网格式不正确，请填写可访问的网址")
expectError(() => validateReportBranding(validBranding({ logoDataUrl: "data:image/svg+xml;base64,PHN2Zy8+" })), "Logo 仅支持 PNG 或 JPG 图片")
expectError(() => validateReportBranding(validBranding({ logoDataUrl: dataUrl("image/png", Buffer.alloc(600 * 1024 + 1, 1)) })), "Logo 处理后不能超过 600KB")
expectError(() => validateReportBranding(validBranding({ logoDataUrl: dataUrl("image/png", Buffer.from("not-a-png")) })), "Logo 图片内容损坏或格式不受支持")
expectError(() => validateReportBranding(validBranding({ logoDataUrl: dataUrl("image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 1, 0])) })), "Logo 图片内容损坏或格式不受支持")
expectError(() => validateReportBranding(validBranding({ logoDataUrl: dataUrl("image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 2, 0xff, 0xd9])) })), "Logo 图片内容损坏或格式不受支持")
expectError(() => validateReportBranding(validBranding({ logoDataUrl: dataUrl("image/png", png(15, 16)) })), "Logo 尺寸应在 16×16 至 2400×2400 像素之间")
expectError(() => validateReportBranding(validBranding({ logoDataUrl: dataUrl("image/png", png(2401, 16)) })), "Logo 尺寸应在 16×16 至 2400×2400 像素之间")
expectError(() => validateReportBranding(validBranding({ logoDataUrl: dataUrl("image/jpeg", jpeg(16, 2401)) })), "Logo 尺寸应在 16×16 至 2400×2400 像素之间")

const input = validBranding({ companyName: "输入不变公司" })
const before = structuredClone(input)
const first = validateReportBranding(input)
const second = validateReportBranding(input)
deep(input, before, "input is unchanged")
notSame(first, second, "custom results are isolated")
first.companyName = "仅修改第一个返回值"
deep(second, validateReportBranding(input), "later results do not share mutable state")

console.log(JSON.stringify({
  result: "PASS",
  assertions,
  covers: [
    "default-and-object-isolation",
    "company-cleaning-and-length",
    "website-protocol-and-credential-removal",
    "png-jpeg-dimensions",
    "mime-size-corruption-and-boundaries",
    "error-type-message-and-order",
    "input-and-result-isolation",
  ],
}, null, 2))
