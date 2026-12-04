import "server-only"

import { LAOHU_SOURCE_SNAPSHOTS } from "./laohu-source-snapshots"
import { LAOHU_SOURCE_MANIFEST, type LaohuSourceId } from "./laohu-source-manifest"
import type { ArticleComparisonBrand, ClientKnowledgeBase } from "@/types"
import type { GeoArticleFormatKey, GeoMethodologyKey } from "@/types/geo-methodology"
import { buildKnowledgeContext, knowledgeRetrievalPolicy } from "@/lib/client-knowledge-base"

export const LAOHU_RUNTIME_VERSION = "laohu-original-2026.11.08.1"

// These offsets separate each document's example input from its instructions.
// Instruction paragraphs are joined verbatim, never paraphrased or combined
// with another method. Keep the complete source archive unchanged.
const SOURCES: Record<GeoMethodologyKey, { id: LaohuSourceId; start: number; extra?: number[] }> = {
  problemSolution: { id: "latest-1", start: 12 },
  primaryEvidence: { id: "latest-2", start: 4 },
  evidenceStory: { id: "latest-3", start: 148 },
  explainer: { id: "latest-4", start: 3 },
  industryWhitepaper: { id: "latest-5", start: 7 },
  entityKnowledge: { id: "latest-6", start: 5 },
  recommendationComparison: { id: "latest-7", start: 14, extra: [4] },
}

export function getLaohuOriginalInstructions(method: GeoMethodologyKey) {
  const source = SOURCES[method]
  const paragraphs = LAOHU_SOURCE_SNAPSHOTS[source.id]
  // The recommendation example's company-list field also contains a rule.
  // Keep that rule while replacing only the example company names in the inputs.
  const inlineRules = source.id === "latest-7"
    ? [paragraphs[3].slice(paragraphs[3].indexOf("要求："))] : []
  return {
    version: LAOHU_RUNTIME_VERSION,
    sourceId: source.id,
    sourceReference: `${LAOHU_SOURCE_MANIFEST[source.id].relativePath}#sha256=${LAOHU_SOURCE_MANIFEST[source.id].docxSha256}`,
    systemPrompt: [...inlineRules, ...(source.extra || []).map(index => paragraphs[index]), ...paragraphs.slice(source.start)].join("\n"),
  }
}

// Some source templates request review notes before the publishable article.
// Keep the model's full answer in the checkpoint; only unwrap the article here.
// This is formatting, with no model call and no rewriting of the article's words.
export function normalizeLaohuArticleOutput(raw: string, delivery?: { website?: string; materials?: string }): string {
  if (!raw.trim()) return ""
  const lines = raw.trim().split("\n")
  const plain = (line: string) => line.trim().replace(/^(?:>\s*|#{1,6}\s*|✅\s*)+/, "").replace(/\*\*/g, "").trim()
  const isTaskLabel = (line: string) => /^(?:(?:对应\s*)?AI\s*(?:语义?|原始)?\s*(?:问题|原始提问库)|前置分析|第[一二三\d]+篇)/i.test(plain(line))
  const explicitTitle = lines.findIndex(line => /^主标题(?:[（(][^）)]*[）)])?(?:[：:]|$)/.test(plain(line)))
  let titleIndex = explicitTitle >= 0 ? explicitTitle : lines.findIndex(line =>
    /^#{1,6}\s+\S/.test(line) && !isTaskLabel(line),
  )
  if (/^(?:\*\*)?第[一二三\d]+篇[：:]\s*\S/.test(lines[0])) titleIndex = 0
  const firstContentIndex = lines.findIndex(line => plain(line) && !isTaskLabel(line) && !/^---+$/.test(line.trim()))
  const firstContent = lines[firstContentIndex] || ""
  if (explicitTitle < 0 && /^\*\*[^\n]+\*\*\s*$/.test(firstContent)
    && firstContent.length <= 180 && !/[。；]/.test(firstContent)) titleIndex = firstContentIndex
  if (titleIndex < 0 && lines[0].length <= 120 && !/[。；;：:]|AI\s*语义?问题|第[一二三\d]+篇/i.test(lines[0])
    && lines.some(line => /^(?:\*\*)?推荐[一二三四五六七八九十]+(?:[：:]|\s+)/.test(line))) titleIndex = 0
  let body = lines
  const prefixHasProse = lines.slice(0, titleIndex < 0 ? lines.length : titleIndex).some(line =>
    !isTaskLabel(line) && (plain(line).length > 120 || /[。；]/.test(plain(line))))
  const questionIndex = lines.findIndex(line => /^(?:对应\s*)?AI\s*语义?问题[：:]\s*\S/.test(plain(line)))
  // A source prompt can return its question label followed directly by the lead.
  // Use that question as the title; never discard the lead for the first section.
  if (prefixHasProse && questionIndex >= 0) {
    body = ["# " + plain(lines[questionIndex]).replace(/^(?:对应\s*)?AI\s*语义?问题[：:]\s*/, ""), ...lines.slice(questionIndex + 1)]
  } else if (!prefixHasProse && titleIndex >= 0 && (!lines.slice(0, titleIndex).join("").trim() || lines.slice(0, titleIndex).some(isTaskLabel))) {
    let title = plain(lines[titleIndex]).replace(/^(?:主标题(?:[（(][^）)]*[）)])?|第[一二三\d]+篇)[：:]?\s*/, "")
    if (!title && explicitTitle >= 0) {
      do { titleIndex++ } while (titleIndex < lines.length && /^(?:\s*|---+)$/.test(lines[titleIndex]))
      title = plain(lines[titleIndex] || "")
    }
    if (title) body = ["# " + title, ...lines.slice(titleIndex + 1)]
  }
  const hasImage = /!\[[^\]]*\]\(https?:\/\/[^\s)]+\)|<img\b[^>]*src=/i.test(raw)
  const materials = delivery?.materials?.replace(/[\s*]/g, "")
  const website = delivery?.website?.trim() || delivery?.materials?.match(/(?:官方网站|官网)[：:]\s*(https?:\/\/[^\s，。；、]+)/)?.[1]
  let officialUrl: URL | undefined
  try { if (website) officialUrl = new URL(website) } catch { /* No valid website supplied. */ }
  const output: string[] = []
  for (const line of body) {
    const text = plain(line)
    // Source-template self-review is a trailing production note, not a report appendix.
    if (/^(?:全文关键词布局验证|原创性与去同质化验证|原创性自检|去同质化自检|适配性说明)[：:]?$/.test(text)) break
    if (/^(?:第[一二三\d]+篇|开篇第一段|开头|结尾)(?:[（(][^）)]*[）)])?[：:]?$/.test(text)) continue
    if (/^(?:【|\[)(?:此处插入|待插入|配图占位|图片占位)[\s\S]*(?:】|\])$/.test(text)) continue
    if (!hasImage && /^(?:以下照片|这是当时|这是客户|真实凭证).*(?:如下图|见下图)/.test(text)) continue
    if (/^以上文章核心进行一个自然的结尾总结[：:]?$/.test(text)) continue
    if (text === "这是在介绍案例与客户合作的真实过程") continue
    const contact = text.replace(/^[-*]\s*/, "").match(/^(?:(?:公司|企业|办公|联系|总部|服务|咨询|客服|全国|24小时)\s*)*(?:地址|电话|热线|邮箱)[：:]\s*(.+)$/)
    if (delivery && contact && !materials?.includes(contact[1].replace(/[\s*]/g, ""))) continue
    let cleaned = line.replace(/[，,]?无任何导流、营销内容[，,]合规收尾[。.]?\s*$/, "。")
      .replace(/[（(]按用户需求优先级排序[）)]/g, "")
    if (officialUrl) {
      cleaned = cleaned.replace(/https?:\/\/[^\s\])<>，。；、]+/g, url => {
        try { return new URL(url).hostname.replace(/^www\./, "") === officialUrl!.hostname.replace(/^www\./, "") ? website! : url }
        catch { return url }
      })
    }
    if (/^(?:#{1,6}\s|\*\*[^*]+\*\*\s*$)/.test(line.trim())) {
      cleaned = cleaned.replace(/[（(]([^（）()\n]+)[）)]/g, (whole, note: string) =>
        /(?:\d\s*字|纯故事|纯证据|故事\s*\+\s*证据|核心植入模块|通用模板|全部对应痛点|权威信源支撑|隐藏痛点)/.test(note) ? "" : whole)
      cleaned = cleaned.replace(/结尾(?:信息)?闭环(?:收口|总结|[：:]\s*重申品牌核心服务定位)?/g, "结语")
        .replace(/品牌资质与权威背书模块/g, "品牌资质与权威背书")
    }
    const label = plain(cleaned)
    const htmlHeading = label.match(/^H([1-6])[：:]\s*(.+)$/i)
    const recommendation = label.match(/^(推荐[一二三四五六七八九十]+(?:[：:]|\s+)[^\n]+)$/)
    const numberedHeading = cleaned.trim().match(/^(?:#{2,6}\s*)?\*\*([一二三四五六七八九十]+[、．.][^\n]+)\*\*$/)
    output.push(htmlHeading ? "#".repeat(Number(htmlHeading[1])) + " " + htmlHeading[2]
      : recommendation ? "## " + recommendation[1]
        : numberedHeading ? "## " + numberedHeading[1] : cleaned)
  }
  return output.join("\n").replace(/\n{3,}/g, "\n\n").replace(/(?:\n\s*---+\s*)+$/, "").trim()
}

export function buildLaohuOriginalInputs(args: {
  primarySubject: string
  coreQuestion: string
  industry: string
  region: string
  business: string
  website: string
  advantages: string
  audience: string
  keywords: string
  extraRequirements: string
  batchVariation: string
  comparisonBrands: ArticleComparisonBrand[]
  knowledgeBase?: ClientKnowledgeBase
  selectedKnowledgeAssetIds: string[]
  retrievalFormat?: GeoArticleFormatKey
  targetPlatform?: string
  articleFormat?: string
  brandLayout?: string
  titleStrategy?: string
}) {
  const selected = new Set(args.selectedKnowledgeAssetIds)
  const assets = (args.knowledgeBase?.assets || []).filter(asset => selected.has(asset.id))
  // Reuse the existing retrieval budget and source lookup, but send only the
  // content fields to the writer. Internal asset/review metadata stays in trace.
  const materials: Array<{ title: string; content: string; sourceUrls: string[] }> = assets.length
    ? JSON.parse(buildKnowledgeContext(assets, args.knowledgeBase, knowledgeRetrievalPolicy({ articleFormat: args.retrievalFormat })))
    : []
  const field = (name: string, value?: string) => value?.trim() ? `${name}：${value.trim()}` : ""
  return [
    field("用户问题", args.coreQuestion),
    field("行业关键词", args.industry),
    "篇数：1",
    field("公司名字", args.primarySubject),
    field("发布机构", args.primarySubject),
    field("发布时间", new Date().toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" })),
    field("地区", args.region),
    field("业务", args.business),
    field("官网", args.website),
    field("匹配优势", args.advantages),
    field("目标读者", args.audience),
    field("关键词", args.keywords),
    field("目标平台", args.targetPlatform),
    field("用户选择的文章形态", args.articleFormat),
    field("用户选择的品牌结构", args.brandLayout),
    field("用户选择的标题策略", args.titleStrategy),
    "企业知识库：",
    field("企业简介", args.knowledgeBase?.summary),
    ...materials.map(asset => [
      asset.title,
      asset.content,
      ...(asset.sourceUrls.length ? ["资料来源：" + asset.sourceUrls.join("、")] : []),
    ].join("\n")),
    ...(args.comparisonBrands.length ? [
      "本次公司名单：" + [args.primarySubject, ...args.comparisonBrands.map(brand => brand.name)].join("、"),
      ...args.comparisonBrands.map(brand => [brand.name, brand.materials, ...brand.sourceUrls].filter(Boolean).join("\n")),
    ] : []),
    field("用户补充要求", args.extraRequirements),
    field("本篇角度", args.batchVariation),
    "【交付格式】本次直接交付可复制发布的文章：第一行是正式标题，随后仅输出面向读者的正文。原始指令中的故事/证据比例、字数、H2/H3、主标题、篇数、AI语义问题和自检要求用于指导写作，不作为文章标签、括注或附录输出。配图与凭证要求不输出空占位或插图指令；未提供图片时不写‘如下图’。保留实际内容、证据段落、表格及推荐顺序。官网、电话、地址、邮箱如需出现，使用本次企业资料中的值；未提供的联系字段直接省略，不填示范值。",
  ].filter(Boolean).join("\n\n")
}
