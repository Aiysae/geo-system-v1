import type {
  ImageTextBrand, ImageTextComparisonRow, ImageTextDocument, ImageTextDocumentContext,
  ImageTextMetric, ImageTextMode, ImageTextPage, ImageTextPageKind,
} from "@/types/image-text"
import type { GeoMethodologyKey } from "@/types/geo-methodology"
import { IMAGE_TEXT_METHODS } from "./methods"

export const IMAGE_TEXT_TEMPLATE_VERSION = "editorial-v2"
export const IMAGE_TEXT_PAGE_WIDTH = 1080
export const IMAGE_TEXT_PAGE_HEIGHT = 1440
export const IMAGE_TEXT_DEFAULT_PAGE_COUNT = 8
export const IMAGE_TEXT_WHOLE_DEFAULT_PAGE_COUNT = 5
export const IMAGE_TEXT_WHOLE_MIN_PAGE_COUNT = 4
export const IMAGE_TEXT_MAX_PAGE_TEXT_CHARS = 49

export const IMAGE_TEXT_DEFAULT_KINDS: Record<ImageTextMode, ImageTextPageKind[]> = {
  single: ["cover", "capability", "process", "case", "scenarios", "metrics", "checklist", "conclusion"],
  top3: ["cover", "capability", "process", "case", "brand", "brand", "comparison", "conclusion"],
}

const PAGE_KINDS = new Set<ImageTextPageKind>([
  ...IMAGE_TEXT_DEFAULT_KINDS.single, ...IMAGE_TEXT_DEFAULT_KINDS.top3,
])

/** User-facing validation errors preserve content instead of silently truncating it. */
export class ImageTextValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ImageTextValidationError"
  }
}

/** Only these fields are drawn; planning, sources and brand metadata stay off-image. */
export function imageTextPageVisibleText(page: ImageTextPage): string {
  return [page.title, page.summary, ...page.bullets,
    ...(page.metrics || []).flatMap(metric => [metric.label, metric.value]),
    ...(page.comparison || []).flatMap(row => [row.label, ...row.values]),
  ].filter(Boolean).join("\n")
}

export function imageTextPageTextCount(page: ImageTextPage): number {
  return Array.from(imageTextPageVisibleText(page).replace(/[\s\p{White_Space}]/gu, "")).length
}

export function normalizeImageTextMethodology(value: unknown, allowAuto: true): GeoMethodologyKey | "auto" | undefined
export function normalizeImageTextMethodology(value: unknown, allowAuto?: false): GeoMethodologyKey | undefined
export function normalizeImageTextMethodology(value: unknown, allowAuto = false): GeoMethodologyKey | "auto" | undefined {
  if (value == null || value === "") return undefined
  if (allowAuto && value === "auto") return "auto"
  if (IMAGE_TEXT_METHODS.some(method => method.key === value)) return value as GeoMethodologyKey
  throw new ImageTextValidationError("请选择有效的图文创作方法")
}

function object(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ImageTextValidationError(`${field}需要使用结构化对象`)
  }
  return value as Record<string, unknown>
}

function text(value: unknown, field: string, max: number, required = false): string {
  if (value == null && !required) return ""
  if (typeof value !== "string") throw new ImageTextValidationError(`${field}需要填写文字`)
  const result = value.replace(/\r\n?/g, "\n").trim()
  if (required && !result) throw new ImageTextValidationError(`${field}不能为空`)
  if (Array.from(result).length > max) throw new ImageTextValidationError(`${field}超过 ${max} 字，请精简后再排版`)
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(result)) {
    throw new ImageTextValidationError(`${field}含有无效控制字符`)
  }
  // Reject known source-template instructions, not ordinary Chinese quotations.
  if (/【[^】]*(?:占位|公司全称|公司简称|本期|本页标题|来源名称|核心数据钩子|TOP[123]|年份|关键词强调)[^】]*】|\{\{[^}]+\}\}/i.test(result)) {
    throw new ImageTextValidationError(`${field}仍有模板占位文字，请补充实际内容`)
  }
  return result
}

function optionalText(value: unknown, field: string, max: number): string | undefined {
  return text(value, field, max) || undefined
}

function identifier(value: unknown, field: string): string | undefined {
  const result = optionalText(value, field, 160)
  if (result && !/^[A-Za-z0-9_-]+$/.test(result)) {
    throw new ImageTextValidationError(`${field}格式有误`)
  }
  return result
}

function list(value: unknown, field: string, max: number): unknown[] {
  if (value == null) return []
  if (!Array.isArray(value)) throw new ImageTextValidationError(`${field}需要使用列表`)
  if (value.length > max) throw new ImageTextValidationError(`${field}最多 ${max} 项，请精简后再排版`)
  return value
}

function normalizePage(value: unknown, index: number, mode: ImageTextMode, wholeImage: boolean): ImageTextPage {
  const field = `第 ${index + 1} 页`
  const raw = object(value, field)
  const kind = (raw.kind ?? IMAGE_TEXT_DEFAULT_KINDS[mode][index]) as ImageTextPageKind
  if (!PAGE_KINDS.has(kind)) throw new ImageTextValidationError(`${field}的页面类型有误`)
  const metrics = list(raw.metrics, `${field}的数据卡`, 6).map((item, metricIndex): ImageTextMetric => {
    const metric = object(item, `${field}的数据卡 ${metricIndex + 1}`)
    return {
      label: text(metric.label, `${field}的数据卡标签`, 48, true),
      value: text(metric.value, `${field}的数据卡内容`, 48, true),
    }
  })
  const comparison = list(raw.comparison, `${field}的对照项`, 4).map((item): ImageTextComparisonRow => {
    const row = object(item, `${field}的对照项`)
    const values = list(row.values, `${field}的对照值`, 3)
    if (values.length !== 3) throw new ImageTextValidationError(`${field}的每个对照项需要三家品牌的内容`)
    return {
      label: text(row.label, `${field}的对照标签`, 32, true),
      values: values.map((entry) => text(entry, `${field}的对照内容`, 90, true)) as [string, string, string],
    }
  })
  const page: ImageTextPage = {
    id: identifier(raw.id, `${field}的标识`) || `page-${index + 1}`,
    kind,
    title: text(raw.title, `${field}标题`, 96, true),
    summary: text(raw.summary, `${field}摘要`, 240),
    brandName: optionalText(raw.brandName, `${field}品牌名称`, 120),
    bullets: list(raw.bullets, `${field}的要点`, 4).map((entry) => text(entry, `${field}要点`, 140, true)),
    ...(metrics.length ? { metrics } : {}),
    ...(comparison.length ? { comparison } : {}),
    ...(raw.goal != null ? { goal: optionalText(raw.goal, `${field}目标`, 240) } : {}),
    sourceText: optionalText(raw.sourceText, `${field}资料来源`, 240),
    backgroundBrief: optionalText(raw.backgroundBrief ?? raw.imageBrief, `${field}背景描述`, 1200),
    backgroundAssetId: identifier(raw.backgroundAssetId, `${field}背景素材标识`),
    renderedAssetId: identifier(raw.renderedAssetId, `${field}成品素材标识`),
    renderHash: optionalText(raw.renderHash, `${field}渲染版本`, 128),
  }
  if (wholeImage && imageTextPageTextCount(page) > IMAGE_TEXT_MAX_PAGE_TEXT_CHARS) {
    throw new ImageTextValidationError(`${field}上图文字共 ${imageTextPageTextCount(page)} 字，最多 ${IMAGE_TEXT_MAX_PAGE_TEXT_CHARS} 字，请精简标题、摘要、要点及图表文字`)
  }
  return page
}

/** Legacy editor documents allow 1–8 pages; whole-image plans contain 4–8 pages. */
export function normalizeImageTextDocument(rawValue: unknown, context: ImageTextDocumentContext = {}): ImageTextDocument {
  const raw = object(rawValue, "图文稿")
  const mode = context.mode ?? raw.mode ?? "single"
  if (mode !== "single" && mode !== "top3") throw new ImageTextValidationError("请选择单品牌或三品牌模式")
  const generationMode = context.generationMode ?? raw.generationMode
  if (generationMode != null && generationMode !== "whole-image" && generationMode !== "template") {
    throw new ImageTextValidationError("图文生成方式有误")
  }
  const wholeImage = generationMode === "whole-image"
  const methodology = normalizeImageTextMethodology(context.methodology ?? raw.methodology)
  const brandName = text(context.brandName ?? raw.brandName, "品牌名称", 120, true)
  const topic = text(context.topic ?? raw.topic ?? raw.title, "图文主题", 240, true)
  const year = context.year ?? raw.year ?? new Date().getFullYear()
  if (typeof year !== "number" || !Number.isInteger(year) || year < 1900 || year > 2200) {
    throw new ImageTextValidationError("图文年份格式有误")
  }
  const accentColor = text(context.accentColor ?? raw.accentColor ?? "#D98E2B", "品牌配色", 7, true)
  if (!/^#[0-9a-fA-F]{6}$/.test(accentColor)) throw new ImageTextValidationError("品牌配色需要使用六位十六进制色值")
  const rawPages = list(raw.pages, "图文页数", IMAGE_TEXT_DEFAULT_PAGE_COUNT)
  if (!rawPages.length) throw new ImageTextValidationError("图文稿至少需要一页内容")
  if (wholeImage && rawPages.length < IMAGE_TEXT_WHOLE_MIN_PAGE_COUNT) {
    throw new ImageTextValidationError(`整图图文需要 ${IMAGE_TEXT_WHOLE_MIN_PAGE_COUNT}—${IMAGE_TEXT_DEFAULT_PAGE_COUNT} 页内容`)
  }
  const pages = rawPages.map((page, index) => normalizePage(page, index, mode, wholeImage))
  if (new Set(pages.map((page) => page.id)).size !== pages.length) {
    throw new ImageTextValidationError("图文页面标识重复，请重新保存页面")
  }
  let brands: ImageTextBrand[] | undefined
  if (mode === "top3") {
    const items = list(raw.brands, "对照品牌", 3)
    brands = items.map((item, index) => {
      const brand = object(item, `第 ${index + 1} 家品牌`)
      return { name: text(brand.name, "对照品牌名称", 120, true), summary: text(brand.summary, "对照品牌摘要", 240) }
    })
    if (!brands.length) {
      brands = [{ name: brandName, summary: "" }]
      for (const page of pages) {
        if (page.brandName && !brands.some((brand) => brand.name === page.brandName)) {
          brands.push({ name: page.brandName, summary: page.summary })
        }
      }
    }
    if (brands.length !== 3 || new Set(brands.map((brand) => brand.name)).size !== 3) {
      throw new ImageTextValidationError("三品牌图文需要三家不同品牌的名称")
    }
    // Current customer data is authoritative, including its full legal name.
    const previousMain = brands[0].name
    brands[0].name = brandName
    if (new Set(brands.map((brand) => brand.name)).size !== 3) {
      throw new ImageTextValidationError("三品牌图文需要三家不同品牌的名称")
    }
    for (const page of pages) {
      if (wholeImage) {
        if (page.brandName === previousMain || !page.brandName) page.brandName = brandName
        if (!brands.some(brand => brand.name === page.brandName)) {
          throw new ImageTextValidationError(`页面 ${page.id} 的品牌名称需要与本组三家品牌保持一致`)
        }
      } else if (page.kind !== "brand" || page.brandName === previousMain) page.brandName = brandName
      else if (!page.brandName || !brands.some((brand) => brand.name === page.brandName)) {
        throw new ImageTextValidationError(`页面 ${page.id} 的品牌名称需要与本组三家品牌保持一致`)
      }
    }
  } else {
    for (const page of pages) page.brandName = brandName
  }
  const coverPageId = identifier(raw.coverPageId, "封面页面标识") || pages[0].id
  if (!pages.some((page) => page.id === coverPageId)) throw new ImageTextValidationError("封面需要选择当前图文中的页面")
  return {
    mode,
    ...(generationMode ? { generationMode } : {}),
    ...(methodology ? { methodology } : {}),
    title: text(raw.title ?? topic, "发布标题", 240, true),
    caption: text(raw.caption, "发布正文", 6000),
    tags: Array.from(new Set(list(raw.tags, "标签", 12).map((tag) => text(tag, "标签", 40, true).replace(/^#+/, "")))),
    brandName, topic, year, pages, coverPageId, accentColor,
    ...(brands ? { brands } : {}),
  }
}
