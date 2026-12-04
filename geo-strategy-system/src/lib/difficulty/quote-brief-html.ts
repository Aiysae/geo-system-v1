import type { QuoteSnapshot } from "./question-quote-service"
import {
  basisLabel,
  criteria,
  priceSheet,
  type PriceBasis,
  type Sheet,
  type SheetLine,
} from "./quote-presentation"
import { SHEET_CSS } from "./quote-sheet-style"
const esc = (v: unknown) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  )
const n = (v: number) => v.toLocaleString("zh-CN")
const fills = { R: "var(--r)", I: "var(--i)", E: "var(--e)", C: "var(--c)", G: "var(--g)" }
const arrow =
  '<svg class="qp-arrow" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m3 6 5 5 5-5" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6"/></svg>'
// A folded price tag, not a second corporate logo. The export needs no remote icon asset.
const sign =
  '<svg class="qp-sign" width="44" height="44" viewBox="0 0 44 44" fill="none" aria-hidden="true"><rect x=".75" y=".75" width="42.5" height="42.5" rx="11" fill="#204ba9" stroke="#89b6ff"/><path d="M14.5 9h9l12 12-4 4" stroke="#7ae0ff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M10 13h10.8l11 11-9.6 9.6L10 21.4Z" fill="#e8f5ff" stroke="#e8f5ff" stroke-width="1.3" stroke-linejoin="round"/><circle cx="15" cy="17.8" r="1.8" fill="#2155b5"/><path d="m23.3 27.2 4.3-4.3" stroke="#468de5" stroke-width="1.4" stroke-linecap="round"/></svg>'
export function brandMark(s: Pick<Sheet, "brand" | "historic" | "estimate">, draft = false) {
  const state = draft ? "预览" : s.historic ? "历史报价" : s.estimate ? "预估价" : ""
  return (
    '<div class="qp-brandbox">' +
    sign +
    '<div><div class="qp-nameplate"><h1 data-board-heading tabindex="-1">疑问句报价</h1>' +
    (state ? '<span class="qp-tag">' + state + "</span>" : "") +
    "</div>" +
    (s.brand ? "<p>" + esc(s.brand) + "</p>" : "") +
    "</div></div>"
  )
}
function fingerprint(r: SheetLine) {
  if (!r.axes.length || r.retest) return '<span class="qp-fingerprint" aria-hidden="true"></span>'
  return (
    '<span class="qp-fingerprint" aria-hidden="true"><svg viewBox="0 0 34 20">' +
    r.axes
      .map(({ key, grade }, i) => {
        const h = grade * 3.5,
          x = i * 7
        return (
          '<rect x="' +
          x +
          '" y="2" width="4" height="16" rx="2" fill="var(--track)"/>' +
          (h
            ? '<rect x="' +
              x +
              '" y="' +
              (18 - h) +
              '" width="4" height="' +
              h +
              '" rx="2" fill="' +
              fills[key] +
              '"/>'
            : "")
        )
      })
      .join("") +
    "</svg></span>"
  )
}
function facts(r: SheetLine) {
  return (
    '<div class="qp-trial-info"><b class="qp-section-label">试点依据</b><div class="qp-facts">' +
    (r.hours != null ? "<span>服务工时<b>" + r.hours + " h</b></span>" : "") +
    (r.samples != null ? "<span>检测样本<b>" + r.samples + " 次</b></span>" : "") +
    "</div></div>"
  )
}
function judgment(r: SheetLine) {
  const trial = r.pilot && (r.hours !== null || r.samples !== null) ? facts(r) : ""
  if (r.score === null) return trial
  const dial =
    '<div class="qp-score"><b class="qp-section-label">建设难度</b><div class="qp-dial"><svg viewBox="0 0 80 80" fill="none" aria-hidden="true"><circle cx="40" cy="40" r="35" stroke="var(--track)" stroke-width="5"/>' +
    (r.score
      ? '<circle cx="40" cy="40" r="35" pathLength="100" stroke="var(--blue)" stroke-width="5" stroke-dasharray="' +
        r.score +
        ' 100" stroke-linecap="round"/>'
      : "") +
    "</svg><strong>" +
    r.score +
    "<small>/ 100</small></strong></div></div>"
  let detail = r.retest ? '<p class="qp-anchor">已达到目标，仅计复测。</p>' : ""
  if (!r.retest && r.axes.length)
    detail =
      '<div class="qp-factors">' +
      r.axes
        .map(({ key, grade }) => {
          const c = criteria[key]
          return (
            '<details class="qp-factor" name="qp-dimension" data-k="' +
            key +
            '"><summary><b>' +
            c.title +
            "<small>" +
            c.weight +
            '%</small></b><span class="qp-steps" role="img" aria-label="' +
            grade +
            ' 档，满档 4">' +
            [1, 2, 3, 4].map((i) => "<i" + (i <= grade ? ' class="on"' : "") + "></i>").join("") +
            '<small aria-hidden="true">' +
            grade +
            '/4</small></span><span class="qp-anchor">' +
            esc(c.anchors[grade]) +
            "</span>" +
            arrow +
            '</summary><ol class="qp-ladder" start="0">' +
            c.anchors
              .map(
                (anchor, i) =>
                  "<li" +
                  (grade === i ? ' class="current"' : "") +
                  "><strong>" +
                  i +
                  " 档</strong>" +
                  esc(anchor) +
                  "</li>",
              )
              .join("") +
            "</ol>" +
            (key === "G" ? '<p class="qp-method">提及差和名次差，取较高档。</p>' : "") +
            "</details>"
          )
        })
        .join("") +
      '<p class="qp-method">各项按 0–4 档加权，折算为 100 分。</p></div>'
  return '<div class="qp-detail">' + dial + detail + "</div>" + trial
}
/** Shared projection: user-authored text is escaped; only numeric prices, published evidence and labels render. */
export function quoteLineParts(s: Sheet) {
  const max = Math.max(1, ...s.rows.map((r) => r.high))
  const occurrences = new Map<string, number>()
  return s.rows.map((r, i) => {
    // The public sheet deliberately carries no internal row ids. Keep equal questions distinct.
    const ordinal = occurrences.get(r.question) ?? 0
    occurrences.set(r.question, ordinal + 1)
    const key = ordinal + ":" + r.question
    const detail = judgment(r)
    const money =
      '<span class="qp-cash"><span class="qp-symbol">¥</span>' +
      n(r.low) +
      (r.low === r.high ? "" : '<span class="qp-dash">–</span>' + n(r.high)) +
      "</span>"
    const width = (v: number) => ((v / max) * 100).toFixed(2) + "%"
    const band =
      '<span class="qp-band" aria-hidden="true"><i style="width:' +
      width(r.high) +
      '"></i><b style="width:' +
      width(r.low) +
      '"></b></span>'
    const line =
      '<span class="qp-index" aria-hidden="true">' +
      String(i + 1).padStart(2, "0") +
      '</span><span class="qp-q">' +
      esc(r.question) +
      "</span>" +
      fingerprint(r) +
      '<span class="qp-amt">' +
      (r.pilot ? '<span class="qp-kind">试点价</span>' : "") +
      '<span class="qp-figure">' +
      money +
      band +
      "</span></span>"
    const summary = detail ? line + arrow + '<span class="qp-visually-hidden">评分依据</span>' : line
    return { key, summary, detail }
  })
}
export function sheetRows(s: Sheet) {
  if (!s.rows.length) return '<div class="qp-zero">暂无报价</div>'
  return (
    '<div class="qp-cap"><span>疑问句</span><span>' +
    basisLabel(s.basis) +
    "</span></div>" +
    quoteLineParts(s)
      .map(({ summary, detail }) =>
        detail
          ? '<details class="qp-row" name="qp-question"><summary>' +
            summary +
            '</summary><div class="qp-evidence">' +
            detail +
            "</div></details>"
          : '<div class="qp-row"><div class="qp-static">' + summary + "</div></div>",
      )
      .join("")
  )
}
export function customerBriefHtml(s: QuoteSnapshot, today?: string, basis: PriceBasis = "solo") {
  const sheet = priceSheet(s, basis, today)
  return (
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; base-uri &#39;none&#39;; form-action &#39;none&#39;"><title>' +
    esc(sheet.brand) +
    " · 疑问句报价</title><style>html{min-height:100%;background:#f1f5fc}body{margin:0;padding:clamp(12px,5vw,64px) clamp(8px,3vw,32px)}@media print{html{background:white}body{padding:0}}" +
    SHEET_CSS +
    '</style></head><body><main class="qp-shell"><div class="qp-paper"><header class="qp-head">' +
    brandMark(sheet) +
    "</header>" +
    sheetRows(sheet) +
    "</div></main></body></html>"
  )
}
export function customerPriceCsv(s: QuoteSnapshot, basis: PriceBasis = "solo") {
  const sheet = priceSheet(s, basis),
    cell = (v: string) => '"' + (/^[\s]*[=+@\-\t\r]/.test(v) ? "'" : "") + v.replace(/"/g, '""') + '"'
  return (
    "\ufeff" +
    [
      ["疑问句", basisLabel(basis)],
      ...sheet.rows.map((r) => [
        r.question,
        (r.pilot ? "试点价 " : "") + "¥" + n(r.low) + (r.high === r.low ? "" : "–" + n(r.high)),
      ]),
    ]
      .map((row) => row.map(cell).join(","))
      .join("\r\n") +
    "\r\n"
  )
}
