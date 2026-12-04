import { publicFailure, publicJson } from "@/lib/premium-public/http"
import { getManageSite, saveManageSite } from "@/lib/premium-public/sites"
import { parseSiteId, parseSiteTeamId, readSiteJson, requireSiteOwner } from "@/lib/premium-site/http"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type Context = { params: Promise<{ clientId: string }> }

export async function GET(request: Request, context: Context) {
  try {
    const scope = await requireSiteOwner((await context.params).clientId, parseSiteTeamId(request), "view", parseSiteId(request))
    return publicJson(await getManageSite(scope))
  } catch (error) { return publicFailure(error) }
}

export async function PUT(request: Request, context: Context) {
  try {
    const scope = await requireSiteOwner((await context.params).clientId, parseSiteTeamId(request), "edit", parseSiteId(request))
    return publicJson(await saveManageSite(scope, await readSiteJson(request, 40_000)))
  } catch (error) { return publicFailure(error) }
}
