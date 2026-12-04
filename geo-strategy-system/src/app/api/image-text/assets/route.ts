import { NextRequest } from "next/server"
import { requireUserId } from "@/lib/with-credits"
import { requireOperationAccess } from "@/lib/team-access"
import { createArticleMediaAsset, toPublicArticleMediaAsset } from "@/lib/article-media/assets"
import { ImageTextError, imageTextFailure, NO_STORE_HEADERS } from "@/lib/image-text/access"
import { listImageTextAssets, registerImageTextAssets } from "@/lib/image-text/assets"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET(req: NextRequest) {
  const auth = await requireUserId(); if (!auth.ok) return auth.response
  try {
    const clientId = req.nextUrl.searchParams.get("clientId") || ""
    if (!clientId) throw new ImageTextError("请选择客户")
    const access = await requireOperationAccess({ userId: auth.userId, clientId,
      teamId: req.nextUrl.searchParams.get("teamId") || undefined, module: "article", action: "view" })
    return Response.json({ assets: await listImageTextAssets(access.dataOwnerUserId, clientId) }, { headers: NO_STORE_HEADERS })
  } catch (error) { return imageTextFailure(error) }
}

export async function POST(req: Request) {
  const auth = await requireUserId(); if (!auth.ok) return auth.response
  try {
    if (Number(req.headers.get("content-length") || 0) > 100 * 1024 * 1024) throw new ImageTextError("本次上传超过 100MB，请分批上传", 413)
    const form = await req.formData()
    const clientId = String(form.get("clientId") || "").trim()
    if (!clientId) throw new ImageTextError("请选择客户")
    const access = await requireOperationAccess({ userId: auth.userId, clientId,
      teamId: String(form.get("teamId") || "") || undefined, module: "article", action: "edit" })
    const files = [...form.getAll("files"), ...form.getAll("file")].filter((value): value is File => value instanceof File)
    if (!files.length || files.length > 8) throw new ImageTextError("每次请上传 1–8 张图片")
    for (const file of files) {
      if (!file.size || file.size > 12 * 1024 * 1024) throw new ImageTextError("单张图片需要小于 12MB", 413)
      if (!/\.(jpe?g|png|webp)$/i.test(file.name)) throw new ImageTextError("仅支持 JPG、PNG 和 WebP 图片")
    }
    const assets = []
    for (const file of files) {
      const asset = await createArticleMediaAsset({ ownerUserId: access.dataOwnerUserId, clientId,
        originalName: file.name, buffer: Buffer.from(await file.arrayBuffer()) })
      await registerImageTextAssets(access.dataOwnerUserId, clientId, [asset.id])
      assets.push(toPublicArticleMediaAsset(asset))
    }
    return Response.json({ assets }, { status: 201, headers: NO_STORE_HEADERS })
  } catch (error) { return imageTextFailure(error) }
}
