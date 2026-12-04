import { PremiumWorkspaceFrame } from "@/components/premium-workspace/premium-workspace-frame"
import { notFound } from "next/navigation"
import { pageNumber } from "@/lib/premium-site/http"
import { siteWorkbenchOptions } from "@/lib/premium-site/permissions"
import { getSiteWorkbench } from "@/lib/premium-site/store"
import { getSystemOutputRecord } from "@/lib/system-output/store"
import { SiteControls, type SiteHandoff, type SiteTab } from "./site-controls"
import { getSitePageContext } from "../../site-page-context"
import { PremiumUnavailable } from "../../workflow-links"
import { PublicSiteError, selectedSiteScope } from "@/lib/premium-public/sites"

export const dynamic = "force-dynamic"
export default async function SiteWorkbench({
  params,
  searchParams,
}: {
  params: Promise<{ clientId: string }>
  searchParams: Promise<{ articlePage?: string; leadPage?: string; source?: string; tab?: string; output?: string; teamId?: string | string[]; siteId?: string | string[] }>
}) {
  const [{ clientId }, query] = await Promise.all([params, searchParams])
  if (query.teamId !== undefined && typeof query.teamId !== "string") notFound()
  if (query.siteId !== undefined && typeof query.siteId !== "string") notFound()
  const teamId = query.teamId
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) if (typeof value === "string") search.set(key, value)
  const path = "/account/premium/" + encodeURIComponent(clientId) + "/site" + (search.size ? "?" + search : "")
  const context = await getSitePageContext(path, clientId, teamId)
  const options = siteWorkbenchOptions(context.access)
  const articlePage = pageNumber(query.articlePage),
    leadPage = pageNumber(query.leadPage)
  const siteScope = context.scope && context.subscription?.status === "active"
    ? await selectedSiteScope(context.scope, query.siteId).catch(error => {
      if (error instanceof PublicSiteError && [400, 403, 404].includes(error.status)) notFound()
      throw error
    }) : null
  const data = siteScope ? await getSiteWorkbench(siteScope, articlePage, leadPage, options) : null
  let handoff: SiteHandoff | undefined
  if (data && context.scope && options.includeOutputs && query.output) {
    const output = await getSystemOutputRecord(context.scope.ownerUserId, query.output.slice(0, 160))
    if (output?.clientId === clientId && output.kind === "article_generation" && output.status === "succeeded") {
      const result = output.result as { title?: string; article?: string } | undefined
      if (typeof result?.article === "string") handoff = { id: output.id, title: result.title || output.summary.title, article: result.article, updatedAt: output.updatedAt }
    }
  }
  const requestedTab: SiteTab = ["editor", "articles", "leads", "settings"].includes(query.tab || "") ? query.tab as SiteTab
    : query.output || query.source === "workspace" ? "articles" : "editor"
  const tab = !context.permissions.canEdit && (requestedTab === "leads" || requestedTab === "settings") ? "editor" : requestedTab
  return (
    <PremiumWorkspaceFrame userId={context.userId} isAdmin={context.isAdmin} brands={context.brands} clientId={clientId} activeModule="site" title="我的官网"
      subtitle="编辑网站、发布内容并跟进客户咨询。" brandQuota={context.brandQuota} access={context.access}>
      <div className="space-y-5">
        {data ? <SiteControls key={`${teamId || "owner"}:${clientId}:${query.siteId || "primary"}`} userId={context.userId} clientId={clientId} teamId={teamId} siteId={query.siteId} canEdit={context.permissions.canEdit} canGenerate={context.permissions.canGenerate} canUseArticleWorkspace={options.includeOutputs} data={data} articlePage={articlePage} leadPage={leadPage} preferWorkspace={query.source === "workspace"} tab={tab} handoff={handoff} missingHandoff={Boolean(query.output && !handoff)} />
          : <PremiumUnavailable clientId={clientId} teamId={teamId} expired={context.subscription?.status === "expired"} />}
      </div>
    </PremiumWorkspaceFrame>
  )
}
