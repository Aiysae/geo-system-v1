import type {
  PenetrationRecommendationSample, PenetrationRecommendationSummary, PenetrationResult,
} from "@/types"

export function summarizeRecommendations(
  samples: readonly PenetrationRecommendationSample[],
): PenetrationRecommendationSummary {
  let hits = 0
  let pending = 0
  for (const sample of samples) {
    if (sample.status !== "succeeded") pending++
    else if (sample.top3.some(brand => brand.isTarget)) hits++
  }
  const total = samples.length
  return { total, hits, pending, rate: total && !pending ? hits / total : null }
}

/** An overview must not carry answer excerpts to a viewer without raw-answer access. */
export function penetrationOverviewResult(result: PenetrationResult, allowEvidence: boolean): PenetrationResult {
  const rec = result.aggregated.recommendation
  if (allowEvidence || !rec) return { ...result, byModel: {} }
  return {
    ...result,
    byModel: {},
    aggregated: {
      ...result.aggregated,
      recommendation: {
        ...rec,
        samples: rec.samples.map(sample => ({
          ...sample, top3: sample.top3.map(brand => ({ ...brand, evidence: "" })),
        })),
      },
    },
  }
}

export function rankRecommendedBrands(samples: readonly PenetrationRecommendationSample[]) {
  const totals = new Map<string, { brand: string; isTarget: boolean; count: number }>()
  const { total, pending } = summarizeRecommendations(samples)
  for (const sample of samples) {
    if (sample.status !== "succeeded") continue
    for (const { key, brand, isTarget } of sample.top3) {
      const entry = totals.get(key) ?? { brand, isTarget, count: 0 }
      if (brand.length > entry.brand.length) entry.brand = brand
      entry.count++
      totals.set(key, entry)
    }
  }
  const sorted = [...totals.values()].sort((a, b) =>
    b.count - a.count || a.brand.localeCompare(b.brand, "zh-CN"))
  let rank = 0
  return sorted.map((entry, index) => {
    if (index === 0 || entry.count !== sorted[index - 1].count) rank = index + 1
    return { ...entry, rank, rate: pending ? null : entry.count / total }
  })
}
