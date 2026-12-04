import "server-only"
import sharp from "sharp"
import { createArticleMediaAsset, readArticleMediaAssetBuffer, MAX_INPUT_BYTES, type StoredArticleMediaAsset } from "@/lib/article-media/assets"
import { imageTextAsset, listImageTextAssets } from "@/lib/image-text/assets"
import { getWorkspaceKnowledgeImport, readKnowledgeImportFile, type StoredKnowledgeImportRecord } from "@/lib/knowledge-import/store"
import { materialCatalog, PublicSiteError } from "@/lib/premium-public/sites"
import type { SourceVersion } from "@/lib/premium-public/types"
import { visibleSitePages } from "@/components/premium-site/site-content"
import { associateSiteImageAssets, listClientArticleImageAssets, listClientSiteImageAssets, type SiteImageAssetSource } from "./images"
import { sourcesStillApproved } from "./store"
import type { BuilderView } from "./builder-types"
import type { SiteImage, SiteLayout, SiteScope } from "./types"

export type AutomaticImageCandidate = {
  key: string
  originalName: string
  description: string
  labels?: string
  kind?: string
  width: number
  height: number
  generated?: boolean
  sourceRefs: SourceVersion[]
}
type ImageTarget = { target: string; label: string }
type ImageMatch = ImageTarget & { candidate: AutomaticImageCandidate }
export type AutomaticImagePlan = {
  selected: ImageMatch[]
  unchanged: ImageTarget[]
  missing: (ImageTarget & { reason: string })[]
}
export type AutomaticSiteImagesResult = {
  view: BuilderView
  selected: (ImageTarget & { image: SiteImage; sourceName: string })[]
  unchanged: ImageTarget[]
  missing: AutomaticImagePlan["missing"]
  available: number
  credits: 0
  message: string
}

const excludedContent = /内部|保密|不对外|勿公开|身份证|合同|财务|报价单|海报|图文|信息图|宣传单|截图|证书|许可证|效果图|示意图|占位|样例|ai生成|aigc|confidential|private|internal|poster|infographic|screenshot|mockup|placeholder/i
const logoWords = /logo|标志|标识|商标|企业标/i
const roleWords = {
  hero: /主图|首图|全景|门头|厂区|园区|工厂|厂房|车间|生产线|企业形象|hero|banner|factory|workshop|headquarters/i,
  products: /产品|设备|机器|机械|机床|仪器|零件|组件|材料|样品|型号|工艺|检测|安装|服务现场|product|equipment|machine|sample/i,
  cases: /案例|项目|交付|客户现场|工程现场|施工|现场|项目成果|case|project|construction/i,
  about: /团队|公司|企业|办公室|总部|厂房|工厂|车间|园区|合影|环境|team|office|company|factory|workshop/i,
} as const
type PhotoRole = keyof typeof roleWords
const stopWords = new Set(["产品", "服务", "公司", "企业", "客户", "官网", "介绍", "展示", "图片", "详情", "合作", "内容", "了解", "提供", "相关", "项目"])

function terms(value: string): Set<string> {
  const result = new Set<string>()
  for (const term of value.toLowerCase().slice(0, 1000).match(/[a-z0-9]{3,}|[\u3400-\u9fff]{2,}/g) ?? []) {
    if (/^[a-z0-9]/.test(term)) result.add(term)
    else for (let at = 0; at < term.length - 1; at += 1) {
      const pair = term.slice(at, at + 2)
      if (!stopWords.has(pair)) result.add(pair)
    }
  }
  return result
}

function overlap(left: string, right: string) {
  const available = terms(right)
  return [...terms(left)].filter(term => available.has(term)).length
}

function usable(candidate: AutomaticImageCandidate) {
  return !candidate.generated && candidate.width >= 64 && candidate.height >= 64
    && !excludedContent.test(candidate.originalName + " " + candidate.description)
}

function roleScore(candidate: AutomaticImageCandidate, role: PhotoRole): number {
  const name = candidate.originalName.replace(/\.[^.]+$/, "")
  const context = candidate.description
  let score = roleWords[role].test(name) ? 70 : roleWords[role].test(context) ? 45 : 0
  const matchingKind = role === "products" ? ["product", "service"] : role === "cases" ? ["case"] : role === "about" ? ["identity"] : []
  if (candidate.kind && matchingKind.includes(candidate.kind)) score += 30
  return score
}

/** Filename and reviewed-source keywords select only existing pictures; no pixels or company facts are invented. */
export function selectAutomaticSiteImages(layout: SiteLayout, candidates: AutomaticImageCandidate[]): AutomaticImagePlan {
  const plan: AutomaticImagePlan = { selected: [], unchanged: [], missing: [] }
  const pool = [...new Map(candidates.filter(usable).map(candidate => [candidate.key, candidate])).values()]
  const usage = new Map<string, number>()
  const choose = (target: string, label: string, current: SiteImage | undefined, role: "logo" | PhotoRole | "context", context: string) => {
    if (current) { plan.unchanged.push({ target, label }); return }
    const ranked = pool.flatMap(candidate => {
      const name = candidate.originalName.replace(/\.[^.]+$/, "")
      const description = name + " " + candidate.description
      const isLogo = logoWords.test(name + " " + (candidate.labels || ""))
      const ratio = candidate.width / candidate.height
      let score = 0
      if (role === "logo") {
        if (!isLogo || ratio < .25 || ratio > 8) return []
        score = logoWords.test(name) ? 110 : 80
      } else {
        if (isLogo || candidate.width < 240 || candidate.height < 160 || ratio < .55 || ratio > 4) return []
        const relevance = overlap(context, description)
        if (role === "context") {
          if (relevance < 2) return []
          score = relevance * 5
        } else {
          score = roleScore(candidate, role)
          if (role === "hero" && !score) score = Math.max(roleScore(candidate, "products"), roleScore(candidate, "cases"), roleScore(candidate, "about")) * .7
          if (!score && role !== "cases" && relevance >= 2) score = 30
          if (!score) return []
          score += Math.min(35, relevance * 5)
        }
        if (ratio >= 1.2 && ratio <= 2.2) score += 12
      }
      score -= (usage.get(candidate.key) ?? 0) * 8
      return [{ candidate, score }]
    }).sort((left, right) => right.score - left.score || left.candidate.key.localeCompare(right.candidate.key))
    const match = ranked[0]?.candidate
    if (match) {
      plan.selected.push({ target, label, candidate: match })
      usage.set(match.key, (usage.get(match.key) ?? 0) + 1)
    } else plan.missing.push({ target, label, reason: role === "logo" ? "未找到明确标注的企业 Logo，保留文字标识。" : "暂无适合此处的企业原图，保留文字展示。" })
  }
  choose("logo", "企业 Logo", layout.images?.logo, "logo", "")
  choose("hero", "首页主图", layout.images?.hero, "hero", layout.intro)
  for (const [slot, label] of [["products", "产品与服务配图"], ["cases", "客户案例配图"], ["about", "企业介绍配图"]] as const) {
    if (layout.nav.some(item => item.key === slot && item.visible)) choose(slot, label, layout.images?.[slot], slot, layout[slot])
  }
  for (const page of visibleSitePages(layout)) {
    const role = page.kind === "case" ? "cases" : page.kind === "about" ? "about" : !page.kind || page.kind === "service" ? "products" : "context"
    choose(`page:${page.slug}`, `“${page.title}”封面`, page.image, role, page.title + " " + page.description)
  }
  return plan
}

type CandidateCatalog = {
  candidates: AutomaticImageCandidate[]
  assets: Map<string, StoredArticleMediaAsset>
  files: Map<string, { record: StoredKnowledgeImportRecord; fileId: string }>
}

async function collectCandidates(scope: SiteScope, view: BuilderView): Promise<CandidateCatalog> {
  const [registered, articleAssets, imageTextAssets, knowledge] = await Promise.all([
    listClientSiteImageAssets(scope), listClientArticleImageAssets(scope), listImageTextAssets(scope.ownerUserId, scope.clientId), materialCatalog(scope),
  ])
  const currentSources = new Map(view.sources.map(source => [source.assetId, source]))
  const allowedSources = new Map((view.draft?.sources ?? []).filter(ref => currentSources.get(ref.assetId)?.version === ref.version).map(ref => [ref.assetId, ref]))
  const assets = new Map<string, StoredArticleMediaAsset>()
  const candidates = new Map<string, AutomaticImageCandidate>()
  const files: CandidateCatalog["files"] = new Map()
  const addAsset = (asset: StoredArticleMediaAsset, sourceRefs: SourceVersion[]) => {
    if (!sourcesStillApproved(sourceRefs, allowedSources) || /^(?:iti_|vpi_)/.test(asset.batchId || "")) return
    const prior = candidates.get(asset.id)
    if (prior && !prior.sourceRefs.length) return
    assets.set(asset.id, asset)
    candidates.set(asset.id, { key: asset.id, originalName: asset.originalName, description: "", width: asset.width, height: asset.height, sourceRefs })
  }
  for (const entry of registered) addAsset(entry.asset, entry.sourceRefs)
  const registeredIds = new Set(registered.map(entry => entry.asset.id))
  // Registered source restrictions win over the canonical media row. Imported KB files are never reclassified as source-free uploads.
  const imported = (asset: StoredArticleMediaAsset) => /^sitekb_/.test(asset.batchId || "")
  for (const asset of articleAssets) if (asset.clientId === scope.clientId && !registeredIds.has(asset.id) && !imported(asset)) addAsset(asset, [])
  const imageTextOwned = await Promise.all(imageTextAssets.map(asset => imageTextAsset(scope.ownerUserId, scope.clientId, asset.id).catch(() => null)))
  for (const asset of imageTextOwned) if (asset && !registeredIds.has(asset.id) && !imported(asset)) addAsset(asset, [])

  const sourceFiles = (knowledge?.kb.assets ?? []).filter(asset => allowedSources.has(asset.id) && asset.importJobId && asset.sourceFileName)
  const records = new Map<string, StoredKnowledgeImportRecord | null>()
  for (const source of sourceFiles) {
    if (!records.has(source.importJobId!)) records.set(source.importJobId!, await getWorkspaceKnowledgeImport(source.importJobId!, scope.ownerUserId, scope.clientId))
    const record = records.get(source.importJobId!)
    if (!record) continue
    const matches = record.files.filter(file => file.name === source.sourceFileName && /\.(?:jpe?g|png|webp)$/i.test(file.name))
    if (matches.length !== 1 || matches[0].sizeBytes > MAX_INPUT_BYTES) continue
    const file = matches[0], key = `kb:${record.id}:${file.id}`, ref = allowedSources.get(source.id)!
    const description = [source.title, ...source.tags, source.content].join(" ")
    const previous = candidates.get(key)
    if (previous) {
      previous.description += " " + description
      previous.labels += " " + [source.title, ...source.tags].join(" ")
      previous.sourceRefs.push(ref)
      continue
    }
    try {
      const original = await readKnowledgeImportFile(record, file.id)
      if (!original || original.buffer.length > MAX_INPUT_BYTES) continue
      const metadata = await sharp(original.buffer, { limitInputPixels: 40_000_000 }).metadata()
      if (!metadata.width || !metadata.height || !["jpeg", "png", "webp"].includes(metadata.format || "")) continue
      const rotated = [5, 6, 7, 8].includes(metadata.orientation || 0)
      candidates.set(key, { key, originalName: file.name, description, labels: [source.title, ...source.tags].join(" "), kind: source.kind,
        width: rotated ? metadata.height : metadata.width, height: rotated ? metadata.width : metadata.height, sourceRefs: [ref] })
      files.set(key, { record, fileId: file.id })
    } catch { /* An unavailable original stays a missing image; other current-client sources still qualify. */ }
  }
  return { candidates: [...candidates.values()].filter(usable), assets, files }
}

/** Fills empty slots and saves only a draft; publication and credits are unaffected. */
export async function applyAutomaticSiteImages(scope: SiteScope, input: { version: number }): Promise<AutomaticSiteImagesResult> {
  if (!Number.isSafeInteger(input.version) || input.version < 1) throw new PublicSiteError(400, "请先保存网站草稿，再匹配图片。")
  const { getBuilderView, editSiteDraft } = await import("./builder")
  const view = await getBuilderView(scope)
  if (!view.draft || view.draft.version !== input.version) throw new PublicSiteError(409, "草稿已更新，请刷新后再匹配图片。")
  if (view.jobs.some(job => job.status === "generating")) throw new PublicSiteError(409, "网站正在生成，请完成后再匹配图片。")
  const catalog = await collectCandidates(scope, view)
  const plan = selectAutomaticSiteImages(view.draft.layout, catalog.candidates)
  const layout: SiteLayout = { ...view.draft.layout, images: { ...view.draft.layout.images }, pages: view.draft.layout.pages?.map(page => ({ ...page })) }
  const selected: AutomaticSiteImagesResult["selected"] = [], missing = [...plan.missing]
  const resolved = new Map<string, StoredArticleMediaAsset | null>()
  const associations = new Map<string, SiteImageAssetSource>()
  for (const match of plan.selected) {
    const candidate = match.candidate
    if (!resolved.has(candidate.key)) {
      try {
        let asset = catalog.assets.get(candidate.key)
        if (asset) await readArticleMediaAssetBuffer(asset)
        else {
          const source = catalog.files.get(candidate.key)
          const original = source && await readKnowledgeImportFile(source.record, source.fileId)
          if (original) asset = await createArticleMediaAsset({ ownerUserId: scope.ownerUserId, clientId: scope.clientId,
            batchId: `sitekb_${source!.record.id}`, originalName: candidate.originalName, buffer: original.buffer })
        }
        resolved.set(candidate.key, asset ?? null)
      } catch { resolved.set(candidate.key, null) }
    }
    const asset = resolved.get(candidate.key)
    if (!asset) { missing.push({ target: match.target, label: match.label, reason: "图片原文件暂不可用，保留文字展示。" }); continue }
    const image: SiteImage = { assetId: asset.id, alt: candidate.originalName.replace(/\.[^.]+$/, "").trim().slice(0, 160) || match.label }
    const prior = associations.get(asset.id)
    if (!prior || (prior.sourceRefs.length && !candidate.sourceRefs.length)) associations.set(asset.id, { asset, sourceRefs: candidate.sourceRefs })
    if (match.target.startsWith("page:")) layout.pages!.find(page => page.slug === match.target.slice(5))!.image = image
    else layout.images![match.target as keyof NonNullable<SiteLayout["images"]>] = image
    selected.push({ target: match.target, label: match.label, image, sourceName: candidate.originalName })
  }
  let nextView = view
  if (selected.length) {
    await associateSiteImageAssets(scope, [...associations.values()])
    nextView = await editSiteDraft(scope, { action: "builderEdit", version: input.version, layout })
  }
  const message = selected.length ? `已补充 ${selected.length} 处图片并保存草稿。${missing.length ? `另有 ${missing.length} 处暂无合适素材，保留文字展示。` : ""}`
    : missing.length ? "暂无更多合适的企业原图，现有图片已保留，缺图处继续显示文字。" : "现有图片均已保留，无需补充。"
  return { view: nextView, selected, unchanged: plan.unchanged, missing, available: catalog.candidates.length, credits: 0, message }
}
