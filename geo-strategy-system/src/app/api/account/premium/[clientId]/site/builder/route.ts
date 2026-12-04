import { editSiteDraft, generateSiteDraft, getBuilderView, prepareSiteBuilder, publishSiteDraft } from "@/lib/premium-site/builder"
import { parseSiteId, parseSiteTeamId, readSiteJson, requireSiteOwner } from "@/lib/premium-site/http"
import { publicFailure, publicJson } from "@/lib/premium-public/http"
import { PublicSiteError } from "@/lib/premium-public/sites"
import { PremiumStoreError } from "@/lib/premium/store"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 120
type Context = { params: Promise<{ clientId: string }> }

export async function GET(request: Request, { params }: Context) {
  try { return publicJson(await getBuilderView(await requireSiteOwner((await params).clientId, parseSiteTeamId(request), "view", parseSiteId(request)))) }
  catch (error) { return publicFailure(error) }
}

export async function POST(request: Request, { params }: Context) {
  try {
    const teamId = parseSiteTeamId(request), input = await readSiteJson(request, 384_000)
    const scope = await requireSiteOwner((await params).clientId, teamId,
      input.action === "builderGenerate" ? "generate" : "edit", parseSiteId(request))
    switch (input.action) {
      case "builderPrepare": return publicJson(await prepareSiteBuilder(scope))
      case "builderGenerate": return publicJson(await generateSiteDraft(scope, input))
      case "builderEdit": return publicJson(await editSiteDraft(scope, input))
      case "builderPublish": return publicJson(await publishSiteDraft(scope, input))
      default: throw new PublicSiteError(400, "请选择有效的官网建站操作。")
    }
  } catch (error) {
    return error instanceof PremiumStoreError ? publicJson({ error: error.message }, error.status) : publicFailure(error)
  }
}
