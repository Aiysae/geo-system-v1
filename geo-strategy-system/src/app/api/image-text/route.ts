import { NextRequest } from "next/server"
import { createBackgroundJob } from "@/lib/background-jobs"
import { requireUserId } from "@/lib/with-credits"
import { requireOperationAccess } from "@/lib/team-access"
import { ImageTextError, imageTextFailure, NO_STORE_HEADERS, reconcileImageTextItem, validImageTextRequestId } from "@/lib/image-text/access"
import { readImageTextBody } from "@/lib/image-text/http"
import { getAgentInvocationContext } from "@/lib/agent/actor-context"
import { getImageTextItem, imageTextDigest, imageTextItemId, imageTextLock, listImageTextItems, patchImageTextItem, publicImageTextItem, saveImageTextItem, type StoredImageTextItem } from "@/lib/image-text/store"
import { imageTextAsset, listImageTextAssets } from "@/lib/image-text/assets"
import { formatAudiencePersona, requireConfirmedAudiencePersona } from "@/lib/audience-personas"
import { normalizeImageTextMethodology } from "@/lib/image-text/document"
import { imageTextPrompt, loadImageTextClient } from "@/lib/image-text/generate"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET(req: NextRequest) {
  const auth = await requireUserId(); if (!auth.ok) return auth.response
  try {
    const clientId = req.nextUrl.searchParams.get("clientId") || ""
    if (!clientId) throw new ImageTextError("请选择客户")
    const access = await requireOperationAccess({ userId: auth.userId, clientId, teamId: req.nextUrl.searchParams.get("teamId") || undefined, module: "article", action: "view" })
    const items = await listImageTextItems(access.dataOwnerUserId, clientId)
    const visible = getAgentInvocationContext() ? items.filter(item => item.teamId === access.teamId) : items
    const reconciled = await Promise.all(visible.map(reconcileImageTextItem))
    return Response.json({ items: reconciled.map(publicImageTextItem), assets: await listImageTextAssets(access.dataOwnerUserId, clientId) }, { headers: NO_STORE_HEADERS })
  } catch (error) { return imageTextFailure(error) }
}

export async function POST(req: NextRequest) {
  const auth = await requireUserId(); if (!auth.ok) return auth.response
  try {
    const body = await readImageTextBody(req)
    const clientId = String(body.clientId || "").trim()
    const topic = String(body.topic || "").trim()
    const requestId = validImageTextRequestId(body.requestId)
    if (!clientId || !topic || topic.length > 300) throw new ImageTextError("请选择客户并填写 300 字以内的主题")
    if (body.mode !== undefined && body.mode !== "single" && body.mode !== "top3") throw new ImageTextError("请选择单品牌或三品牌")
    const access = await requireOperationAccess({ userId: auth.userId, clientId, teamId: String(body.teamId || "") || undefined, module: "article", action: "execute" })
    const source = body.source as { title?: string; markdown?: string; articleId?: string } | undefined
    if (source && (typeof source.markdown !== "string" || !source.markdown.trim() || source.markdown.length > 60_000)) throw new ImageTextError("来源文章正文为空或超过 60,000 字")
    const settings = { generationMode: body.generationMode === "template" ? "template" as const : "whole-image" as const,
      methodology: normalizeImageTextMethodology(body.methodology ?? "auto", true), mode: body.mode === "top3" ? "top3" as const : "single" as const, modelProvider: "qwen" as const,
      model: process.env.IMAGE_TEXT_MODEL || "qwen-flash", imageModel: "qwen-image-2.1-turbo" as const,
      extraRequirements: String(body.extraRequirements || "").trim().slice(0, 1500) }
    const requestedAssets = Array.isArray(body.backgroundAssetIds) ? body.backgroundAssetIds.map(String).slice(0, 8) : []
    for (const id of requestedAssets) await imageTextAsset(access.dataOwnerUserId, clientId, id)
    const input = { clientId, teamId: access.teamId, topic, settings, source, backgroundAssetIds: requestedAssets, audiencePersonaId: body.audiencePersonaId || undefined }
    const inputDigest = imageTextDigest(input)
    const id = imageTextItemId(auth.userId, requestId)
    const release = await imageTextLock(id, "create")
    try {
      let item = await getImageTextItem(id)
      if (item && (item.inputDigest !== inputDigest || item.dataOwnerUserId !== access.dataOwnerUserId)) throw new ImageTextError("该请求编号已用于其他内容", 409)
      if (!item) {
        const now = new Date().toISOString()
        item = { id, clientId, teamId: access.teamId, topic, settings, status: "queued", stage: "等待生成", version: 0,
          assetIds: requestedAssets, imageTasks: [], imageActors: {}, requestId, inputDigest,
          dataOwnerUserId: access.dataOwnerUserId, createdByUserId: access.actorUserId, billingUserId: access.billingUserId,
          source: source ? { title: String(source.title || topic).slice(0, 180), markdown: source.markdown!.trim(), articleId: source.articleId,
            version: imageTextDigest([source.title, source.markdown]) } : undefined, createdAt: now, updatedAt: now } satisfies StoredImageTextItem
        // Validate the client and required auxiliary subjects before reserving credits.
        const client = await loadImageTextClient(item)
        try {
          const persona = requireConfirmedAudiencePersona(client.knowledgeBase?.audiencePersonas, body.audiencePersonaId)
          if (persona) {
            item.settings.audiencePersonaId = persona.id
            item.settings.audiencePersonaContext = formatAudiencePersona(persona)
          }
        } catch (error) {
          throw new ImageTextError(error instanceof Error ? error.message : "所选用户画像无效")
        }
        imageTextPrompt(item, client)
        await saveImageTextItem(item)
      }
      const result = await createBackgroundJob({ kind: "imageTextGeneration", clientId, requestId,
        ownerUserId: access.actorUserId, billingUserId: access.billingUserId, runtimeUserId: access.billingUserId,
        workspaceOwnerUserId: access.dataOwnerUserId, teamId: access.teamId, payload: { itemId: id, requestId } })
      if (!result.ok) {
        await patchImageTextItem(id, current => current.status === "queued" ? { status: "failed", stage: undefined, error: "任务未启动，请检查积分后重试" } : {})
        return result.response
      }
      return Response.json({ item: publicImageTextItem((await getImageTextItem(id)) || item), job: result.job }, { status: result.reused ? 200 : 202, headers: NO_STORE_HEADERS })
    } finally { await release() }
  } catch (error) { return imageTextFailure(error) }
}
