import { MODULE_ICONS, type ModuleKey, type ModuleIconComponent } from "@/components/ui/module-icon"

export type PublishingTabKey = "tasks" | "accounts" | "articles" | "assets" | "platforms"

// Sections of the publishing console, listed under 内容分发 in the workspace sidebar.
export const PUBLISHING_TABS: ReadonlyArray<{
  key: PublishingTabKey
  label: string
  module: ModuleKey
  icon: ModuleIconComponent
}> = [
  { key: "tasks", label: "发布", module: "publishing", icon: MODULE_ICONS.publishing },
  { key: "accounts", label: "账号", module: "accounts", icon: MODULE_ICONS.accounts },
  { key: "articles", label: "内容库", module: "article", icon: MODULE_ICONS.article },
  { key: "assets", label: "多媒体素材", module: "assets", icon: MODULE_ICONS.assets },
  { key: "platforms", label: "平台状态", module: "platforms", icon: MODULE_ICONS.platforms },
] as const

export function isPublishingTabKey(value: string | null): value is PublishingTabKey {
  return PUBLISHING_TABS.some(tab => tab.key === value)
}
