import { applyAutomaticSiteImages } from "@/lib/premium-site/auto-images"
import { parseSiteId, parseSiteTeamId, readSiteJson, requireSiteOwner } from "@/lib/premium-site/http"
import { publicFailure, publicJson } from "@/lib/premium-public/http"
import { PublicSiteError } from "@/lib/premium-public/sites"
import { PremiumStoreError } from "@/lib/premium/store"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60
type Context = { params: Promise<{ clientId: string }> }

export async function POST(request: Request, { params }: Context) {
  try {
    const input = await readSiteJson(request, 2000)
    if (Object.keys(input).some(key => key !== "version") || !Number.isSafeInteger(input.version)) throw new PublicSiteError(400, "请使用当前已保存的草稿匹配图片。")
    const scope = await requireSiteOwner((await params).clientId, parseSiteTeamId(request), "edit", parseSiteId(request))
    return publicJson(await applyAutomaticSiteImages(scope, { version: Number(input.version) }))
  } catch (error) {
    return error instanceof PremiumStoreError ? publicJson({ error: error.message }, error.status) : publicFailure(error)
  }
}
