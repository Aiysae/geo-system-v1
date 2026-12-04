import type {
  AnalysisSubjectType,
  IndustryShareItem,
  ModelKey,
  PenetrationAggregated,
  PenetrationByModel,
  PenetrationQuestionBrand,
  PenetrationQuestionCategory,
  PenetrationQuestionIntentHint,
  PenetrationQuestionStat,
  PenetrationRecommendationSample,
  PerModelRate,
} from "@/types"
import {
  collectObservedSubjects,
  createSubjectResolver,
  isSameSubject,
} from "@/lib/subject-canonicalization"
import {
  buildPenetrationQuestionSamples,
  buildPenetrationSampleQuality,
  computePenetrationSourceDiversity,
} from "@/lib/penetration/sample-design"
import { isPenetrationExtractionUsable } from "@/lib/penetration/entity-extraction"
import { distinctPenetrationQuestions } from "@/lib/penetration/user-location"
import { createPenetrationRecommendationAnalyzer } from "@/lib/penetration/recommendation"
import { summarizeRecommendations } from "@/lib/penetration/recommendation-summary"

// 宽松匹配：把空格/大小写差异都抹掉后，任一方包含另一方即视为同一品牌
// 例：用户填 "势途"、模型返回 "势途GEO" / "势途 GEO" → 都识别为我方
export function isSameBrand(a: string, b: string): boolean {
  return isSameSubject(a, b, "brand")
}

type RateAccumulator = {
  mentions: number
  total: number
}

type PenetrationAggregateOptions = {
  plannedQuestions?: string[]
  questionIntents?: PenetrationQuestionIntentHint[]
  plannedSlots?: number
  modelCount?: number
  /**
   * Names that are not competitors (a government platform, say): left out of
   * every ranking and listed apart. Our own brand is never left out.
   */
  excludedSubjects?: string[]
}

function questionKey(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ")
}

function meanRate(values: Iterable<RateAccumulator>): number {
  const rates = Array.from(values)
    .filter(value => value.total > 0)
    .map(value => value.mentions / value.total)
  return rates.length > 0
    ? rates.reduce((sum, value) => sum + value, 0) / rates.length
    : 0
}

// Leading brands carry a per-model breakdown; the long tail does not need one.
const PER_MODEL_SHARE_LIMIT = 10
// Brands kept per question: the leaders a page lists, plus ours wherever it ranks.
const QUESTION_BRAND_LIMIT = 20

/** Brands with the same count share a rank (1, 2, 2, 4); the next count skips. */
export function sharedRank(counts: number[], count: number): number {
  return counts.filter(value => value > count).length + 1
}

type QuestionAccumulator = {
  question: string
  answers: number
  recognised: number
  ourMentions: number
  perModel: Map<ModelKey, { mentions: number; total: number }>
  brands: Map<string, { displayName: string; count: number; perModel: Partial<Record<ModelKey, number>> }>
}

function questionStat(entry: QuestionAccumulator, targetName: string): PenetrationQuestionStat {
  // Our count is the answers that mention us, the figure behind our rate, so
  // the rank and the rate never disagree.
  const ranked: Array<{ name: string; count: number; isTarget: boolean; perModel: Partial<Record<ModelKey, number>> }> = [
    ...Array.from(entry.brands.values()).map(brand => ({
      name: brand.displayName,
      count: brand.count,
      isTarget: false,
      perModel: brand.perModel,
    })),
    ...(entry.ourMentions > 0
      ? [{
          name: targetName,
          count: entry.ourMentions,
          isTarget: true,
          perModel: Object.fromEntries(Array.from(entry.perModel).map(([model, value]) => [model, value.mentions])),
        }]
      : []),
  ].sort((a, b) => b.count - a.count || Number(b.isTarget) - Number(a.isTarget))
  const counts = ranked.map(item => item.count)
  const brands = ranked
    .map((item, index): PenetrationQuestionBrand & { index: number } => ({
      brand: item.name,
      count: item.count,
      penetrationRate: item.isTarget
        ? (entry.answers ? item.count / entry.answers : 0)
        : (entry.recognised ? item.count / entry.recognised : 0),
      rank: sharedRank(counts, item.count),
      ...(item.isTarget ? { isTarget: true } : {}),
      ...(index < PER_MODEL_SHARE_LIMIT || item.isTarget ? { perModel: item.perModel } : {}),
      index,
    }))
    .filter(item => item.index < QUESTION_BRAND_LIMIT || item.isTarget)
    .map(({ index: _index, ...item }) => item)
  return {
    question: entry.question,
    answers: entry.answers,
    recognised: entry.recognised,
    ourMentions: entry.ourMentions,
    ourRate: entry.answers ? entry.ourMentions / entry.answers : 0,
    ourRanking: entry.ourMentions > 0 ? sharedRank(counts, entry.ourMentions) : null,
    brandCount: ranked.length,
    perModel: Array.from(entry.perModel).map(([model, value]) => ({ model, ...value })),
    brands,
  }
}

/**
 * Names the judge recognised somewhere in the run that appear verbatim in this
 * answer. An LLM reading a long list sometimes drops a name it found in other
 * answers; the literal text settles it. Longer names are matched first and
 * blanked out, so 江南工程管理 cannot also count inside 江苏江南工程管理.
 */
function literalBrandMentions(answer: string, namesLongestFirst: string[]): string[] {
  let text = answer
  const found: string[] = []
  for (const name of namesLongestFirst) {
    if (!text.includes(name)) continue
    found.push(name)
    text = text.split(name).join("\u0000")
  }
  return found
}

function representativeQuestions(byModel: PenetrationByModel): string[] {
  const candidates = Object.values(byModel)
    .map(items => (items || []).filter(item => item.answer?.trim()).map(item => item.question))
    .sort((left, right) => right.length - left.length)
  return candidates[0] || []
}

export function aggregatePenetration(
  byModel: PenetrationByModel,
  ourBrand: string,
  brandAliases: string[] = [],
  competitors: string[] = [],
  subjectType: AnalysisSubjectType = "brand",
  options: PenetrationAggregateOptions = {},
): PenetrationAggregated {
  const observedBrands = collectObservedSubjects(byModel, subjectType)
  const resolver = createSubjectResolver({
    subjectType,
    ourBrand,
    brandAliases,
    competitors,
    observedBrands,
  })
  const brandCount = new Map<string, {
    displayName: string
    count: number
    perModel: Partial<Record<ModelKey, number>>
  }>()
  const recognisedSlotsByModel: Partial<Record<ModelKey, number>> = {}
  const perModelRate: PerModelRate[] = []
  let ourMentions = 0
  let totalSlots = 0
  let shareSlots = 0
  // Only names seen in two or more answers: enough to be real, few enough to scan.
  const observedFrequency = new Map<string, number>()
  for (const name of resolver.observedNames) observedFrequency.set(name, 0)
  for (const items of Object.values(byModel)) {
    for (const item of items || []) {
      for (const name of item.mentionedBrands || []) {
        const trimmed = name.trim()
        if (observedFrequency.has(trimmed)) observedFrequency.set(trimmed, (observedFrequency.get(trimmed) ?? 0) + 1)
      }
    }
  }
  const literalNames = subjectType !== "brand" ? [] : [...observedFrequency.entries()]
    .filter(([name, count]) => count >= 2 && name.length >= 4)
    .map(([name]) => name)
    .sort((a, b) => b.length - a.length)
  const checkRecommendation = subjectType === "brand"
    ? createPenetrationRecommendationAnalyzer({
        ourBrand, brandAliases, competitors, subjectType,
        observedBrands, excludedSubjects: options.excludedSubjects,
      })
    : undefined
  const recommendationSamples: PenetrationRecommendationSample[] = []
  const recommendationsByQuestion = new Map<string, PenetrationRecommendationSample[]>()
  const exactQuestionRates = new Map<string, RateAccumulator>()
  const questionEntries = new Map<string, QuestionAccumulator>()
  // Matched through the resolver, so every variant of an excluded name goes too.
  const excludedKeys = new Set(
    (options.excludedSubjects || [])
      .map(name => resolver.canonicalize(name))
      .filter((brand): brand is NonNullable<typeof brand> => Boolean(brand && !brand.isTarget))
      .map(brand => brand.key),
  )
  const excludedCount = new Map<string, { displayName: string; count: number }>()
  const intentRates = new Map<string, RateAccumulator>()
  const intentCategories = new Map<string, PenetrationQuestionCategory>()

  const mentionedByAnyModel = new Set<string>()
  const allQuestions = new Set<string>()
  const observedQuestions = Array.from(new Set(
    Object.values(byModel)
      .flatMap(items => (items || []).filter(item => item.answer?.trim()).map(item => item.question)),
  ))
  const questionSamples = buildPenetrationQuestionSamples(
    observedQuestions,
    options.questionIntents,
  )
  const sampleByQuestion = new Map(
    questionSamples.map(sample => [questionKey(sample.question), sample]),
  )

  function recordRate(
    rates: Map<string, RateAccumulator>,
    key: string,
    hit: boolean,
  ) {
    const current = rates.get(key) || { mentions: 0, total: 0 }
    current.total += 1
    if (hit) current.mentions += 1
    rates.set(key, current)
  }

  for (const [model, items] of Object.entries(byModel)) {
    if (!items) continue
    let modelMentions = 0
    let validModelSlots = 0
    for (const [itemIndex, it] of items.entries()) {
      // API 失败、熔断和空回复不属于有效模型回答，不能稀释渗透率。
      if (!it.answer?.trim()) continue
      allQuestions.add(it.question)
      totalSlots++
      validModelSlots++
      const extractionUsable = isPenetrationExtractionUsable(it)
      // Our own brand already has its literal check in hitOur; the recall only
      // fills in competitors.
      const recognisedBrands = extractionUsable
        ? resolver.canonicalizeList([
            ...it.mentionedBrands,
            ...literalBrandMentions(it.answer, literalNames)
              .filter(name => resolver.canonicalize(name)?.isTarget !== true),
          ])
        : []
      const canonicalBrands = excludedKeys.size
        ? recognisedBrands.filter(brand => {
            if (!excludedKeys.has(brand.key)) return true
            const entry = excludedCount.get(brand.key) ?? { displayName: brand.display, count: 0 }
            entry.count += 1
            excludedCount.set(brand.key, entry)
            return false
          })
        : recognisedBrands
      if (extractionUsable) {
        shareSlots++
        recognisedSlotsByModel[model as ModelKey] = (recognisedSlotsByModel[model as ModelKey] ?? 0) + 1
      }

      // hitOur=true 是直接命中；裁判从原文抽取并校验过的简称/别名也可命中全称。
      // 这样能修复“排行榜识别到我方品牌，但提及率仍为 0%”的不一致。
      const hitOurInThisSlot = it.hitOur === true || canonicalBrands.some(b => b.isTarget)
      const sample = sampleByQuestion.get(questionKey(it.question))
        || buildPenetrationQuestionSamples([it.question])[0]
      const exactKey = questionKey(it.question)
      if (checkRecommendation) {
        const reading = checkRecommendation(it)
        // Historical records can disagree about a name. A confirmed top-three
        // hit must also be a mention in the primary metric for this answer.
        const needsReview = !hitOurInThisSlot && reading.targetInTop3 === true
        const record: PenetrationRecommendationSample = {
          model: model as ModelKey, itemIndex, question: it.question,
          status: needsReview ? "uncertain" : reading.status,
          targetRank: needsReview ? null : reading.targetRank,
          top3: needsReview ? [] : reading.top3.map(({ key, brand, evidence, isTarget }) => ({ key, brand, evidence, isTarget })),
        }
        recommendationSamples.push(record)
        const group = recommendationsByQuestion.get(exactKey)
        if (group) group.push(record)
        else recommendationsByQuestion.set(exactKey, [record])
      }
      recordRate(exactQuestionRates, exactKey, hitOurInThisSlot)
      const questionEntry = questionEntries.get(exactKey) ?? {
        question: it.question.trim(),
        answers: 0,
        recognised: 0,
        ourMentions: 0,
        perModel: new Map(),
        brands: new Map(),
      }
      questionEntries.set(exactKey, questionEntry)
      questionEntry.answers++
      if (extractionUsable) questionEntry.recognised++
      const questionModel = questionEntry.perModel.get(model as ModelKey) ?? { mentions: 0, total: 0 }
      questionModel.total++
      if (hitOurInThisSlot) {
        questionModel.mentions++
        questionEntry.ourMentions++
      }
      questionEntry.perModel.set(model as ModelKey, questionModel)
      for (const brand of canonicalBrands) {
        // Ours is counted from the answers that mention us, above.
        if (brand.isTarget) continue
        const entry = questionEntry.brands.get(brand.key)
          ?? { displayName: brand.display, count: 0, perModel: {} }
        entry.count += 1
        entry.perModel[model as ModelKey] = (entry.perModel[model as ModelKey] ?? 0) + 1
        questionEntry.brands.set(brand.key, entry)
      }
      if (sample) {
        recordRate(intentRates, sample.intentId, hitOurInThisSlot)
        intentCategories.set(sample.intentId, sample.category)
      }
      if (hitOurInThisSlot) {
        ourMentions++
        modelMentions++
        mentionedByAnyModel.add(it.question)
      }

      // 累计 brandCount：同一主体的简称、英文名、组合名合并到同一个 canonical key；
      // 同一 slot 内若同时出现 "势途" + "势途GEO" 只算 1 次。
      for (const brand of canonicalBrands) {
        const entry = brandCount.get(brand.key)
          ?? { displayName: brand.display, count: 0, perModel: {} }
        entry.count += 1
        entry.perModel[model as ModelKey] = (entry.perModel[model as ModelKey] ?? 0) + 1
        brandCount.set(brand.key, entry)
      }
    }
    perModelRate.push({
      model: model as ModelKey,
      total: validModelSlots,
      mentions: modelMentions,
      rate: validModelSlots ? modelMentions / validModelSlots : 0,
    })
  }

  const totalMentionsAll = Array.from(brandCount.values()).reduce((s, v) => s + v.count, 0)
  const industryShare: IndustryShareItem[] = Array.from(brandCount.values())
    .sort((a, b) => b.count - a.count)
    .map((v, index): IndustryShareItem => ({
      brand: v.displayName,
      count: v.count,
      ratio: totalMentionsAll ? v.count / totalMentionsAll : 0,
      penetrationRate: shareSlots ? v.count / shareSlots : 0,
      ...(index < PER_MODEL_SHARE_LIMIT
        ? {
            perModel: Object.fromEntries(
              (Object.entries(recognisedSlotsByModel) as Array<[ModelKey, number]>)
                .map(([model, total]) => [model, { mentions: v.perModel[model] ?? 0, total }]),
            ),
          }
        : {}),
    }))

  const rankingIdx = industryShare.findIndex(s => resolver.canonicalize(s.brand)?.isTarget)
  // A tie shares the rank: level with two brands at third, we are third, not fifth.
  const ourRanking = rankingIdx >= 0
    ? sharedRank(industryShare.map(item => item.count), industryShare[rankingIdx].count)
    : null
  const targetName = rankingIdx >= 0 ? industryShare[rankingIdx].brand : ourBrand.trim()
  // In the order asked, so the panel lists questions as the user wrote them.
  const askedOrder = new Map(representativeQuestions(byModel).map((question, index) => [questionKey(question), index]))
  const questionStats = Array.from(questionEntries)
    .sort(([left], [right]) => (askedOrder.get(left) ?? Infinity) - (askedOrder.get(right) ?? Infinity))
    .map(([key, entry]) => ({
      ...questionStat(entry, targetName),
      ...(checkRecommendation ? { recommendation: summarizeRecommendations(recommendationsByQuestion.get(key) ?? []) } : {}),
    }))

  const missedQuestions = Array.from(allQuestions).filter(q => !mentionedByAnyModel.has(q))

  const topCompetitors = industryShare
    .filter(s => !resolver.canonicalize(s.brand)?.isTarget)
    .slice(0, 3)
    .map(s => s.brand)

  const categoryIntentRates = new Map<PenetrationQuestionCategory, RateAccumulator[]>()
  for (const [intentId, rate] of intentRates) {
    const category = intentCategories.get(intentId)
    if (!category) continue
    const values = categoryIntentRates.get(category) || []
    values.push(rate)
    categoryIntentRates.set(category, values)
  }
  const categoryRates = Array.from(categoryIntentRates.values()).map(rates => ({
    mentions: meanRate(rates),
    total: 1,
  }))
  // Repeated samples of one question are not extra questions.
  const plannedQuestions = options.plannedQuestions
    ? distinctPenetrationQuestions(options.plannedQuestions)
    : representativeQuestions(byModel)
  const modelCount = Math.max(
    0,
    Math.floor(options.modelCount ?? Object.keys(byModel).length),
  )
  const plannedSlots = Math.max(0, Math.floor(options.plannedSlots ?? totalSlots))
  const sourceDiversity = computePenetrationSourceDiversity(byModel)
  const sampleQuality = buildPenetrationSampleQuality(plannedQuestions, {
    modelCount,
    plannedSlots,
    completedSlots: totalSlots,
    sourceDiversity,
    questionIntents: options.questionIntents,
  })

  const institutionCount = new Map<string, { displayName: string; count: number }>()
  if (subjectType === "person") {
    for (const items of Object.values(byModel)) {
      for (const item of items || []) {
        if (!item.answer?.trim()) continue
        if (!isPenetrationExtractionUsable(item)) continue
        const seen = new Set<string>()
        for (const entity of item.mentionedEntities || []) {
          if (entity.kind !== "organization") continue
          const displayName = entity.name.trim()
          const key = displayName.toLowerCase().replace(/[\s　]+/gu, "")
          if (!key || seen.has(key)) continue
          seen.add(key)
          const current = institutionCount.get(key)
          if (current) current.count += 1
          else institutionCount.set(key, { displayName, count: 1 })
        }
      }
    }
  }
  const excludedShare = Array.from(excludedCount.values())
    .map(value => ({
      brand: value.displayName,
      count: value.count,
      ratio: 0,
      penetrationRate: shareSlots ? value.count / shareSlots : 0,
    }))
    .sort((left, right) => right.count - left.count)

  const institutionMentions = Array.from(institutionCount.values())
    .reduce((sum, value) => sum + value.count, 0)
  const institutionShare = Array.from(institutionCount.values())
    .map(value => ({
      brand: value.displayName,
      count: value.count,
      ratio: institutionMentions ? value.count / institutionMentions : 0,
      penetrationRate: shareSlots ? value.count / shareSlots : 0,
    }))
    .sort((left, right) => right.count - left.count)

  return {
    penetrationRate: totalSlots ? ourMentions / totalSlots : 0,
    ...(checkRecommendation ? { recommendation: {
      ...summarizeRecommendations(recommendationSamples), samples: recommendationSamples,
    } } : {}),
    ourMentions,
    totalSlots,
    plannedSlots,
    completionRate: sampleQuality.completionRate,
    questionLevelRate: meanRate(exactQuestionRates.values()),
    intentBalancedRate: meanRate(intentRates.values()),
    categoryBalancedRate: meanRate(categoryRates),
    sampleQuality,
    industryShare,
    institutionShare: subjectType === "person" ? institutionShare : undefined,
    shareSlots,
    ourRanking,
    perModelRate,
    missedQuestions,
    topCompetitors,
    questionStats,
    ...(options.excludedSubjects?.length ? { excludedShare } : {}),
  }
}

// 强健的 LLM JSON 清洗器：剥离 markdown 代码块、首尾空格、前后说明性文字，
// 再尝试 JSON.parse。专门为"大模型即使被要求输出 JSON 仍偶尔包 ```json ... ``` "这类
// 失真返回值设计。失败时返回 null（由上层决定如何报错并展示原始文本）。
export function sanitizeLlmJson(raw: string): string {
  let s = (raw ?? "").trim()
  // 1) 剥离所有 markdown 代码块标记（兼容 ```json / ```JSON / ``` 出现在任意位置）
  s = s.replace(/```json\s*/gi, "").replace(/```/g, "")
  // 2) 去掉 /* */ 块注释（大模型偶尔会自作主张加注释；故意不剥离 // 行注释，
  //    以免误伤字符串里的 URL，如 "logo": "//cdn.x.com/a.png"）
  s = s.replace(/\/\*[\s\S]*?\*\//g, "")
  return s.trim()
}

export function parseJsonLoose(raw: string): unknown {
  const s = sanitizeLlmJson(raw)

  // 优先尝试直接 parse（清洗后已可能是完整 JSON）
  try {
    return JSON.parse(s)
  } catch {
    /* 继续 */
  }

  // 退而求其次：兼容对象 {…} 与数组 […] 两种形态，取最外层的 first..last
  const candidates: Array<{ open: string; close: string }> = [
    { open: "{", close: "}" },
    { open: "[", close: "]" },
  ]
  for (const { open, close } of candidates) {
    const first = s.indexOf(open)
    const last = s.lastIndexOf(close)
    if (first < 0 || last <= first) continue
    const sliced = s.slice(first, last + 1)
    try {
      return JSON.parse(sliced)
    } catch {
      /* 继续 */
    }
    // 兜底 1：去掉对象/数组中的尾逗号（"foo",} 或 "foo",]）
    try {
      return JSON.parse(sliced.replace(/,(\s*[}\]])/g, "$1"))
    } catch {
      /* 继续 */
    }
    // 兜底 2：单引号 → 双引号
    try {
      return JSON.parse(sliced.replace(/'/g, '"').replace(/,(\s*[}\]])/g, "$1"))
    } catch {
      /* fallthrough */
    }
  }

  return null
}

// 严格版：解析失败时只返回结构化错误，不把模型原文透传到前端或日志。
export function parseJsonStrict<T = unknown>(raw: string, contextLabel = "LLM"): T {
  const parsed = parseJsonLoose(raw) as T | null
  if (parsed === null || parsed === undefined) {
    throw new Error(
      `${contextLabel} 返回内容无法解析为 JSON（已剥离 markdown 代码块后仍失败）。`
    )
  }
  return parsed
}
