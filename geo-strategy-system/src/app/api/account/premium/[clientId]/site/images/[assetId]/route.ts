import { publicFailure } from "@/lib/premium-public/http"
import { parseSiteId, parseSiteTeamId, requireSiteOwner } from "@/lib/premium-site/http"
import { readSiteImage, siteImageResponse } from "@/lib/premium-site/images"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
type Context = { params: Promise<{ clientId: string; assetId: string }> }

export async function GET(request: Request, { params }: Context) {
  try {
    const { clientId, assetId } = await params
    const scope = await requireSiteOwner(clientId, parseSiteTeamId(request), "view", parseSiteId(request))
    return await siteImageResponse(await readSiteImage(scope, assetId))
  } catch (error) { return publicFailure(error) }
}
