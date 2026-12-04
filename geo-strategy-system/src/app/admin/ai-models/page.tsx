import { redirect } from "next/navigation"
import { Bot, ShieldCheck } from "lucide-react"
import { AdminHeader } from "@/components/admin/admin-header"
import SiteFooter from "@/components/site-footer"
import { isAdminUser } from "@/lib/admin"
import { listAiCredentialsPublic } from "@/lib/ai-credential-store"
import { listAiCredentialRouteHealth } from "@/lib/ai-credential-route-health"
import { getCurrentUser } from "@/lib/auth"
import {
  AI_OFFICIAL_PRESETS,
  AI_RELAY_PRESETS,
  listAiGatewayProvidersPublic,
} from "@/lib/ai-gateways"
import { listAiProviderPublicSettings, migrateLegacyAiProviderSecrets } from "@/lib/ai-settings"
import { AiModelCenter } from "./ai-model-center"
import { GlobalExcludedSubjects } from "./global-excluded-subjects"
import { getGlobalExcludedSubjects } from "@/lib/penetration/excluded-subjects"

export const dynamic = "force-dynamic"
export const revalidate = 0

export default async function AdminAiModelsPage() {
  const user = await getCurrentUser()
  if (!user) redirect("/sign-in?redirect_url=/admin/ai-models")
  if (!isAdminUser(user)) {
    return (
      <div className="flex min-h-screen items-center justify-center geo-saturated-bg px-4">
        <div className="w-full max-w-md rounded-2xl bg-white p-8 text-center shadow-xl ring-1 ring-slate-200">
          <ShieldCheck className="mx-auto h-8 w-8 text-rose-500" />
          <h1 className="geo-display-title mt-4 text-lg font-bold text-slate-900">无权限访问</h1>
          <p className="mt-2 text-sm text-slate-500">该页面仅限管理员访问。</p>
        </div>
      </div>
    )
  }

  await migrateLegacyAiProviderSecrets(user.id)
  const [connections, legacySettings, credentials, routeHealth, excludedSubjects] = await Promise.all([
    listAiGatewayProvidersPublic(),
    listAiProviderPublicSettings(),
    listAiCredentialsPublic(),
    listAiCredentialRouteHealth(),
    getGlobalExcludedSubjects(),
  ])

  return (
    <div className="min-h-screen geo-saturated-bg">
      <AdminHeader
        title="势途 GEO · 管理后台"
        subtitle="模型渠道与功能配置"
        icon={<Bot className="h-5 w-5 text-white" />}
        active="ai-models"
      />
      <main className="mx-auto max-w-7xl px-4 py-6 md:px-8 md:py-8">
        <AiModelCenter
          officialPresets={AI_OFFICIAL_PRESETS}
          relayPresets={AI_RELAY_PRESETS}
          connections={connections}
          legacySettings={legacySettings}
          credentials={credentials}
          routeHealth={routeHealth}
        />
        <details className="mt-6 rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
          <summary className="cursor-pointer text-sm font-semibold text-slate-700">疑问句检测 · 全局排除名单</summary>
          <div className="mt-4">
            <GlobalExcludedSubjects initial={excludedSubjects} />
          </div>
        </details>
      </main>
      <SiteFooter />
    </div>
  )
}
