"use client"

import { useState } from "react"
import Image from "next/image"
import { ModuleIcon } from "@/components/ui/module-icon"
import type { MediaChannel } from "@/lib/premium-media/types"

export function MediaMark({ channel, compact = false }: {
  channel: Pick<MediaChannel, "kind" | "iconPath">
  compact?: boolean
}) {
  const [failedUrl, setFailedUrl] = useState<string>()
  const icon = channel.iconPath
  return <span aria-hidden="true" className={`flex shrink-0 items-center justify-center rounded-md border border-slate-100 bg-white p-0.5 ${compact ? "size-6" : "size-9"}`}>
    {icon && icon !== failedUrl
      ? <Image src={icon} alt="" width={32} height={32} unoptimized onError={() => setFailedUrl(icon)} className="size-full object-contain" />
      : <ModuleIcon module={channel.kind === "commercial" ? "commercial" : "media"} className="size-4/5" />}
  </span>
}
