"use client"

import type { Ref } from "react"
import { Bot } from "lucide-react"

export function TutuWindowButton({ onOpen, floating = false, ref }: {
  onOpen: (trigger: HTMLButtonElement) => void
  ref?: Ref<HTMLButtonElement>
  floating?: boolean
}) {
  return <button ref={ref} type="button" onClick={event => onOpen(event.currentTarget)}
    aria-haspopup="dialog" aria-label={floating ? "打开途途" : undefined}
    className={floating
      ? "no-print fixed bottom-5 right-16 z-40 inline-flex min-h-11 items-center gap-2 rounded-full border border-white/30 bg-[#0958d9] px-4 text-sm font-semibold text-white shadow-lg hover:bg-[#0748b2] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 sm:bottom-7 sm:right-[4.5rem]"
      : "mt-5 inline-flex min-h-11 items-center gap-2 rounded-lg border border-white/60 px-4 text-sm font-semibold text-white hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"}>
    <Bot aria-hidden="true" className="h-4 w-4" />{floating ? "途途" : "和途途聊聊"}
  </button>
}
