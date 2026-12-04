"use client"

import Image from "next/image"
import { Cpu, Network } from "lucide-react"
import { getModelLabel, MODEL_BRANDS, resolveModelBrand } from "@/lib/model-identity"
import { cn } from "@/lib/utils"

export interface ModelAvatarProps {
  model: string
  provider?: string
  label?: string
  size?: "xs" | "sm" | "md" | "lg"
  className?: string
  /** Set when a visible model name already accompanies the icon. */
  decorative?: boolean
}

const SIZE_CLASS: Record<NonNullable<ModelAvatarProps["size"]>, string> = {
  xs: "h-5 w-5 rounded-[5px] p-0.5",
  sm: "h-6 w-6 rounded-md p-0.5",
  md: "h-8 w-8 rounded-lg p-1",
  lg: "h-10 w-10 rounded-[10px] p-1.5",
}

export default function ModelAvatar({ model, provider, label, size = "sm", className, decorative = false }: ModelAvatarProps) {
  const brand = resolveModelBrand(model, provider)
  const identity = brand ? MODEL_BRANDS[brand] : undefined
  const name = label || getModelLabel(model, provider)
  const isChannel = model === "relay" || model.startsWith("gateway:") || model === "openai-compatible" || model === "bai"
  const FallbackIcon = isChannel ? Network : Cpu
  const description = identity ? name : `${name}（通用${isChannel ? "渠道" : "模型"}图标，非官方标识）`

  return (
    <span
      className={cn("geo-model-avatar inline-flex shrink-0 items-center justify-center text-slate-500", SIZE_CLASS[size], className)}
      data-model-brand={brand || "generic"}
      title={description}
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : description}
      aria-hidden={decorative || undefined}
    >
      {identity ? <Image
        src={identity.logo}
        alt=""
        width={40}
        height={40}
        className="h-full w-full object-contain"
        loading="lazy"
        unoptimized
      /> : <FallbackIcon className="h-full w-full" strokeWidth={1.75} aria-hidden="true" />}
    </span>
  )
}
