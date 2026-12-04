import { deploySite, getSiteDeployment } from "@/lib/premium-site/deployment"
import { parseSiteId, parseSiteTeamId, readSiteJson, requireSiteOwner } from "@/lib/premium-site/http"
import { publicFailure, publicJson } from "@/lib/premium-public/http"
import { PublicSiteError } from "@/lib/premium-public/sites"
import { PremiumStoreError } from "@/lib/premium/store"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60
type Context = { params: Promise<{ clientId: string }> }

export async function GET(request: Request, { params }: Context) {
  try {
    const scope = await requireSiteOwner((await params).clientId, parseSiteTeamId(request), "view", parseSiteId(request))
    return publicJson(await getSiteDeployment(scope))
  } catch (error) { return publicFailure(error) }
}

export async function POST(request: Request, { params }: Context) {
  try {
    const teamId = parseSiteTeamId(request), siteId = parseSiteId(request), input = await readSiteJson(request, 1024)
    if (input.action !== "deploy" || Object.keys(input).some(key => key !== "action")) {
      throw new PublicSiteError(400, "请选择有效的自动上线操作。")
    }
    const scope = await requireSiteOwner((await params).clientId, teamId, "edit", siteId)
    return publicJson(await deploySite(scope))
  } catch (error) {
    return error instanceof PremiumStoreError ? publicJson({ error: error.message }, error.status) : publicFailure(error)
  }
}
