import Image from "next/image"
import type { PersonaAvatarKey } from "@/lib/audience-personas"

export function PersonaPortrait({ avatar, portraitDataUrl, size = 64, className = "" }: {
  avatar: PersonaAvatarKey
  portraitDataUrl?: string
  size?: number
  className?: string
}) {
  return <Image
    src={portraitDataUrl || `/personas/${avatar}.webp`}
    width={size}
    height={size}
    alt=""
    unoptimized
    className={`shrink-0 rounded-xl bg-white object-contain ${className}`}
    style={{ width: size, height: size }}
  />
}
