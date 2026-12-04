"use client"

import Image from "next/image"
import { useId, useRef, useState } from "react"
import { ImagePlus, Loader2, Trash2, Upload } from "lucide-react"
import type { SiteImage } from "@/lib/premium-site/types"

const acceptedTypes = new Set(["image/jpeg", "image/png", "image/webp"])
const maxImageBytes = 12 * 1024 * 1024
const buttonClass = "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-md border border-border bg-white px-2.5 py-2 text-xs font-medium transition hover:border-primary hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-50"

export function SiteImageUpload({ label, hint, image, imageBase, imageQuery = "", logo = false, disabled, onUpload, onChange }: {
  label: string
  hint: string
  image?: SiteImage
  imageBase: string
  imageQuery?: string
  logo?: boolean
  disabled: boolean
  onUpload: (file: File) => Promise<SiteImage>
  onChange: (image: SiteImage | undefined) => void
}) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState("")
  const [failedAssetId, setFailedAssetId] = useState("")
  const locked = disabled || uploading

  async function upload(file: File | undefined) {
    if (!file || locked) return
    setError("")
    if (!acceptedTypes.has(file.type)) { setError("请选择 JPG、PNG 或 WebP 图片。"); return }
    if (!file.size || file.size > maxImageBytes) { setError(file.size ? "图片超过 12MB，请压缩后重新选择。" : "这张图片是空文件，请重新选择。"); return }
    setUploading(true)
    try {
      const next = await onUpload(file)
      onChange(next)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "图片上传未完成，请重新选择图片后重试。")
    } finally { setUploading(false) }
  }

  return <section className="space-y-3 rounded-lg border border-border bg-[#fbfdff] p-3" aria-labelledby={`${id}-label`} aria-busy={uploading}>
    <div className="flex items-center justify-between gap-2"><h4 id={`${id}-label`} className="text-sm font-medium">{label}</h4><span className="text-[10px] text-muted-foreground">选填</span></div>
    {image && <div className={`relative overflow-hidden rounded-md border border-border bg-white ${logo ? "h-20 w-20" : "aspect-[16/10] w-full"}`}>
      {failedAssetId === image.assetId ? <p className="flex h-full items-center justify-center px-2 text-center text-[11px] leading-5 text-muted-foreground">图片暂未载入</p> : <Image src={`${imageBase}/${encodeURIComponent(image.assetId)}${imageQuery}`} alt={image.alt || label} fill unoptimized sizes={logo ? "80px" : "280px"} className={logo ? "object-contain p-2" : "object-contain"} onError={() => setFailedAssetId(image.assetId)} />}
    </div>}
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={locked} onClick={() => input.current?.click()} aria-label={`${image ? "替换" : "上传"}${label}`} className={`${buttonClass} ${image ? "" : "min-h-16 w-full border-dashed"}`}>
        {uploading ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : image ? <Upload className="h-3.5 w-3.5" /> : <ImagePlus className="h-4 w-4" />}
        {uploading ? "正在上传…" : image ? "替换图片" : "上传图片"}
      </button>
      {image && <button type="button" disabled={locked} onClick={() => { setError(""); onChange(undefined) }} aria-label={`移除${label}`} className={`${buttonClass} text-rose-700`}><Trash2 className="h-3.5 w-3.5" />移除</button>}
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" disabled={locked} className="hidden" aria-label={`选择${label}文件`} onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; void upload(file) }} />
    </div>
    <p id={`${id}-hint`} className="text-[11px] leading-5 text-muted-foreground">{hint}<br />JPG、PNG 或 WebP，单张不超过 12MB。</p>
    {image && <label className="block text-xs font-medium">图片说明<input aria-label={`${label}说明`} className="geo-control mt-1.5 block px-3 py-2 text-xs font-normal" value={image.alt} maxLength={160} disabled={locked} placeholder={logo ? "例如：企业名称 Logo" : "简要描述图片中的内容"} onChange={event => onChange({ ...image, alt: event.target.value })} /></label>}
    {error && <p className="text-xs leading-5 text-rose-700" role="alert">{error}</p>}
  </section>
}
