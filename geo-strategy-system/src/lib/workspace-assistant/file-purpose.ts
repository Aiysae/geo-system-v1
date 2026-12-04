import type { FileKind } from "@/lib/premium-card/types"

export const materialExtensions = [".doc",".docx",".xlsx",".csv",".pdf",".txt",".md",".jpg",".jpeg",".png",".webp"]
export const assistantFileTypes = [...materialExtensions,".pptx",".wav",".mp3",".m4a",".ogg",".flac",".webm",".mp4",".mov"].join(",")
export type FilePurpose = "knowledge" | "portrait" | "recording" | "card" | "vocabulary" | "article" | "publishing" | "imageText"
type FileLike = { name: string; type: string; size: number }
const image = /\.(?:jpe?g|png|webp)$/iu
const audio = /\.(?:mp3|wav|m4a|ogg|flac)$/iu

export function filePurpose(text: string, files: FileLike[]): FilePurpose {
  if (/请问|如果|假如|能不能|能否|别(?:去|再|上传|导入)|不要|不用|先不|怎么|如何|[？?]/u.test(text)) throw new Error("文件仍在输入框。要发送时请写明文件要交给哪个模块。")
  const topics: [FilePurpose, boolean][] = [
    ["portrait", /(?:画像|客群).{0,65}(?:头像|形象图)|(?:头像|形象图).{0,65}(?:画像|客群)/u.test(text)],
    ["publishing", /发布(?:素材|库|用)|分发素材|素材.{0,6}(?:发布库|分发)/u.test(text)],
    ["imageText", /图文(?:背景|素材|配图)|图卡(?:背景|素材)|背景图.{0,7}图文/u.test(text)],
    ["article", /文章(?:配图|插图|批次|图片素材)|批次(?:配图|插图)|稿件配图/u.test(text)],
    ["vocabulary", /(?:品牌)?词库|品牌词表|关键词表/u.test(text)],
    ["card", /(?:员工|企业)?名片(?:素材|附件|资料|文件)|全景图|产品海报|报价单.{0,8}名片/u.test(text)],
    ["recording", /会议(?:录音|音频|纪要)|签约录音|录音(?:文件|转写|纪要)|上传.{0,8}录音|开始录音|现场录音|录制会议/u.test(text)],
    ["knowledge", /知识库|企业资料(?:库|导入)|提取资料|提取.{0,8}(?:画像|受众)|整理.{0,12}画像/u.test(text)],
  ]
  const found = topics.filter(([,yes])=>yes)
  if (found.length > 1) throw new Error("请分次发送不同用途的文件，并在每次写明文件用途。")
  if (found.length) return found[0][0]
  if (/配图|素材|名片|词库|发布|背景|录音|音频/u.test(text)) throw new Error("请指定文件用途，如品牌词库、文章配图、图文背景、名片附件、会议录音或发布素材。")
  if (files.some(f=>!materialExtensions.some(ext=>f.name.toLowerCase().endsWith(ext)))) throw new Error("请写明用途，如“上传会议录音”“上传名片附件”或“放入发布素材库”。")
  if (/^(?:请)?(?:导入|上传)?这(?:份|些|批)?(?:资料|文件)?[。！!]?$/u.test(text) && files.some(f=>image.test(f.name)||/\.csv$/iu.test(f.name)))
    throw new Error("请写明这份文件用于知识库、品牌词库、文章配图、图文背景或发布素材。")
  return "knowledge"
}

export function portraitName(text: string) {
  const quoted = [...text.matchAll(/[《「“]([^》」”]+)[》」”]/gu)].map(match => match[1].trim())
  if (quoted.length === 1 && quoted[0].length <= 160) return quoted[0]
  if (!quoted.length) {
    const name = /(?:给|把|为|将)(?:客群画像|客户画像|用户画像|画像|客群)?\s*([^，。；《》]{1,45}?)(?:的(?:客群画像|客户画像|用户画像|画像))?(?:的头像|(?:更换|替换|更新|换个|换一张|换)(?:一下)?头像)/u.exec(text)?.[1]?.trim().replace(/的$/u,"")
    if (name && !/^(?:这个|当前|这张|这个客群|这个画像|画像|客群)$/u.test(name)) return name
  }
  throw new Error("请写明一份已保存的客群画像，例如“给画像《采购负责人》更换头像”。")
}
export function officeFileKind(purpose: "recording"|"card", file: FileLike, text: string): FileKind {
  if (purpose === "recording" && (file.type.startsWith("audio/") || audio.test(file.name) || /\.webm$/iu.test(file.name))) return "recording"
  if (purpose === "card") {
    if (image.test(file.name)) return /全景/u.test(text) ? "panorama" : "poster"
    if (/\.pdf$/iu.test(file.name)) return /报价/u.test(text) ? "quote" : "pdf"
    if (/\.pptx$/iu.test(file.name)) return "ppt"
    if (/\.(?:webm|mp4)$/iu.test(file.name)) return "video"
  }
  throw new Error(purpose === "recording" ? "请附上 WAV、MP3、M4A、Ogg、FLAC 或 WebM 录音。" : "名片素材支持图片、PDF、PPTX 和 MP4/WebM 视频。")
}
