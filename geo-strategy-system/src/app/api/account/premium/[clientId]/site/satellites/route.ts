import { publicFailure, publicJson } from "@/lib/premium-public/http"
import { parseSiteId, parseSiteTeamId, readSiteJson, requireSiteOwner } from "@/lib/premium-site/http"
import { listSiteSatellites, syncSiteSatellites } from "@/lib/premium-site/satellites"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
type Context = { params: Promise<{ clientId: string }> }

export async function GET(request: Request, { params }: Context) {
  try {
    const scope = await requireSiteOwner((await params).clientId, parseSiteTeamId(request), "view", parseSiteId(request))
    return publicJson(await listSiteSatellites(scope))
  } catch (error) { return publicFailure(error) }
}

export async function POST(request: Request, { params }: Context) {
  try {
    const scope = await requireSiteOwner((await params).clientId, parseSiteTeamId(request), "edit", parseSiteId(request))
    return publicJson(await syncSiteSatellites(scope, await readSiteJson(request, 4096)))
  } catch (error) { return publicFailure(error) }
}
