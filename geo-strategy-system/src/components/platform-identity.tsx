import Image from "next/image"
import { FileText, Globe, LayoutGrid, WandSparkles } from "lucide-react"
import { resolveSourcePlatformByName } from "@/lib/source-platform-registry"
import { cn } from "@/lib/utils"
import logos from "./publishing/platform-logos.json"

const assets: Record<string, string> = {
  ...logos,
  Instagram: "/publishing/platforms/Instagram.svg",
  TikTok: "/publishing/platforms/TikTok.svg",
}
const byKey = new Map(Object.keys(assets).map(id => [id.toLowerCase(), id]))
const formatBrands: Record<string, string> = {
  sohu: "SouHuHao",
  toutiao: "TouTiaoHao",
  netease: "WangYiHao",
  wechat: "WeiXinGongZhongHao",
  wechatchannels: "ShiPinHao",
  "视频号": "ShiPinHao",
  "微信视频号": "ShiPinHao",
  weibo: "XinLangWeiBo",
  reels: "Instagram",
}
const formatNames: Record<string, string> = {
  auto: "自动适配", universal: "通用文章", officialSite: "官网",
  wechatChannels: "视频号", reels: "Reels", tiktok: "TikTok", other: "其他平台",
}

function brandKey(value: string) {
  const key = value.trim().toLowerCase()
  const source = resolveSourcePlatformByName(key)?.key || key
  return byKey.get(key) || byKey.get(source) || (Object.hasOwn(formatBrands, source) ? formatBrands[source] : undefined)
}

interface PlatformProps {
  platform: string
  label?: string
  size?: "xs" | "sm" | "md"
  className?: string
}

const sizes = { xs: "size-5", sm: "size-6", md: "size-8" }

export function PlatformMark({ platform, label, size = "sm", className }: PlatformProps) {
  const id = brandKey(platform) || (label ? brandKey(label) : undefined)
  const src = id && assets[id]
  const Fallback = platform === "auto" ? WandSparkles : platform === "universal" ? FileText : platform === "other" ? LayoutGrid : Globe
  return <span aria-hidden="true" data-platform={platform} className={cn("relative inline-flex shrink-0 items-center justify-center rounded-md", sizes[size], className)}>
    {src
      ? <Image src={src} alt="" width={40} height={40} className="size-full rounded-[inherit] object-contain" unoptimized />
      : <Fallback className="size-4/5 text-slate-500" strokeWidth={1.7} />}
    {id === "DEMO_CSDN" && <span className="absolute -bottom-0.5 -right-0.5 rounded-sm bg-blue-700 px-0.5 text-[9px] leading-tight text-white">演</span>}
  </span>
}

export function PlatformIdentity({ platform, label, size = "sm", className }: PlatformProps) {
  const name = label || (Object.hasOwn(formatNames, platform) ? formatNames[platform] : undefined) || resolveSourcePlatformByName(platform)?.name || platform
  return <span className={cn("inline-flex min-w-0 items-center gap-2 align-middle", className)}>
    <PlatformMark platform={platform} label={name} size={size} />
    <span className="min-w-0 break-words">{name}</span>
  </span>
}
