import { AgentApiError, readBoundedAgentBody } from "@/lib/agent/api"
import { MAX_INPUT_BYTES } from "@/lib/article-media/assets"
import { publicFailure, publicJson } from "@/lib/premium-public/http"
import { PublicSiteError } from "@/lib/premium-public/sites"
import { parseSiteId, parseSiteTeamId, requireSiteOwner } from "@/lib/premium-site/http"
import { uploadSiteImage } from "@/lib/premium-site/images"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60
type Context = { params: Promise<{ clientId: string }> }

export async function POST(request: Request, { params }: Context) {
  try {
    const scope = await requireSiteOwner((await params).clientId, parseSiteTeamId(request), "edit", parseSiteId(request))
    if (request.headers.get("sec-fetch-site") === "cross-site") throw new PublicSiteError(403, "请从当前官网编辑页面上传。")
    const mime = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()
    if (!mime || !["image/jpeg", "image/png", "image/webp", "application/octet-stream"].includes(mime)) {
      throw new PublicSiteError(415, "仅支持 JPG、PNG 和 WebP 图片。")
    }
    let name: string
    try { name = decodeURIComponent(request.headers.get("x-file-name") || "").trim() }
    catch { throw new PublicSiteError(400, "图片文件名无效。") }
    if (!name || name.length > 240 || /[\u0000-\u001f\u007f]/.test(name)) throw new PublicSiteError(400, "请使用有效的图片文件名。")
    let bytes: Uint8Array
    try { bytes = await readBoundedAgentBody(request, MAX_INPUT_BYTES) }
    catch (error) {
      if (error instanceof AgentApiError && error.status === 413) throw new PublicSiteError(413, "单张图片需要小于 12MB。")
      throw error
    }
    if (!bytes.length) throw new PublicSiteError(400, "请选择图片文件。")
    return publicJson({ image: await uploadSiteImage(scope, name, Buffer.from(bytes)) }, 201)
  } catch (error) { return publicFailure(error) }
}
