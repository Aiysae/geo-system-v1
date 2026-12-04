import "server-only"
import { getBackgroundJobByRequest } from "@/lib/background-jobs"
import { ImageTextError } from "./access"
import { imageTextAsset } from "./assets"
import { ImageTextValidationError, normalizeImageTextDocument } from "./document"
import { imageTextPageHash, renderStoredImageText } from "./generate"
import { getImageTextItem, imageTextDigest, patchImageTextItem, type StoredImageTextItem } from "./store"

export function imageTextVersion(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new ImageTextError("请带上当前图文版本后重试")
  }
  return value
}

export async function completedImageTextJob(item: StoredImageTextItem) {
  const job = await getBackgroundJobByRequest(item.createdByUserId, "imageTextGeneration", item.requestId)
  if (job?.status !== "succeeded") throw new ImageTextError("请先完成或重试图文生成任务，再继续操作", 409)
  return job
}

export async function saveEditedImageText(item: StoredImageTextItem, version: number, value: unknown) {
  if (!item.document) throw new ImageTextError("图文内容生成后才能编辑", 409)
  if (item.status === "queued" || item.status === "running") throw new ImageTextError("请等待当前图文任务完成后再编辑", 409)
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const raw = value as Record<string, unknown>
    if ((raw.mode !== undefined && raw.mode !== item.settings.mode)
      || (raw.generationMode !== undefined && raw.generationMode !== item.document.generationMode)
      || (raw.methodology !== undefined && raw.methodology !== item.document.methodology)) {
      throw new ImageTextError("请保留原图文的模式、生成方式与创作类型", 409)
    }
  }
  let document
  try {
    document = normalizeImageTextDocument(value, { mode: item.settings.mode, brandName: item.document.brandName, generationMode: item.document.generationMode, methodology: item.document.methodology })
  } catch (error) {
    throw error instanceof ImageTextValidationError ? new ImageTextError(error.message) : error
  }
  for (const page of document.pages) {
    const previous = item.document.pages.find(p => p.id === page.id)
    if (!previous) throw new ImageTextError("页面标识已变化，请刷新后再编辑", 409)
    if (page.backgroundAssetId) await imageTextAsset(item.dataOwnerUserId, item.clientId, page.backgroundAssetId)
    // Rendered files and fingerprints are server-owned; never accept them from an editor.
    page.renderedAssetId = previous.renderedAssetId
    page.renderHash = previous.renderHash
    if (page.renderHash !== imageTextPageHash(document, page.id)) {
      page.renderedAssetId = undefined
      page.renderHash = undefined
    }
  }
  return patchImageTextItem(item.id, current => {
    if (current.version !== version || current.status === "queued" || current.status === "running") {
      throw new ImageTextError("图文已有新修改，请刷新后再保存", 409)
    }
    if (current.imageTasks.some(task => ["queued", "running"].includes(task.status) && !document.pages.some(page => page.id === task.pageId))) {
      throw new ImageTextError("页面正在配图，请先停止配图任务后再删除", 409)
    }
    if (imageTextDigest(document) === imageTextDigest(current.document)) return {}
    const nextVersion = current.version + 1
    return {
      document, version: nextVersion, error: undefined,
      renderedVersion: document.pages.every(p => p.renderedAssetId && p.renderHash === imageTextPageHash(document, p.id)) ? nextVersion : undefined,
    }
  })
}

/** A completed group may be re-rendered indefinitely without another AI charge. */
export async function renderEditedImageText(item: StoredImageTextItem, version: number, signal?: AbortSignal) {
  await completedImageTextJob(item)
  if (!item.document || item.version !== version) throw new ImageTextError("图文已有新修改，请刷新后重新排版", 409)
  try {
    const rendered = await renderStoredImageText(item.id, version, signal)
    return await patchImageTextItem(item.id, current => {
      if (current.version !== version) throw new ImageTextError("图文已有新修改，请刷新后重新排版", 409)
      return { status: "succeeded", renderedVersion: rendered.renderedVersion, stage: undefined, error: undefined }
    })
  } catch (error) {
    const current = await getImageTextItem(item.id)
    if (current?.version === version && current.status !== "cancelled") {
      await patchImageTextItem(item.id, latest => latest.version !== version ? {} : {
        status: "failed", stage: undefined, error: error instanceof Error ? error.message : "重新排版失败，请重试",
      }).catch(() => {})
    }
    throw error instanceof ImageTextValidationError ? new ImageTextError(error.message) : error
  }
}
