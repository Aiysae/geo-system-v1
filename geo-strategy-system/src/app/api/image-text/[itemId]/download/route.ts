import { NextRequest } from "next/server"
import JSZip from "jszip"
import { requireUserId } from "@/lib/with-credits"
import { readArticleMediaAssetBuffer } from "@/lib/article-media/assets"
import { acquireDistributedConcurrency } from "@/lib/distributed-concurrency"
import { ImageTextError, imageTextFailure, NO_STORE_HEADERS, requireImageTextAccess } from "@/lib/image-text/access"
import { imageTextAsset, imageTextBackgrounds } from "@/lib/image-text/assets"
import { completedImageTextJob } from "@/lib/image-text/edit"
import { imageTextPageHash } from "@/lib/image-text/generate"
import { renderImageTextPages } from "@/lib/image-text/render"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 300

function fileName(value: string) {
  return value.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, 80) || "图文"
}

export async function GET(req: NextRequest, context: { params: Promise<{ itemId: string }> }) {
  const auth = await requireUserId(); if (!auth.ok) return auth.response
  try {
    const { itemId } = await context.params
    const { item } = await requireImageTextAccess(itemId, auth.userId, "export")
    await completedImageTextJob(item)
    const document = item.document
    if (!document) throw new ImageTextError("图文内容尚未完成", 409)
    const requestedVersion = req.nextUrl.searchParams.get("version")
    if (requestedVersion !== null && (!/^\d+$/.test(requestedVersion) || Number(requestedVersion) !== item.version)) {
      throw new ImageTextError("图文已有新修改，请刷新后再下载", 409)
    }
    const scale = req.nextUrl.searchParams.get("scale") || "1"
    if (scale !== "1" && scale !== "2") throw new ImageTextError("请选择标准或两倍高清图片")
    const zip = new JSZip()
    if (scale === "2" && document.generationMode === "whole-image") throw new ImageTextError("整图请下载模型原图，高清生成需重新选择生成规格", 409)
    if (scale === "2") {
      const backgrounds = await imageTextBackgrounds(item.dataOwnerUserId, item.clientId,
        document.pages.flatMap(page => page.backgroundAssetId ? [page.backgroundAssetId] : []))
      const release = await acquireDistributedConcurrency({ scope: "image-text:renderer", limit: 1,
        waitTimeoutMs: 120_000, leaseSeconds: 300, label: "图文高清下载", signal: req.signal })
      try {
        const pages = await renderImageTextPages(document, { backgrounds, scale: 2, signal: req.signal })
        for (const [index, page] of document.pages.entries()) {
          const image = pages.find(result => result.pageId === page.id)
          if (!image) throw new Error("高清图片未完整生成，请重试")
          zip.file(`${String(index + 1).padStart(2, "0")}-${fileName(page.title)}.png`, image.buffer)
        }
      } finally { await release() }
    } else {
      if (item.renderedVersion !== item.version) throw new ImageTextError("请先完成当前版本的所有图片，再下载", 409)
      for (const [index, page] of document.pages.entries()) {
        if (!page.renderedAssetId || page.renderHash !== imageTextPageHash(document, page.id)) throw new ImageTextError("当前页面尚未完成，请生成该页后下载", 409)
        const asset = await imageTextAsset(item.dataOwnerUserId, item.clientId, page.renderedAssetId)
        const extension = asset.mimeType === "image/png" ? "png" : "jpg"
        zip.file(`${String(index + 1).padStart(2, "0")}-${fileName(page.title)}.${extension}`, await readArticleMediaAssetBuffer(asset))
      }
    }
    zip.file("发布文案.txt", [document.title, "", document.caption, "", document.tags.map(tag => `#${tag}`).join(" ")].join("\n"))
    const buffer = await zip.generateAsync({ type: "nodebuffer", compression: "STORE" })
    return new Response(new Uint8Array(buffer), { headers: {
      ...NO_STORE_HEADERS, "Content-Type": "application/zip", "Content-Length": String(buffer.length),
      "Content-Disposition": `attachment; filename="image-text.zip"; filename*=UTF-8''${encodeURIComponent(fileName(document.title) + (scale === "2" ? "-高清" : "") + ".zip")}`,
      "X-Content-Type-Options": "nosniff",
    } })
  } catch (error) { return imageTextFailure(error) }
}
