import { generateSiteArticle, importSiteArticle, manageSiteArticle } from "@/lib/premium-site/articles"
import { pageNumber, parseSiteId, parseSiteTeamId, readSiteJson, requireSiteAccess } from "@/lib/premium-site/http"
import { siteWorkbenchOptions } from "@/lib/premium-site/permissions"
import { updateLeadStage } from "@/lib/premium-site/leads"
import { getSiteWorkbench, readSiteLayout, saveSiteLayout } from "@/lib/premium-site/store"
import { publicFailure, publicJson } from "@/lib/premium-public/http"
import { getManageSite, PublicSiteError } from "@/lib/premium-public/sites"
import { resolveSiteFeatures } from "@/lib/premium-site/types"
import { PremiumStoreError } from "@/lib/premium/store"
import { bindSiteDomain, removeSiteDomain, verifySiteDomain } from "@/lib/premium-site/domains"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 120
type Context = { params: Promise<{ clientId: string }> }
export async function GET(request: Request, { params }: Context) {
  try {
    const { scope, access } = await requireSiteAccess((await params).clientId,
      parseSiteTeamId(request, ["articlePage", "leadPage"]), "view", parseSiteId(request)),
      query = new URL(request.url).searchParams
    return publicJson(
      await getSiteWorkbench(scope, pageNumber(query.get("articlePage")), pageNumber(query.get("leadPage")),
        siteWorkbenchOptions(access)),
    )
  } catch (error) {
    return publicFailure(error)
  }
}
export async function POST(request: Request, { params }: Context) {
  try {
    const teamId = parseSiteTeamId(request), input = await readSiteJson(request, 250_000)
    const { scope, access } = await requireSiteAccess((await params).clientId, teamId,
      input.action === "generate" ? "generate" : "edit", parseSiteId(request))
    if (["original", "import", "generate", "edit", "approve", "publish", "schedule"].includes(String(input.action))) {
      const { config } = await getManageSite(scope)
      const { layout } = await readSiteLayout(config.siteId)
      if (!resolveSiteFeatures(layout).newsAdmin) throw new PublicSiteError(409, "请先在官网编辑中开启新闻管理后台并确认发布。")
    }
    switch (input.action) {
      case "domainBind":
        return publicJson({ domain: await bindSiteDomain(scope, input) })
      case "domainVerify":
        return publicJson({ domain: await verifySiteDomain(scope, input.bindingId) })
      case "domainRemove":
        await removeSiteDomain(scope, input.bindingId)
        return publicJson({ domain: null })
      case "layout":
        await saveSiteLayout(scope, input.revision, input.layout)
        break
      case "original":
        return publicJson({ id: await importSiteArticle(scope, input) })
      case "import":
        if (!siteWorkbenchOptions(access).includeOutputs) {
          throw new PublicSiteError(403, "导入工作台成稿需要文章查看权限。")
        }
        return publicJson({ id: await importSiteArticle(scope, input) })
      case "generate":
        return publicJson({ id: await generateSiteArticle(scope, input) })
      case "edit":
      case "approve":
      case "publish":
      case "withdraw":
      case "schedule":
        await manageSiteArticle(scope, input)
        break
      case "leadStage":
        await updateLeadStage(scope, String(input.id), input.stage)
        break
      default:
        throw new PublicSiteError(400, "请选择有效的官网操作。")
    }
    return publicJson({ ok: true })
  } catch (error) {
    return error instanceof PremiumStoreError
      ? publicJson({ error: error.message }, error.status)
      : publicFailure(error)
  }
}
