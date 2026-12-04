"use client"

import { ChevronDown, Download, FileText, Images } from "lucide-react"
import Image from "next/image"
import { useState } from "react"
import { SiteMarkdown } from "@/components/premium-site/site-markdown"
import type { AssistantOutput } from "@/lib/workspace-assistant/types"

export function ImageTextDownload({ output }: { output: AssistantOutput }) {
  if (output.kind !== "imageText" || !output.version) return null
  return <a download href={`/api/image-text/${encodeURIComponent(output.id)}/download?version=${output.version}`}
    className="inline-flex items-center gap-2 rounded-md py-2 text-sm font-medium text-blue-800 underline-offset-4 hover:underline">
    <Download aria-hidden="true" className="size-4 shrink-0" />下载图文和发布文案（ZIP）
  </a>
}

export default function OutputPreview({ output, number, canDownload }: { output: AssistantOutput; number: number; canDownload: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const article = output.kind === "article"
  const Icon = article ? FileText : Images
  return <><details onToggle={event => setExpanded(event.currentTarget.open)} className="group mt-3 min-w-0 overflow-hidden rounded-xl border border-blue-100 bg-white text-sm shadow-sm">
    <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 p-3 hover:bg-blue-50/60 [&::-webkit-details-marker]:hidden">
      <Icon aria-hidden="true" className="h-5 w-5 shrink-0 text-[#0958d9]" />
      <span className="min-w-0 flex-1"><span className="block text-xs text-slate-500">{article ? `文章 ${number}` : "图文"}{output.version ? ` · 第 ${output.version} 版` : ""}</span>
        <span className="mt-1 block break-words font-semibold text-slate-900">{output.title}</span></span>
      <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-500 group-open:rotate-180" />
    </summary>
    {expanded && <div className="min-w-0 border-t border-blue-100 p-4">
      {output.markdown && <SiteMarkdown>{output.markdown}</SiteMarkdown>}
      {output.images?.map((url, index) => <Image key={`${index}-${url}`} src={url} unoptimized width={900} height={1200} referrerPolicy="no-referrer" className="mt-3 h-auto w-full rounded-lg" alt={`${output.title} · 第 ${index + 1} 张`} />)}
    </div>}
  </details>{canDownload && <ImageTextDownload output={output} />}</>
}
