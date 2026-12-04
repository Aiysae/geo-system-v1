import { apiFetch, readApiJson } from "@/lib/api-fetch"
import type { ImageTextItem, ImageTextSource, ImageTextStatus } from "@/types/image-text-production"

export type ImageTextArticleSource = Pick<ImageTextSource, "title" | "markdown" | "articleId"> & { audiencePersonaId?: string }

export const IMAGE_TEXT_SOURCE_KEY = "geo:image-text:article-source:"

export function isWholeImageText(item: Pick<ImageTextItem, "settings" | "document">): boolean {
  return item.settings.generationMode === "whole-image" || item.document?.generationMode === "whole-image"
}

export function imageTextSourceKey(clientId: string, teamId?: string): string {
  return `${IMAGE_TEXT_SOURCE_KEY}${teamId || "personal"}:${clientId}`
}

export function imageTextAssetUrl(assetId: string, clientId: string, teamId?: string): string {
  const query = new URLSearchParams({ clientId })
  if (teamId) query.set("teamId", teamId)
  return `/api/image-text/assets/${encodeURIComponent(assetId)}?${query}`
}

export async function imageTextRequest<T>(url: string, label: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(url, init)
  const data = await readApiJson<T & { error?: string }>(response, label)
  if (!response.ok) throw Object.assign(new Error(data.error || `${label}失败，请重试`), { status: response.status })
  return data
}

export function imageTextJson(body: unknown, method = "POST"): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
}

export function imageTextActive(status: ImageTextStatus): boolean {
  return status === "queued" || status === "running"
}

export const IMAGE_TEXT_STATUS: Record<ImageTextStatus, string> = {
  queued: "排队中", running: "生成中", succeeded: "已完成", failed: "待恢复", cancelled: "已停止",
}
