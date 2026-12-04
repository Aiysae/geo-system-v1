export interface SourceVersion {
  assetId: string
  version: string
}

export interface SourceOption extends SourceVersion {
  title: string
  text: string
}

export interface SiteSettings {
  revision: number
  enabled: boolean
  displayName: string
  contact: string
  approvedSources: SourceVersion[]
}

export interface ManageSiteView {
  config: SiteSettings & { siteId: string | null }
  sources: SourceOption[]
}

export type VisitorReply =
  | { status: "answered"; answer: string; sources: { title: string }[] }
  | { status: "handoff"; message: string; contact: string }
  | { status: "pending"; message: string }
