import type { GeoMethodologyKey } from "@/types/geo-methodology"

/** Structured text only: images remain asset IDs and HTML is never model output. */
export type ImageTextMode = "single" | "top3"
export type ImageTextGenerationMode = "whole-image" | "template"

export type ImageTextPageKind =
  | "cover" | "capability" | "process" | "case" | "scenarios"
  | "metrics" | "brand" | "comparison" | "checklist" | "conclusion"

export interface ImageTextMetric {
  label: string
  value: string
}

export interface ImageTextBrand {
  name: string
  summary: string
}

export interface ImageTextComparisonRow {
  label: string
  values: [string, string, string]
}

export interface ImageTextPage {
  id: string
  kind: ImageTextPageKind
  title: string
  summary: string
  brandName?: string
  bullets: string[]
  metrics?: ImageTextMetric[]
  comparison?: ImageTextComparisonRow[]
  goal?: string
  sourceText?: string
  backgroundBrief?: string
  backgroundAssetId?: string
  renderedAssetId?: string
  renderHash?: string
}

export interface ImageTextDocument {
  mode: ImageTextMode
  /** Absent on existing documents, which retain template rendering. */
  generationMode?: ImageTextGenerationMode
  methodology?: GeoMethodologyKey
  title: string
  caption: string
  tags: string[]
  brandName: string
  topic: string
  year: number
  pages: ImageTextPage[]
  coverPageId: string
  accentColor: string
  brands?: ImageTextBrand[]
}

export interface ImageTextDocumentContext {
  mode?: ImageTextMode
  generationMode?: ImageTextGenerationMode
  methodology?: GeoMethodologyKey
  brandName?: string
  topic?: string
  year?: number
  accentColor?: string
}
