import type { ArticleModelProviderKey } from "@/types"
import type { ImageTextDocument, ImageTextGenerationMode, ImageTextMode } from "@/types/image-text"
import type { GeoMethodologyKey } from "@/types/geo-methodology"
import type { VideoImageModel } from "@/types/video-production"

export type ImageTextStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled"
export interface ImageTextSource {
  title: string
  markdown: string
  articleId?: string
  version: string
}
export interface ImageTextSettings {
  mode: ImageTextMode
  generationMode?: ImageTextGenerationMode
  methodology?: GeoMethodologyKey | "auto"
  modelProvider: ArticleModelProviderKey
  model: string
  imageModel: VideoImageModel
  extraRequirements: string
  audiencePersonaId?: string
  audiencePersonaContext?: string
}
export interface ImageTextImageTask {
  requestId: string
  pageId: string
  prompt: string
  pageHash?: string
  imagePrompt?: string
  imageModel: VideoImageModel
  status: ImageTextStatus
  assetId?: string
  error?: string
  createdAt: string
}
export interface ImageTextItem {
  id: string
  clientId: string
  teamId?: string
  topic: string
  settings: ImageTextSettings
  status: ImageTextStatus
  stage?: string
  error?: string
  document?: ImageTextDocument
  version: number
  renderedVersion?: number
  source?: ImageTextSource
  assetIds: string[]
  imageTasks: ImageTextImageTask[]
  modelLabel?: string
  createdAt: string
  updatedAt: string
}
