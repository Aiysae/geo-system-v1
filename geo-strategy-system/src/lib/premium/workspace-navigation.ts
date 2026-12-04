import type { AnalysisSubjectType } from "@/types"

export type PremiumWorkspaceModule = "quota" | "media" | "site" | "insights" | "cards" | "brand"

/** Only display brand summaries already authorized by the page or workspace API. */
export type WorkspaceBrand = {
  id: string
  name: string
  industry?: string
  subjectType?: AnalysisSubjectType
}

export type BrandQuota = { available: number; status: "active" | "expired" }

export function buildPremiumWorkspaceUrl(module: PremiumWorkspaceModule, clientId?: string, teamId?: string): string {
  if (!clientId) return "/account/premium"
  const key = encodeURIComponent(clientId)
  if (module === "quota") return `/account/premium?brand=${key}`
  if (module === "cards") return `/account/premium/cards/${key}`
  const base = `/account/premium/${key}/${module}`
  return (module === "media" || module === "site") && teamId ? `${base}?teamId=${encodeURIComponent(teamId)}` : base
}

export function buildPublishingWorkspaceUrl(clientId?: string, teamId?: string): string {
  const query = new URLSearchParams()
  if (clientId) query.set("clientId", clientId)
  if (teamId) query.set("teamId", teamId)
  return query.size ? `/publishing?${query}` : "/publishing"
}
