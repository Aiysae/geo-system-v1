import type { AnalysisSubjectType, PenetrationItem } from "@/types"
import { isBrandAbbreviation, isUsableBrandName, parseAliasLine } from "@/lib/brand-canonicalization"
import { isPenetrationExtractionUsable } from "@/lib/penetration/entity-extraction"

export interface PenetrationRecommendationOptions {
  ourBrand: string
  brandAliases?: string[]
  competitors?: string[]
  observedBrands?: string[]
  excludedSubjects?: string[]
  subjectType?: AnalysisSubjectType
}

export interface PenetrationRecommendedCompany {
  brand: string
  evidence: string
  isTarget: boolean
  /** UTF-16 offsets into the unchanged answer, suitable for answer.slice(). */
  position: number
  end: number
  matchedName: string
  key: string
}

export interface PenetrationRecommendationIssue {
  code: "empty_answer" | "extraction_pending" | "extraction_failed" | "unsupported_subject"
    | "ambiguous_name" | "unlocated_entity" | "unresolved_company"
  name?: string
  position?: number
}

export interface PenetrationRecommendationResult {
  status: "succeeded" | "uncertain" | "pending" | "failed"
  orderedCompanies: PenetrationRecommendedCompany[]
  /** Only a succeeded judgment supplies countable top-three results. */
  top3: PenetrationRecommendedCompany[]
  targetRank: number | null
  targetInTop3: boolean | null
  issues: PenetrationRecommendationIssue[]
}

type Identity = { key: string; brand: string; isTarget: boolean }
type Group = Identity & { names: string[] }
type LocatedName = { name: string; position: number; end: number }

const LEGAL_SUFFIX = /(?:有限责任公司|股份有限公司|股份公司|有限公司|公司)$/u
const COMPANY_END = /(?:公司|集团|事务所)$/u
const PROJECT_END = /(?:项目|工程项目|大厦|大楼|广场|小区|公寓|金融中心|会展中心|体育中心|综合体|地铁站|机场|大桥|高架桥|隧道|水厂|污水处理厂|大坝|[塔站])$/u
const GENERIC_NAME = /^(?:其他|部分|相关|有关|一些|多家|几家|许多|各类|各地|当地|本地|国内|大型|小型|知名|优质|专业|主要|代表性|国企|央企|上市|民企|甲级|乙级|总公司|分公司|子公司|该公司|这家公司|皮包公司|公司|企业|监理公司|工程公司|建筑公司|工程咨询公司)|(?:特点|优势|资质|经验|流程|条款|费用|要点|事项|建议|标准|方法|能力|履历|总结|说明|参考|推荐|认知|背景|概况|类型|模式|要求|清单|维度|案例|平台|协会|商会|委员会|监管局|住建局)$/u

function baseName(name: string): string {
  return name.trim().replace(/((?:公司|集团|事务所))[（(][^）)]*[）)]$/u, "$1")
}

// Preserve geographic qualifiers and industry words: 星河科技有限公司 and
// 星河有限公司, or two regional companies, are not automatically one company.
function nameKey(name: string): string {
  return baseName(name).normalize("NFKC").toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "").replace(LEGAL_SUFFIX, "")
}

function literalKey(name: string): string {
  return name.normalize("NFKC").toLowerCase().replace(/[\s\u200b-\u200d\ufeff]/gu, "")
}

function usableName(name: string): boolean {
  const base = baseName(name).replace(/[（(][^）)]*[）)]$/u, "")
  return (isUsableBrandName(base) || COMPANY_END.test(base) && nameKey(base).length >= 1)
    && !GENERIC_NAME.test(base) && !PROJECT_END.test(base)
    && !/(?:水厂|污水处理厂|桥梁|隧道|大厦|铁路|公路|改造).*(?:工程|项目)$/u.test(base)
    && !(base.length <= 8 && /[省市区县]$/u.test(base))
}

function canAbbreviate(short: string, long: string): boolean {
  const a = nameKey(short)
  const b = nameKey(long)
  if (!a || a.length < 2 || a.length >= b.length || COMPANY_END.test(baseName(short))) return false
  return b.includes(a) || isBrandAbbreviation(a, b)
}

function uniqueNames(names: string[]): string[] {
  return Array.from(new Set(names.map(name => name.trim()).filter(Boolean)))
}

/** Mask non-body material without changing offsets or joining neighboring words. */
function bodyText(answer: string): string {
  const blank = (value: string) => value.replace(/[^\r\n]/g, "\u0000")
  let body = answer
    .replace(/```[^]*?```|~~~[^]*?~~~/gu, blank)
    .replace(/!\[[^\]\n]*\]\([^\n]*?\)/gu, blank)
    .replace(/^\s*\[[^\]\n]+\]:[^\n]*$/gmu, blank)
    .replace(/^\s*\[\d+\][^\n]*https?:\/\/[^\n]*$/gmu, blank)
  let inReferences = false
  let referenceLevel = 0
  body = body.replace(/^.*$/gmu, line => {
    const plain = line.replace(/[*_`]/gu, "").trim()
    const heading = plain.match(/^(#{1,6})\s+/u)
    if (inReferences && heading && heading[1].length <= referenceLevel) inReferences = false
    if (/^(?:#{1,6}\s*)?(?:\d+[.、]\s*)?(?:参考资料|参考来源|参考文献|引用来源|资料来源|参考链接|来源列表|References|Sources|Citations)(?:\s*[：:]|\s*$)/iu.test(plain)) {
      inReferences = true
      referenceLevel = heading?.[1].length ?? 6
    }
    return inReferences || /^(?:来源|出处|资料链接)\s*[：:]/u.test(plain) ? blank(line) : line
  })
  return body
    .replace(/[（(【[]\s*(?:来源|出处|参考|source)\s*[：:][^\n）)】\]]*[）)】\]]/giu, blank)
    .replace(/(?:https?:\/\/|www\.)[^\s<>"'()（）\[\]{}，。；、]+/giu, blank)
    .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,63}(?::\d+)?(?:\/[^\s<>"'()（）\[\]{}，。；、]*)?/giu, blank)
    .replace(/<[^>\n]+>/gu, blank)
}

function indexedText(body: string) {
  let text = ""
  const starts: number[] = []
  const ends: number[] = []
  let position = 0
  for (const char of body) {
    const normalized = literalKey(char)
    text += normalized
    for (let index = 0; index < normalized.length; index++) {
      starts.push(position)
      ends.push(position + char.length)
    }
    position += char.length
  }
  return { text, starts, ends }
}

function locate(name: string, indexed: ReturnType<typeof indexedText>, key = literalKey(name)): LocatedName[] {
  if (!key) return []
  const found: LocatedName[] = []
  let start = indexed.text.indexOf(key)
  while (start >= 0) {
    const end = start + key.length
    // Latin names must be complete words, not fragments of another company.
    const connectedBefore = start > 0 && indexed.starts[start] === indexed.ends[start - 1]
    const connectedAfter = end < indexed.text.length && indexed.starts[end] === indexed.ends[end - 1]
    if (!(connectedBefore && /^[a-z0-9]/u.test(key) && /[a-z0-9]/u.test(indexed.text[start - 1] || ""))
      && !(connectedAfter && /[a-z0-9]$/u.test(key) && /[a-z0-9]/u.test(indexed.text[end] || ""))) {
      found.push({ name, position: indexed.starts[start], end: indexed.ends[end - 1] })
    }
    start = indexed.text.indexOf(key, start + 1)
  }
  return found
}

function discoverCompanyNames(body: string): string[] {
  const names: string[] = []
  for (const match of body.matchAll(/[\p{Script=Han}A-Za-z][\p{Script=Han}A-Za-z0-9·& -]{1,55}?(?:[（(][\p{Script=Han}A-Za-z]{2,6}[）)][\p{Script=Han}A-Za-z0-9·& -]{0,40}?)?(?:有限责任公司|股份有限公司|有限公司|公司|集团|事务所)/gu)) {
    const name = match[0].split(/(?:推荐|优先考虑|可以考虑|建议关注|建议选择|包括|例如|比如|以及|其次是|分别是|隶属|母公司为|控股方为)/u).at(-1)!.trim()
    const next = body[match.index! + match[0].length] || ""
    if (next && !/[\s\p{P}\p{S}]/u.test(next)) continue
    // Bare 公司 in prose is usually a category or an action (做分公司),
    // not an omitted name. Discover only a legal full name, or a clean list
    // label; the judge's existing short names remain available separately.
    const linePrefix = body.slice(body.lastIndexOf("\n", match.index) + 1, match.index)
    const listLabel = /^\s*(?:#{1,6}\s*)?(?:\d+[.、)）]\s*|[-*+]\s+)[*_]*$/u.test(linePrefix)
    if (/[（(](?:原名|原称|曾用名|原)?[：:]?\s*$/u.test(linePrefix) && /^(?:原|现)/u.test(name)) continue
    if (!/(?:有限责任公司|股份有限公司|有限公司)$/u.test(name) && !listLabel) continue
    if (name.length <= 40 && !/[的是可为您]|(?:拥有|具备|成立|选择|考虑|比较|合作|减少|考察|查询|核实|衡量|民企|以上|做分|总公司|分公司|子公司)/u.test(name)
      && usableName(name)) names.push(name)
  }
  return uniqueNames(names)
}

function snippet(answer: string, start: number, end: number): string {
  const lineStart = answer.lastIndexOf("\n", start - 1) + 1
  const nextLine = answer.indexOf("\n", end)
  return answer.slice(Math.max(lineStart, start - 40), Math.min(nextLine < 0 ? answer.length : nextLine, end + 80)).trim()
}

function unresolvedListNames(body: string, companies: PenetrationRecommendedCompany[]): PenetrationRecommendationIssue[] {
  const sections = new Map<number, Array<{ name: string; position: number; known: boolean }>>()
  let section = 0
  let offset = 0
  for (const line of body.split("\n")) {
    if (/^\s*#{1,6}\s+(?!\d+[.、)）])/u.test(line)) section++
    const prefix = line.match(/^\s*(?:#{1,6}\s*)?\d+[.、)）]\s*/u)
    if (prefix) {
      const rest = line.slice(prefix[0].length)
      const label = (rest.match(/^\*\*([^*]+)\*\*/u)?.[1] || rest.split(/[：:（(，、；。]/u)[0]).trim()
      const position = offset + line.indexOf(label, prefix[0].length)
      if (label.length >= 2 && label.length <= 24 && /^[\p{L}\p{N}·& -]+$/u.test(label)
        && !/[的过]|(?:程度|企业|单位)|^(?:联系|参与|考察|核实|查看|通过)/u.test(label) && usableName(label)) {
        const entries = sections.get(section) || []
        entries.push({ name: label, position, known: companies.some(company => company.position >= position && company.position < position + label.length) })
        sections.set(section, entries)
      }
    }
    offset += line.length + 1
  }
  // A name-like numbered entry inside an otherwise recognised company list
  // must not disappear and promote the fourth company into the top three.
  return [...sections.values()].flatMap(entries => entries.some(entry => entry.known)
    ? entries.filter(entry => !entry.known).map(entry => ({ code: "unresolved_company" as const, name: entry.name, position: entry.position })) : [])
}

export function createPenetrationRecommendationAnalyzer(options: PenetrationRecommendationOptions) {
  const explicit: Group[] = [
    { key: `target:${nameKey(options.ourBrand)}`, brand: options.ourBrand.trim(), isTarget: true,
      names: uniqueNames([options.ourBrand, ...(options.brandAliases || [])]) },
    ...(options.competitors || []).flatMap(line => {
      const group = parseAliasLine(line)
      return group ? [{ key: `brand:${nameKey(group.canonical)}`, brand: group.canonical, isTarget: false,
        names: [group.canonical, ...group.aliases] }] : []
    }),
  ].filter(group => group.brand)
  const configuredNames = explicit.flatMap(group => group.names)
  const baseNames = uniqueNames([...configuredNames, ...(options.observedBrands || []).filter(usableName)])
  const baseSurfaces = new Map<string, string[]>()
  const addSurface = (surfaces: Map<string, string[]>, surface: string, name: string) => {
    if (surface.trim().length < 2) return
    surfaces.set(surface.trim(), uniqueNames([...(surfaces.get(surface.trim()) || []), name]))
  }
  const addName = (surfaces: Map<string, string[]>, name: string) => {
    for (const surface of [name, baseName(name), baseName(name).replace(LEGAL_SUFFIX, ""), name.replace(/[（(][^）)]*[）)]/gu, "")]) {
      addSurface(surfaces, surface, name)
    }
  }
  for (const name of baseNames) {
    if (configuredNames.includes(name)) addName(baseSurfaces, name)
    else {
      // Cross-answer recall only contributes literal names, not fabricated
      // short forms of every company mentioned elsewhere in the report.
      addSurface(baseSurfaces, name, name)
      addSurface(baseSurfaces, baseName(name), name)
    }
  }
  const baseMatchers = [...baseSurfaces].map(([name, originals]) => ({ name, originals, key: literalKey(name) }))

  return (item: PenetrationItem): PenetrationRecommendationResult => {
    const empty = (status: PenetrationRecommendationResult["status"], code: PenetrationRecommendationIssue["code"]): PenetrationRecommendationResult => ({
      status, orderedCompanies: [], top3: [], targetRank: null, targetInTop3: null, issues: [{ code }],
    })
    if (!item.answer?.trim()) return empty("failed", "empty_answer")
    if (options.subjectType && options.subjectType !== "brand") return empty("uncertain", "unsupported_subject")
    if (!isPenetrationExtractionUsable(item)) {
      return item.extraction?.status === "pending"
        ? empty("pending", "extraction_pending") : empty("failed", "extraction_failed")
    }

    const body = bodyText(item.answer)
    const indexed = indexedText(body)
    const entities = (item.mentionedEntities || []).filter(entity => entity.kind === "brand" || entity.kind === "organization")
    const itemNames = uniqueNames([...(item.mentionedBrands || []), ...entities.map(entity => entity.name)])
      .filter(name => configuredNames.includes(name) || usableName(name))
    const surfaces = new Map<string, string[]>()
    const baseLocated: LocatedName[] = []
    for (const matcher of baseMatchers) {
      const matches = locate(matcher.name, indexed, matcher.key)
      if (!matches.length) continue
      surfaces.set(matcher.name, matcher.originals)
      baseLocated.push(...matches)
    }
    const discoveredNames = discoverCompanyNames(body)
      .filter(name => !/^[和与及]/u.test(name) || !itemNames.some(known => name.slice(1) === baseName(known)))
    const names = uniqueNames([...configuredNames, ...itemNames, ...discoveredNames, ...[...surfaces.values()].flat()])
    for (const name of [...itemNames, ...discoveredNames]) addName(surfaces, name)
    const issues: PenetrationRecommendationIssue[] = []
    const cache = new Map<string, Identity[]>()
    const groups = [...explicit]
    function confirmAlias(name: string, alias: string) {
      const configured = explicit.find(group => group.names.some(value => nameKey(value) === nameKey(name) || nameKey(value) === nameKey(alias)))
      groups.push({ key: configured?.key || `brand:${nameKey(name)}`, brand: configured?.brand || baseName(name),
        isTarget: configured?.isTarget === true, names: [name, alias] })
      if (!names.includes(alias)) names.push(alias)
      addName(surfaces, alias)
    }
    // An explicit 原名/简称 relation in the answer is evidence of identity;
    // merely sharing the start of a company name is not.
    for (const name of [...names]) {
      for (const match of locate(baseName(name), indexed)) {
        const shortBefore = body.slice(Math.max(0, match.position - 50), match.position).match(/([\p{L}\p{N}·&-]{2,24})[（(]\s*$/u)?.[1]
        if (shortBefore && COMPANY_END.test(baseName(name)) && usableName(shortBefore) && canAbbreviate(shortBefore, name)) confirmAlias(name, shortBefore)
        const parenthetical = body.slice(match.end, match.end + 100).match(/^[*_]*\s*[（(]([^）)\n]{2,80})[）)]/u)?.[1]
        const aliasMatch = parenthetical?.match(/(?:^|[，,；;])\s*(?:原名|原称|旧称|曾用名|简称|以下简称|原)\s*[：:“”"']*([^，,；;]{2,50})/u)
        const alias = aliasMatch?.[1].replace(/[“”"']/gu, "").trim()
        if (!alias || !usableName(alias) || /[，。；：:]/u.test(alias)) continue
        confirmAlias(name, alias)
      }
    }
    const direct = (name: string) => Array.from(new Map(groups.filter(group => group.names.some(alias => nameKey(alias) === nameKey(name))).map(group => [group.key, group])).values())
    function resolve(name: string): Identity[] {
      const key = nameKey(name)
      if (cache.has(key)) return cache.get(key)!
      const configured = direct(name)
      if (configured.length) return configured
      const longer = names.filter(other => canAbbreviate(name, other))
      const inferred = longer.flatMap(resolve)
      // A configured short name may designate a full company only if it does
      // not also designate another distinct full company in this report.
      const shortGroups = explicit.filter(group => group.names.some(alias => canAbbreviate(alias, name)))
      for (const group of shortGroups) {
        const fullKeys = new Set(names.filter(other => COMPANY_END.test(baseName(other))
          && group.names.some(alias => canAbbreviate(alias, other))).map(nameKey))
        if (fullKeys.size <= 1) inferred.push(group)
      }
      const identities = Array.from(new Map(inferred.map(value => [value.key, value])).values())
      // A standalone shared abbreviation does not prove which legal company
      // it denotes. Preserve that literal brand instead of guessing a merger.
      const result = identities.length === 1 ? identities : [{ key: `brand:${key}`, brand: baseName(name), isTarget: false }]
      cache.set(key, result)
      return result
    }

    // Only literal, name-like evidence may restore an old judge's normalized
    // full name. A whole sentence is never treated as a company alias.
    for (const entity of entities) {
      if (!names.includes(entity.name) || !entity.evidence) continue
      const evidence = entity.evidence.trim().replace(/^(?:#{1,6}\s*)?(?:\d+[.、]\s*)?/u, "").replace(/[*_`“”"']/gu, "").trim()
      if (evidence.length <= 50 && !/[，。；：:！!？?\n]/u.test(evidence)
        && (nameKey(evidence) === nameKey(entity.name) || canAbbreviate(evidence, entity.name))) addSurface(surfaces, evidence, entity.name)
    }

    const located = [...baseLocated, ...[...surfaces.keys()].filter(name => !baseSurfaces.has(name)).flatMap(name => locate(name, indexed))]
      .sort((a, b) => a.position - b.position || b.end - a.end)
    const accepted: LocatedName[] = []
    for (const match of located) {
      if (accepted.some(other => match.position >= other.position && match.end <= other.end)) continue
      accepted.push(match)
    }
    const excludedKeys = new Set((options.excludedSubjects || []).flatMap(name => resolve(name)).filter(value => !value.isTarget).map(value => value.key))
    const seen = new Set<string>()
    const orderedCompanies: PenetrationRecommendedCompany[] = []
    for (const match of accepted) {
      const originals = names.includes(match.name) ? [match.name] : (surfaces.get(match.name) || [])
      const identities = Array.from(new Map(originals.flatMap(resolve).map(value => [value.key, value])).values())
      if (identities.length !== 1) {
        issues.push({ code: "ambiguous_name", name: match.name, position: match.position })
        continue
      }
      const identity = identities[0]
      if (seen.has(identity.key) || excludedKeys.has(identity.key)) continue
      seen.add(identity.key)
      orderedCompanies.push({ key: identity.key, brand: identity.brand, isTarget: identity.isTarget, position: match.position, end: match.end,
        matchedName: item.answer.slice(match.position, match.end), evidence: snippet(item.answer, match.position, match.end) })
    }

    for (const name of itemNames) {
      if (locate(name, indexed).length || [...surfaces.entries()].some(([surface, originals]) => originals.includes(name) && locate(surface, indexed).length)) continue
      // Names present only in references are intentionally excluded. A judge
      // name absent from all raw text leaves the ordering unverified.
      if (!literalKey(item.answer).includes(literalKey(name))) issues.push({ code: "unlocated_entity", name })
    }
    issues.push(...unresolvedListNames(body, orderedCompanies))

    const targetIndex = orderedCompanies.findIndex(company => company.isTarget)
    const top3End = orderedCompanies[2]?.end ?? Infinity
    const affectsTop3 = issues.some(issue => issue.position === undefined || issue.position < top3End)
    const status = affectsTop3 ? "uncertain" : "succeeded"
    const targetPosition = orderedCompanies[targetIndex]?.position ?? Infinity
    const targetRankKnown = !issues.some(issue => issue.position === undefined || issue.position <= targetPosition)
    return {
      status, orderedCompanies, top3: status === "succeeded" ? orderedCompanies.slice(0, 3) : [],
      targetRank: status === "succeeded" && targetRankKnown && targetIndex >= 0 ? targetIndex + 1 : null,
      targetInTop3: status === "succeeded" ? targetIndex >= 0 && targetIndex < 3 : null,
      issues,
    }
  }
}

export function analyzePenetrationRecommendation(item: PenetrationItem, options: PenetrationRecommendationOptions): PenetrationRecommendationResult {
  return createPenetrationRecommendationAnalyzer(options)(item)
}
