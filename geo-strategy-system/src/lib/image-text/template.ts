/*
 * Adapted from image-text-campaign's single and top3 HTML templates.
 * Copyright (c) 2026 Ethan, MIT. See vendors/image-text-campaign/LICENSE.
 * Structured fields replace raw HTML and all text remains visible or fails validation.
 */
import type { ImageTextBrand, ImageTextDocument, ImageTextPage } from "@/types/image-text"
import { ImageTextValidationError, normalizeImageTextDocument } from "./document"

export interface ImageTextHtmlOptions {
  /** Backend-resolved raster assets only; never pass an arbitrary fetch URL. */
  backgrounds?: Record<string, string>
  pageIds?: string[]
  /** Optional local fonts embedded by the server renderer. */
  fontData?: { regular: string; bold: string }
}

function escape(value: string | number): string {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]!)
}

function dataImage(value: string): string {
  if (value.length > 24 * 1024 * 1024 || !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new ImageTextValidationError("背景图片需要使用已读取的 PNG、JPEG 或 WebP 素材")
  }
  return value
}

function fontCss(fontData: ImageTextHtmlOptions["fontData"]): string {
  if (!fontData) return ""
  return (["regular", "bold"] as const).map((weight) => {
    const data = fontData[weight]
    if (!/^data:font\/woff2?;base64,[A-Za-z0-9+/]+={0,2}$/.test(data)) {
      throw new ImageTextValidationError("中文字体文件格式有误")
    }
    return `@font-face{font-family:"ImageText Sans";font-style:normal;font-weight:${weight === "bold" ? 700 : 400};font-display:block;src:url("${data}")}`
  }).join("\n")
}

const CSS = `
*{margin:0;padding:0;box-sizing:border-box}
:root{--paper:#F8F6F1;--ink:#22384C;--blue:#1D4E79;--blue-deep:#16456B;--blue-soft:#54708A;--line:#C6D2DC;--amber:#D98E2B}
html,body{background:#e0e4e7;font-family:"ImageText Sans","Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif}
body{width:1080px} .page{width:1080px;height:1440px;position:relative;overflow:hidden;background:var(--paper);color:var(--ink);isolation:isolate}
.page-content{height:100%;padding:44px 64px 38px;display:grid;grid-template-rows:auto minmax(0,1fr) auto;gap:24px;position:relative;z-index:1}
.topicline{font-size:21px;line-height:1.5;padding-bottom:16px;color:var(--blue-deep);border-bottom:1px solid #22384c36;overflow-wrap:anywhere;white-space:pre-wrap}
.topicline .year{font-weight:700;color:var(--amber);margin-right:12px}
.main{position:relative;min-height:0;display:flex;align-items:flex-start;--title-size:52px;--summary-size:28px;--body-size:27px;--brand-size:30px;--gap:24px}
.story{position:relative;z-index:1;width:100%;display:flex;flex-direction:column;gap:var(--gap)}
.heading{display:flex;flex-direction:column;gap:13px}
.kicker{font-size:19px;letter-spacing:3px;font-weight:700;display:flex;align-items:center;gap:12px;color:var(--blue)}
.kicker:before{content:"";width:34px;height:3px;flex:none;background:var(--amber)}
.brand-name{font-size:var(--brand-size);font-weight:700;color:var(--blue-deep);line-height:1.4;overflow-wrap:anywhere;white-space:pre-wrap}
.page-title{font-size:var(--title-size);font-weight:700;line-height:1.3;letter-spacing:.4px;overflow-wrap:anywhere;white-space:pre-wrap}
.summary{font-size:var(--summary-size);line-height:1.6;color:var(--blue-soft);overflow-wrap:anywhere;white-space:pre-wrap}
.photo{position:absolute;inset:0;background:linear-gradient(135deg,#183c56 0%,#416775 48%,#b9b9a2 100%);overflow:hidden;z-index:0}
.photo img{display:block;width:100%;height:100%;object-fit:cover}
.photo.fallback:before{content:"";position:absolute;width:590px;height:590px;right:-180px;top:15%;border:90px solid #ffffff12;border-radius:50%}
.photo.fallback:after{content:"";position:absolute;inset:0;background:linear-gradient(30deg,transparent 48%,#ffffff0c 49%,#ffffff0c 50%,transparent 51%);background-size:96px 96px}
.photo:after{pointer-events:none}
.photo-wash{position:absolute;inset:0;background:linear-gradient(180deg,#f8f6f1f5 0%,#f8f6f1ed 45%,#f8f6f17a 67%,#f8f6f114 82%,#f8f6f1eb 100%)}
.layout-top .story{width:92%}
.layout-comparison .photo-wash{background:linear-gradient(180deg,#f8f6f1f5,#f8f6f1e8 58%,#f8f6f147 80%,#f8f6f1eb)}
.layout-bottom .photo-wash{background:linear-gradient(180deg,#f8f6f1ee 0%,#f8f6f11a 20%,#f8f6f17a 36%,#f8f6f1f0 58%,#f8f6f1f5 100%)}
.layout-bottom .main{align-items:flex-end}
.layout-right .photo-wash{background:linear-gradient(90deg,#f8f6f1fa 0%,#f8f6f1ed 43%,#f8f6f1ba 65%,#f8f6f114 100%),linear-gradient(180deg,#f8f6f1d9,transparent 24%,transparent 77%,#f8f6f1eb)}
.layout-right .story{width:70%}
.layout-left .photo-wash{background:linear-gradient(270deg,#f8f6f1fa 0%,#f8f6f1ed 43%,#f8f6f1ba 65%,#f8f6f114 100%),linear-gradient(180deg,#f8f6f1d9,transparent 24%,transparent 77%,#f8f6f1eb)}
.layout-left .story{width:70%;margin-left:auto}
.layout-left .main,.layout-right .main{--title-size:46px;--summary-size:26px;--body-size:25px;--brand-size:29px;--gap:22px}
.bullet-list{display:grid;gap:0;list-style:none}
.bullet{display:flex;gap:18px;align-items:flex-start;padding:18px 0;border-top:1px solid #22384c36}
.bullet-number{display:flex;align-items:center;justify-content:center;flex:none;width:32px;height:40px;color:var(--blue-deep);font-size:18px;font-weight:700}
.bullet-text{font-size:var(--body-size);line-height:1.6;overflow-wrap:anywhere;white-space:pre-wrap;color:var(--ink)}
.metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}
.metric{min-width:0;padding:20px 0;border-top:3px solid var(--amber)}
.metric-value{font-size:36px;font-weight:700;line-height:1.3;color:var(--blue-deep);overflow-wrap:anywhere;white-space:pre-wrap}
.metric-label{font-size:21px;line-height:1.5;color:var(--blue-soft);margin-top:12px;overflow-wrap:anywhere;white-space:pre-wrap}
.layout-left .metrics,.layout-right .metrics{grid-template-columns:repeat(2,minmax(0,1fr))}
.footer{position:relative;z-index:2;border-top:1px solid #c6d2dc;padding-top:17px;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px 25px;align-items:end}
.footer-brand{font-size:19px;line-height:1.45;font-weight:700;color:var(--blue-deep);overflow-wrap:anywhere;white-space:pre-wrap}
.source{font-size:17px;line-height:1.5;color:var(--blue-soft);overflow-wrap:anywhere;white-space:pre-wrap}
.page-number{font-size:18px;line-height:1.5;font-weight:700;letter-spacing:2px;color:var(--blue-deep);padding-bottom:2px}
.dark{background:#142d43;color:#fff;--ink:#fff;--blue-deep:#fff;--blue-soft:#e3e9ee}
.dark .photo-wash{background:linear-gradient(180deg,#0f2032ed 0%,#0f2032cf 36%,#0f203284 65%,#0f20323d 82%,#0d1c2ce0 100%)}
.dark .topicline{border-color:#ffffff55;color:#fff}
.dark .topicline .year{color:#f2b861}
.dark .kicker,.dark .page-title,.dark .summary{color:#fff}
.dark .footer{border-color:#ffffff55}
.dark .footer-brand,.dark .source{color:#ffffffd9}
.dark .main{--title-size:62px;--summary-size:28px;--gap:28px}
.dark .bullet{border-color:#ffffff55}
.feature{padding:10px 0 10px 24px;border-left:3px solid var(--amber);display:flex;flex-direction:column;gap:12px}
.feature .brand-name{font-size:38px}
.feature .summary{color:var(--blue-soft);font-size:25px}
.brand-label{font-size:18px;font-weight:700;letter-spacing:2px;color:var(--blue-deep)}
.brand-pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px}
.brand-pair .feature{padding:20px 0;border-left-width:0;border-top:1px solid #ffffff55}
.brand-pair .brand-name{font-size:28px}
.brand-pair .summary{font-size:21px}
.top3 .dark .main{--title-size:52px;--gap:20px}
.comparison{width:100%;border-collapse:separate;border-spacing:0;background:#ffffffe0;border:1px solid var(--line);table-layout:fixed}
.comparison th,.comparison td{padding:18px 15px;border-right:1px solid var(--line);border-bottom:1px solid var(--line);font-size:21px;line-height:1.55;vertical-align:top;overflow-wrap:anywhere;white-space:pre-wrap;font-weight:400}
.comparison th{background:#eaf0f4;color:var(--blue-deep);font-weight:700}
.comparison th:first-child{width:17%}
.comparison tr>*:nth-child(2){background:#fff6e8}
.comparison tr>*:last-child{border-right:0}
.comparison tr:last-child>*{border-bottom:0}
.comparison tbody th{background:#f5f2eb}
.main.compact{--title-size:40px;--summary-size:23px;--body-size:22px;--brand-size:27px;--gap:17px}
.compact .heading{gap:10px}.compact .bullet{padding:15px 0}
.compact .metric{padding:16px 0}.compact .metric-value{font-size:30px}.compact .metric-label{font-size:19px}
.compact .feature{padding:8px 0 8px 22px}.compact .feature .brand-name{font-size:33px}.compact .feature .summary{font-size:23px}
.compact .brand-pair .feature{padding:16px 0}.compact .brand-pair .brand-name{font-size:26px}.compact .brand-pair .summary{font-size:20px}
.compact .comparison th,.compact .comparison td{font-size:19px;padding:14px 12px}
.dark .main.compact{--title-size:45px;--summary-size:24px;--gap:19px}
`

const KIND_LABELS: Record<ImageTextPage["kind"], string> = {
  cover: "本期主题", capability: "品牌能力", process: "业务流程", case: "案例观察", scenarios: "适用场景",
  metrics: "数据要点", brand: "品牌观察", comparison: "横向对照", checklist: "选择建议", conclusion: "本期结论",
}

function photo(page: ImageTextPage, options: ImageTextHtmlOptions): string {
  const data = page.backgroundAssetId && options.backgrounds?.[page.backgroundAssetId]
  if (page.backgroundAssetId && !data) {
    throw new ImageTextValidationError(`页面 ${page.id} 的背景素材尚未读取，请重新加载素材后排版`)
  }
  return `<div class="photo ${data ? "" : "fallback"}" aria-hidden="true">${data ? `<img src="${dataImage(data)}" alt="" decoding="sync">` : ""}<div class="photo-wash"></div></div>`
}

function field(tag: string, className: string, value: string): string {
  return `<${tag} class="${className}" data-text-field="${className}">${escape(value)}</${tag}>`
}

function heading(page: ImageTextPage, document: ImageTextDocument, dark: boolean): string {
  return `<header class="heading"><div class="kicker">${KIND_LABELS[page.kind]}</div>
    ${!dark ? field("p", "brand-name", page.brandName || document.brandName) : ""}
    ${field("h1", "page-title", page.title)}${page.summary && !dark ? field("p", "summary", page.summary) : ""}</header>`
}

function bullets(page: ImageTextPage): string {
  return page.bullets.length ? `<ol class="bullet-list">${page.bullets.map((text, index) =>
    `<li class="bullet"><span class="bullet-number">${String(index + 1).padStart(2, "0")}</span>${field("p", "bullet-text", text)}</li>`,
  ).join("")}</ol>` : ""
}

function metrics(page: ImageTextPage): string {
  return page.metrics?.length ? `<div class="metrics">${page.metrics.map((metric) => `<div class="metric">${field("p", "metric-value", metric.value)}${field("p", "metric-label", metric.label)}</div>`).join("")}</div>` : ""
}

function brandCard(brand: ImageTextBrand, label: string): string {
  return `<div class="feature"><div class="brand-label">${label}</div>${field("p", "brand-name", brand.name)}${brand.summary ? field("p", "summary", brand.summary) : ""}</div>`
}

function comparison(page: ImageTextPage, document: ImageTextDocument): string {
  if (!page.comparison?.length || !document.brands) return ""
  return `<table class="comparison"><thead><tr><th scope="col">比较维度</th>${document.brands.map((brand) => `<th scope="col" data-text-field="comparison-brand">${escape(brand.name)}</th>`).join("")}</tr></thead><tbody>${page.comparison.map((row) => `<tr><th scope="row" data-text-field="comparison-label">${escape(row.label)}</th>${row.values.map((value) => `<td data-text-field="comparison-value">${escape(value)}</td>`).join("")}</tr>`).join("")}</tbody></table>`
}

function layout(page: ImageTextPage): string {
  if (page.kind === "process") return "right"
  if (page.kind === "scenarios" || page.kind === "brand") return "left"
  if (page.kind === "case") return "bottom"
  if (page.kind === "capability" || page.kind === "checklist" || page.kind === "metrics") return "top"
  if (page.kind === "comparison") return "comparison"
  return "plain"
}

function renderPage(page: ImageTextPage, document: ImageTextDocument, options: ImageTextHtmlOptions, index: number): string {
  const dark = page.kind === "cover" || page.kind === "conclusion"
  const count = [page.title, page.summary, page.brandName || document.brandName, ...page.bullets,
    ...(page.metrics || []).flatMap((metric) => [metric.label, metric.value]),
    ...(page.comparison || []).flatMap((row) => [row.label, ...row.values]),
    ...(dark && document.brands ? document.brands.flatMap((brand) => [brand.name, brand.summary]) : []),
  ].join("").length
  const compact = count > (dark ? 260 : ["left", "right"].includes(layout(page)) ? 210 : 330)
  let content = heading(page, document, dark)
  if (dark) {
    if (document.mode === "top3" && document.brands) {
      if (page.summary) content += field("p", "summary", page.summary)
      content += brandCard(document.brands[0], "主品牌")
      content += `<div class="brand-pair">${document.brands.slice(1).map((brand, rank) => brandCard(brand, `对照品牌 ${rank + 2}`)).join("")}</div>`
    } else {
      content += brandCard({ name: page.brandName || document.brandName, summary: page.summary }, "品牌观察")
    }
  }
  content += comparison(page, document) + metrics(page) + bullets(page)
  return `<section class="page layout-${layout(page)} ${dark ? "dark" : ""}" data-image-text-page data-page-id="${escape(page.id)}" data-page-kind="${page.kind}">
    ${photo(page, options)}<div class="page-content">
      <div class="topicline" data-text-field="topic"><span class="year">${document.year}</span>${escape(document.topic)}</div>
      <main class="main ${compact ? "compact" : ""}" data-overflow-root>
        <div class="story">${content}</div>
      </main>
      <footer class="footer"><div>${field("p", "footer-brand", page.brandName || document.brandName)}${page.sourceText ? field("p", "source", page.sourceText) : ""}</div><span class="page-number">${String(index + 1).padStart(2, "0")} / ${String(document.pages.length).padStart(2, "0")}</span></footer>
    </div></section>`
}

/** Pure controlled HTML: no remote dependencies, scripts or model-produced markup. */
export function buildImageTextHtml(value: ImageTextDocument, options: ImageTextHtmlOptions = {}): string {
  const document = normalizeImageTextDocument(value)
  if (options.pageIds && (!options.pageIds.length || new Set(options.pageIds).size !== options.pageIds.length || options.pageIds.some((id) => !document.pages.some((page) => page.id === id)))) {
    throw new ImageTextValidationError("请选择当前图文中有效且不重复的页面")
  }
  const selected = options.pageIds ? new Set(options.pageIds) : undefined
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=1080,initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src 'none'; base-uri 'none'; form-action 'none'">
    <title>${escape(document.title)}</title><style>${fontCss(options.fontData)}${CSS}:root{--amber:${document.accentColor}}</style></head>
    <body class="${document.mode}">${document.pages.map((page, index) => !selected || selected.has(page.id) ? renderPage(page, document, options, index) : "").join("\n")}</body></html>`
}
