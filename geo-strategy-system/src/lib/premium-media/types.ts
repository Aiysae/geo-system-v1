export const mediaKinds = {
  news: { label: "新闻媒体", limit: 20 },
  commercial: { label: "商业媒体", limit: 100 },
} as const

export type MediaKind = keyof typeof mediaKinds
export type MediaState = "queued" | "submitted" | "unknown" | "published" | "rejected"
export const stationTypes = { news: "新闻媒体分站", industry: "行业平台分站", local: "地方门户分站" } as const
export type StationType = keyof typeof stationTypes
export const linkPolicies = { allowed: "允许带链接", not_allowed: "不支持带链接", unknown: "待确认" } as const
export const turnarounds = { same_day: "当天", one_to_three_days: "1–3 天", unknown: "待确认" } as const
export type MediaCatalog = {
  iconPath?: string | null
  sampleUrl?: string | null
  isGeo?: boolean
  category: string | null
  region: string | null
  linkPolicy: keyof typeof linkPolicies
  turnaround: keyof typeof turnarounds
  weekend: boolean | null
  notes: string | null
}
export type MediaChannel = { id: string; kind: MediaKind; name: string; hostname: string; station: StationType | null } & MediaCatalog
export type MediaInbox = {
  pendingCount: number
  latest: { id: string; title: string; kind: MediaKind } | null
}
