import type { PremiumBalance, PremiumOperationStatus } from "@/lib/premium/types"
import type { ManageSiteView, SourceOption, SourceVersion } from "@/lib/premium-public/types"
import type { SiteFeatures, SiteLayout } from "./types"

export const builderFields = ["intro", "products", "cases", "about"] as const
export type BuilderField = (typeof builderFields)[number]
export type BuilderDraft = {
  version: number
  layout: SiteLayout
  sources: SourceVersion[]
  updatedAt: string
  publishedVersion: number | null
}
export type BuilderJob = {
  id: string
  requestId: string
  status: "generating" | "succeeded" | "failed"
  field: BuilderField | null
  credits: number
  issue: string
  draftVersion: number | null
  createdAt: string
  receipt: { operationId: string; status: PremiumOperationStatus; credits: number }
}
export type BuilderView = {
  config: ManageSiteView["config"]
  sources: SourceOption[]
  draft: BuilderDraft | null
  liveRevision: number
  liveLayout: SiteLayout
  jobs: BuilderJob[]
  credits: PremiumBalance
  prices: { whole: number; field: number }
  preparation?: { sourceCount: number; hasOfficialStrategy: boolean; thirdPartyCount: number; cityCount: number }
}
export type BuilderPrepareInput = { action: "builderPrepare" }
export type BuilderGenerateInput = {
  action: "builderGenerate"
  requestId: string
  version: number
  brief?: string
  field?: BuilderField
  features?: SiteFeatures
}
export type BuilderEditInput = { action: "builderEdit"; version: number; layout: SiteLayout }
export type BuilderPublishInput = { action: "builderPublish"; version: number; liveRevision: number }
