import type { SourceOption, SourceVersion } from "@/lib/premium-public/types"

export const resourceKinds = { panorama: "VR 全景", poster: "产品海报", video: "产品视频", pdf: "PDF 资料", quote: "报价单", ppt: "演示文稿" } as const
export type ResourceKind = keyof typeof resourceKinds
export type FileKind = ResourceKind | "recording" | "recap"
export type FileInfo = { id: string; kind: FileKind; title: string; mime: string; bytes: number; seconds: number | null }
export type CardSettings = { id: string; revision: number; enabled: boolean; name: string; role: string; greeting: string;
  contact: string; sources: SourceVersion[]; files: string[] }
export type PublicFile = Pick<FileInfo, "id" | "title" | "mime"> & { kind: ResourceKind }
export type PublicCard = Pick<CardSettings, "id" | "name" | "role" | "greeting" | "contact"> & { files: PublicFile[] }
export type OfficeJob = { id: string; requestId: string; kind: "meeting" | "presentation"; title: string;
  status: "reserved" | "settled" | "released"; phase: string; createdAt: string; fileId: string | null }
export type ManageView = { cards: CardSettings[]; sources: SourceOption[]; files: FileInfo[]; jobs: OfficeJob[]; uploads:{id:string;bytes:number}[]; storage:{used:number;limit:number} }
export type CardReply = { status: "pending" | "answered" | "handoff"; text: string; files: PublicFile[]; audio: boolean }
export type Slide = { title: string; bullets: string[] }
export type Recap = { summary: string; decisions: string[]; actions: string[] }
export const uploadChunk = 4 * 1024 * 1024
export const maxFileSize = 100_000_000
export const maxMeetingSeconds = 120 * 60
