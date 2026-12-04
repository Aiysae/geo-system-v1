import { assertNoQuery, publicFailure } from "@/lib/premium-public/http"
import { readPublicSiteImage, siteImageResponse } from "@/lib/premium-site/images"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
type Context = { params: Promise<{ siteId: string; assetId: string }> }

export async function GET(request: Request, { params }: Context) {
  try {
    assertNoQuery(request)
    const { siteId, assetId } = await params
    return await siteImageResponse(await readPublicSiteImage(siteId, assetId))
  } catch (error) { return publicFailure(error) }
}
