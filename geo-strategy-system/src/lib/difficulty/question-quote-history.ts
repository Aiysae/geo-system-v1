import { createHash } from "node:crypto"
import { belongsToKnowledgeSubject } from "@/lib/client-knowledge-base"
import { isCompletePenetrationItem } from "@/lib/penetration/slot-policy"
import { cityKey, geographyGaps } from "./quote-gates"
import { goalGap, goalReady, type Baseline, type Draft, type Fact, type QuoteResult } from "./question-quote"
import type { Client, PenetrationHistoryRecord } from "@/types"

export const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex")
const dayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})
export const cnDay = (date: string | number = Date.now()) => dayFormat.format(new Date(date))
const exactSet = (v: string[]) => [...new Set(v)].sort()
const same = (a: string[], b: string[]) => JSON.stringify(exactSet(a)) === JSON.stringify(exactSet(b))

/** Only actual reviewed, in-scope materials appear in the evidence picker. */
export function quoteFacts(client: Partial<Client>, now = Date.now()): Fact[] {
  const kb = client.knowledgeBase
  const brand = client.ourBrand?.trim() || client.name?.trim()
  if (!kb || !brand || ![brand, ...(client.brandAliases || [])].includes(kb.subjectName)) return []
  const sources = new Map(kb.sources.map((s) => [s.id, s]))
  const current = (c: (typeof kb.claims)[number]) =>
    (!c.validUntil || Date.parse(c.validUntil) >= now) && (!c.validFrom || Date.parse(c.validFrom) <= now)
  const usable = (c: (typeof kb.claims)[number]) => current(c) && ["reviewed", "verified"].includes(c.status)
  const names = [brand, ...(client.brandAliases || []), kb.subjectName]
  const result: Fact[] = []
  for (const a of kb.assets) {
    if (!["verified", "reviewed"].includes(a.status)) continue
    if (
      kb.claims.some(
        (c) =>
          c.assetId === a.id && (!current(c) || ["expired", "archived", "conflicted"].includes(c.status)),
      )
    )
      continue
    const src = a.sourceUrls[0] || a.sourceFileName
    if (!src) continue
    const owned = a.kind !== "competitor" && belongsToKnowledgeSubject(a, kb)
    result.push({
      id: "asset:" + a.id,
      title: a.title,
      kind: a.kind,
      owned,
      subjectBound:
        owned &&
        (names.includes(a.subjectName || "") ||
          kb.claims.some((c) => c.assetId === a.id && usable(c) && names.includes(c.subjectName))),
      official:
        a.status === "verified" &&
        ["official", "primary"].includes(a.evidenceLevel) &&
        (a.kind !== "credential" ||
          Boolean(a.subjectName) ||
          kb.claims.some(
            (c) =>
              c.assetId === a.id &&
              usable(c) &&
              [brand, ...(client.brandAliases || [])].includes(c.subjectName),
          )),
      source: [src, a.sourceLocator].filter(Boolean).join(" · "),
      excerpt: a.content.slice(0, 320),
      stamp: a.updatedAt,
      validUntil: kb.claims
        .filter(
          (c) =>
            c.assetId === a.id &&
            c.status === "verified" &&
            names.includes(c.subjectName) &&
            usable(c) &&
            c.validUntil,
        )
        .map((c) => cnDay(c.validUntil!))
        .sort()[0],
    })
  }
  for (const c of kb.claims) {
    if (!usable(c)) continue
    const as = c.assetId ? kb.assets.find((a) => a.id === c.assetId) : undefined
    if (c.assetId && (!as || !["reviewed", "verified"].includes(as.status))) continue
    const primary = c.sourceIds.map((k) => sources.get(k)).find((s) => s?.url || s?.fileName)
    if (!primary) continue
    const owned =
      c.kind !== "competitor" &&
      [brand, ...(client.brandAliases || []), kb.subjectName].includes(c.subjectName)
    result.push({
      id: "claim:" + c.id,
      title: c.statement.slice(0, 75),
      kind: c.kind,
      owned,
      subjectBound: owned,
      official: c.status === "verified" && ["official", "primary"].includes(c.evidenceLevel),
      source: primary.url || primary.fileName!,
      excerpt: c.statement.slice(0, 320),
      stamp: c.updatedAt,
      validUntil: c.validUntil ? cnDay(c.validUntil) : undefined,
    })
  }
  return result
}

export function projectBaseline(
  record: PenetrationHistoryRecord,
  client: Pick<Client, "id" | "ourBrand" | "name" | "brandAliases" | "subjectType">,
): Baseline {
  const req = record.request,
    policy = req.quoteSampling,
    models = [...req.activeModels].sort()
  const out: Baseline = {
    id: record.id,
    at: cnDay(record.completedAt || record.createdAt),
    requestLocation: policy?.userLocation || null,
    location: policy?.userLocation
      ? [policy.userLocation.region, policy.userLocation.city].filter(Boolean).join(" / ")
      : "未指定提问者位置",
    models,
    quota: policy?.samplesPerQuestion || 0,
    protocol: "",
    stats: Object.create(null),
  }
  const fail = (reason: string) => ({ ...out, reason })
  if (
    record.clientId !== client.id ||
    req.clientId !== client.id ||
    req.ourBrand !== (client.ourBrand || client.name) ||
    (req.subjectType || "brand") !== client.subjectType ||
    !same(req.brandAliases, client.brandAliases || [])
  )
    return fail("客户主体或别名与检测时不一致，需重新检测。")
  if (!policy || policy.version !== 1)
    return fail("历史批次没有可核验的地区和采样快照；请重新做一次原问全量检测。")
  if (
    record.source !== "job" ||
    record.operation !== "replace" ||
    record.status !== "succeeded" ||
    !record.result ||
    record.result.modelReruns?.length
  )
    return fail("只接受独立完成的全量检测，不混用补跑、回填或未完成批次。")
  if (
    !models.length ||
    !same(req.models, models) ||
    req.skippedModels.length ||
    !Number.isInteger(out.quota) ||
    out.quota < 1 ||
    out.quota > 3
  )
    return fail("缺模型或采样配额不完整。")
  const byModel = record.result.byModel
  const routes = models.map((m) => [
    m,
    exactSet(
      (byModel[m] || []).flatMap((a) =>
        (a.requestAudits || [])
          .filter((x) => x.verified)
          .map((x) => [x.endpointHost, x.model, x.searchMode, x.searchProvider].join("/")),
      ),
    ),
  ])
  if (routes.some((pair) => !pair[1].length)) return fail("无法核验检测模型或联网入口版本。")
  out.protocol = digest([
    client.id,
    client.subjectType,
    req.ourBrand,
    exactSet(req.brandAliases),
    exactSet(req.competitors),
    exactSet(policy.excludedSubjects),
    policy.userLocation?.region || "",
    policy.userLocation?.city || "",
    models,
    out.quota,
    routes,
  ])
  // A successful response ID cannot prove two separate samples. Scope IDs to the actual provider.
  const receiptUses = new Map<string, number>()
  for (const m of models)
    for (const item of byModel[m] || []) {
      const seen = new Set(
        (item.requestAudits || []).flatMap((a) =>
          a.searchLocationReceipt ? [a.modelProvider + ":" + a.searchLocationReceipt.providerRequestId] : [],
        ),
      )
      for (const key of seen) receiptUses.set(key, (receiptUses.get(key) || 0) + 1)
    }
  for (const s of record.result.aggregated.questionStats || []) {
    if (
      !req.questions.includes(s.question) ||
      s.recognised !== s.answers ||
      s.answers !== models.length * out.quota ||
      !same(
        models,
        s.perModel.map((p) => p.model),
      )
    )
      continue
    const samples = models.flatMap((m) => (byModel[m] || []).filter((a) => a.question === s.question))
    if (
      samples.length !== s.answers ||
      samples.some(
        (a) => !a.sampleId || !isCompletePenetrationItem(a) || a.extraction?.status !== "succeeded",
      )
    )
      continue
    if (
      models.some((m) => (byModel[m] || []).filter((a) => a.question === s.question).length !== out.quota) ||
      s.perModel.some((p) => p.total !== out.quota)
    )
      continue
    const ids = samples.map((a) => a.sampleId!)
    if (
      new Set(ids).size !== ids.length ||
      !Number.isInteger(s.ourMentions) ||
      s.ourMentions < 0 ||
      s.ourMentions > s.answers ||
      (s.ourMentions === 0 ? s.ourRanking !== null : !Number.isInteger(s.ourRanking) || s.ourRanking! < 1)
    )
      continue
    const loc = policy.userLocation
    const geoVerified =
      !!(loc?.city || loc?.region) &&
      samples.every((a) => {
        const audits = a.requestAudits || [],
          ids = new Set(a.providerRequestIds || [])
        if (!a.webExecutionVerified || a.webSearchDeclined || a.searchMode !== "native_web" || !audits.length)
          return false
        return audits.every((x) => {
          const receipt = x.searchLocationReceipt
          return (
            x.verified &&
            x.exactQuestionMatch &&
            x.questionSha256 === createHash("sha256").update(s.question).digest("hex") &&
            x.searchMode === "native_web" &&
            x.searchProvider === x.modelProvider &&
            receipt?.via === "native_web_search_tool" &&
            receiptUses.get(x.modelProvider + ":" + receipt.providerRequestId) === 1 &&
            ids.has(receipt.providerRequestId) &&
            (!loc.city || cityKey(receipt.city) === cityKey(loc.city)) &&
            (!loc.region || cityKey(receipt.region) === cityKey(loc.region))
          )
        })
      })
    const ownNames = new Set(
      [req.ourBrand, ...req.brandAliases].map((v) => v.trim().normalize("NFKC").toLowerCase()),
    )
    const competitors = s.brands
      .filter((x) => x.count > 1 && !ownNames.has(x.brand.trim().normalize("NFKC").toLowerCase()))
      .sort((a, b) => b.count - a.count || a.brand.localeCompare(b.brand))
    const cutoffTie = competitors.length > 3 && competitors[2].count === competitors[3].count
    const domainHits: Record<string, number> = Object.create(null)
    for (const sample of samples) {
      const seen = new Set<string>()
      for (const source of sample.searchSources || []) {
        try {
          const u = new URL(source.url)
          if (["https:", "http:"].includes(u.protocol) && u.hostname.includes("."))
            seen.add(u.hostname.toLowerCase().replace(/^www\./, ""))
        } catch {
          /* not a usable citation */
        }
      }
      for (const domain of seen) domainHits[domain] = (domainHits[domain] || 0) + 1
    }
    const requests = samples.map((sample) =>
      sample.webExecutionVerified &&
      !sample.webSearchDeclined &&
      sample.requestAudits?.some(
        (a) =>
          a.verified &&
          a.exactQuestionMatch &&
          a.questionSha256 === createHash("sha256").update(s.question).digest("hex"),
      )
        ? (sample.providerRequestIds || [])
            .filter((v) => v.trim())
            .map((id) => digest([sample.requestAudits![0].modelProvider, id]))
        : [],
    )
    const independent =
      requests.every((v) => v.length) && new Set(requests.flat()).size === requests.flat().length
    out.stats[s.question] = {
      transportRefs: independent ? requests.flat() : [],
      peerLeaders: competitors
        .slice(0, 3)
        .filter((x) => !cutoffTie || x.count > competitors[2].count)
        .map((x) => x.brand),
      domainHits,
      geoVerified,
      geoProviders: geoVerified
        ? exactSet(samples.flatMap((a) => (a.requestAudits || []).map((x) => x.searchProvider)))
        : [],
      geoRefs: geoVerified
        ? exactSet(
            samples.flatMap((a) =>
              (a.requestAudits || []).map((x) =>
                digest([x.modelProvider, x.searchLocationReceipt!.providerRequestId]),
              ),
            ),
          )
        : [],
      answers: s.answers,
      mentions: s.ourMentions,
      rank: s.ourRanking,
      peers: s.brandCount,
      modelRates: Object.fromEntries(s.perModel.map((p) => [p.model, (100 * p.mentions) / p.total])),
      leaders: s.brands.slice(0, 3).map((v) => v.brand),
      ambiguous: s.brandCount > 1 && s.brands.every((v) => v.count === 1),
      refs: ids,
    }
  }
  return out
}

/** Windows are assigned when the quote is saved. Ambiguous runs never win by cherry-picking. */
export function verifyWindows(
  draft: Draft,
  result: QuoteResult,
  baseline: Baseline,
  runs: Baseline[],
  today = cnDay(),
) {
  return draft.rows.map((r, i) => {
    if (result.lines[i].low === null)
      return { id: r.id, question: r.question, status: "不纳入验收", windows: [] }
    const windows = draft.dates.slice(0, r.goal.rounds).map((date) => {
      const hits = runs.filter(
        (b) =>
          b.id !== baseline.id &&
          b.at === date &&
          b.protocol === baseline.protocol &&
          Object.hasOwn(b.stats, r.question) &&
          !geographyGaps(r, draft, { industry: "", facts: [], canReview: false, baseline: b }).length,
      )
      if (date > today || hits.length !== 1)
        return {
          date,
          status: date > today ? "未到期" : !hits.length ? "待补测" : "同窗多批待复核",
          batch: "",
        }
      const b = hits[0],
        s = b.stats[r.question],
        old = baseline.stats[r.question]
      if (
        s.refs.some(
          (ref) =>
            old.refs.includes(ref) ||
            runs.some((other) => other.id !== b.id && other.stats[r.question]?.refs.includes(ref)),
        ) ||
        (s.geoRefs || []).some(
          (ref) =>
            old.geoRefs?.includes(ref) ||
            runs.some((other) => other.id !== b.id && other.stats[r.question]?.geoRefs?.includes(ref)),
        ) ||
        !goalReady(r.goal, s)
      )
        return { date, status: "待补测", batch: b.id }
      return { date, status: goalGap(r.goal, s) === 0 ? "达标" : "未达标", batch: b.id }
    })
    return {
      id: r.id,
      question: r.question,
      status: windows.some((w) => w.status === "未达标")
        ? "未达标"
        : windows.length && windows.every((w) => w.status === "达标")
          ? "达标"
          : "待补测",
      windows,
    }
  })
}
