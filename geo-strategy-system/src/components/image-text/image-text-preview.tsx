"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { Loader2 } from "lucide-react"
import { IMAGE_TEXT_MAX_PAGE_TEXT_CHARS, imageTextPageTextCount } from "@/lib/image-text/document"
import { buildImageTextHtml } from "@/lib/image-text/template"
import type { ImageTextDocument, ImageTextPage } from "@/types/image-text"
import { imageTextAssetUrl } from "./image-text-client"

type PreviewProps = {
  document: ImageTextDocument; page: ImageTextPage; clientId: string; teamId?: string; showRendered: boolean; wholeImage?: boolean
}

export default function ImageTextPreview(props: PreviewProps) {
  if (props.wholeImage || props.document.generationMode === "whole-image") return <WholeImagePreview {...props} />
  return <LegacyImageTextPreview {...props} />
}

function WholeImagePreview({ document, page, clientId, teamId, showRendered }: PreviewProps) {
  if (showRendered && page.renderedAssetId) return <div className="mx-auto w-full max-w-[440px] overflow-hidden rounded-lg bg-white shadow-sm">
    {/* eslint-disable-next-line @next/next/no-img-element -- The model's complete private image is the final output. */}
    <img src={imageTextAssetUrl(page.renderedAssetId, clientId, teamId)} alt={`第 ${document.pages.findIndex(value => value.id === page.id) + 1} 页：${page.title}`} className="h-auto w-full" />
  </div>
  const count = imageTextPageTextCount(page)
  return <div className="mx-auto w-full max-w-[440px] rounded-lg border border-dashed border-slate-300 bg-white p-5 sm:p-7" aria-label="本页内容方案">
    <div className="mb-5 flex items-center justify-between gap-3 border-b border-slate-100 pb-3"><span className="text-xs font-semibold text-slate-600">内容方案 · 待生成图片</span><span className={`text-xs tabular-nums ${count > IMAGE_TEXT_MAX_PAGE_TEXT_CHARS ? "text-rose-600" : "text-slate-500"}`}>{count}/{IMAGE_TEXT_MAX_PAGE_TEXT_CHARS} 字</span></div>
    {page.goal && <p className="mb-4 text-xs leading-6 text-slate-500">本页目的：{page.goal}</p>}
    <div className="space-y-3"><h3 className="text-lg font-semibold leading-8 text-slate-800">{page.title || "填写本页标题"}</h3>{page.summary && <p className="text-sm leading-7 text-slate-600">{page.summary}</p>}{page.bullets.length > 0 && <ul className="list-disc space-y-2 pl-4 text-sm leading-6 text-slate-600">{page.bullets.map((bullet, index) => <li key={index}>{bullet || "待填写要点"}</li>)}</ul>}</div>
    {Boolean(page.metrics?.length) && <dl className="mt-3 space-y-2 text-sm leading-6 text-slate-600">{page.metrics!.map((metric, index) => <div key={index} className="flex gap-2"><dt>{metric.label}</dt><dd>{metric.value}</dd></div>)}</dl>}
    {Boolean(page.comparison?.length) && <dl className="mt-3 space-y-3 text-sm leading-6 text-slate-600">{page.comparison!.map((row, index) => <div key={index}><dt className="font-medium">{row.label}</dt><dd>{row.values.join(" · ")}</dd></div>)}</dl>}
    <div className="mt-6 border-t border-slate-100 pt-4"><p className="mb-2 text-xs font-medium text-slate-600">画面设想</p><p className="whitespace-pre-wrap text-xs leading-6 text-slate-500">{page.backgroundBrief || "请补充本页需要的画面"}</p></div>
    <p className="mt-5 text-[11px] leading-5 text-slate-400">确认方案后，AI 将文字和画面一起生成成品。</p>
  </div>
}

function LegacyImageTextPreview({ document, page, clientId, teamId, showRendered }: PreviewProps) {
  const container = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(360)
  const [background, setBackground] = useState<{ id: string; data?: string; error?: string } | null>(null)
  const backgroundId = page.backgroundAssetId
  const hasRendered = showRendered && Boolean(page.renderedAssetId)

  useEffect(() => {
    if (!container.current) return
    const observer = new ResizeObserver(entries => setWidth(entries[0].contentRect.width))
    observer.observe(container.current)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!backgroundId || hasRendered) return
    const controller = new AbortController()
    let reader: FileReader | undefined
    void fetch(imageTextAssetUrl(backgroundId, clientId, teamId), { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error("背景读取失败，请重新选择图片")
        const blob = await response.blob()
        if (controller.signal.aborted) return
        reader = new FileReader()
        reader.onload = () => {
          if (!controller.signal.aborted) setBackground({ id: backgroundId, data: String(reader?.result || "") })
        }
        reader.onerror = () => setBackground({ id: backgroundId, error: "背景读取失败，请重新选择图片" })
        reader.readAsDataURL(blob)
      }).catch(failure => {
        if (!controller.signal.aborted) setBackground({ id: backgroundId, error: failure instanceof Error ? failure.message : "背景读取失败" })
      })
    return () => { controller.abort(); if (reader?.readyState === FileReader.LOADING) reader.abort() }
  }, [backgroundId, clientId, teamId, hasRendered])

  const result = useMemo(() => {
    if (hasRendered) return { html: "" }
    if (backgroundId && (background?.id !== backgroundId || !background.data)) {
      return { html: "", error: background?.id === backgroundId ? background.error : undefined, loading: !background?.error || background.id !== backgroundId }
    }
    try {
      return { html: buildImageTextHtml(document, {
        pageIds: [page.id], backgrounds: backgroundId && background?.data ? { [backgroundId]: background.data } : {},
      }) }
    } catch (failure) { return { html: "", error: failure instanceof Error ? failure.message : "请补齐本页内容后预览" } }
  }, [document, page.id, backgroundId, background, hasRendered])

  return <div ref={container} className="relative mx-auto aspect-[3/4] w-full max-w-[440px] overflow-hidden bg-[#F8F6F1] shadow-md">
    {hasRendered ? (
      // Authenticated generated assets are displayed at their original 3:4 ratio.
      // eslint-disable-next-line @next/next/no-img-element
      <img src={imageTextAssetUrl(page.renderedAssetId!, clientId, teamId)} alt={`第 ${document.pages.findIndex(value => value.id === page.id) + 1} 页：${page.title}`} className="h-full w-full object-contain" />
    ) : result.html ? <iframe title={`图文预览：${page.title}`} sandbox="" srcDoc={result.html} tabIndex={-1}
      className="pointer-events-none absolute left-0 top-0 origin-top-left border-0" style={{ width: 1080, height: 1440, transform: `scale(${width / 1080})` }} />
      : <div className="flex h-full flex-col items-center justify-center gap-3 px-7 text-center text-xs leading-6 text-slate-600" role="status">{result.loading && <Loader2 className="h-5 w-5 animate-spin text-blue-600" />}{result.error || "正在加载背景"}</div>}
  </div>
}
