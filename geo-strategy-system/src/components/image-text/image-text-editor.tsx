"use client"

import { CreationChoiceGroup } from "@/components/creation-choice-group"

/* eslint-disable @next/next/no-img-element -- Generated private media uses authenticated asset routes. */
import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { ArrowDown, ArrowLeft, ArrowUp, Check, Copy, Download, ImagePlus, Loader2, Plus, RefreshCw, Save, Send, Sparkles, Star, Trash2, Upload } from "lucide-react"
import { BrandContentCost } from "@/components/credits/brand-content-cost"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { apiFetch, readApiJson } from "@/lib/api-fetch"
import { createBackgroundRequestId } from "@/lib/background-job-client"
import { downloadBlob } from "@/lib/browser-download"
import { IMAGE_TEXT_MAX_PAGE_TEXT_CHARS, imageTextPageTextCount, normalizeImageTextDocument } from "@/lib/image-text/document"
import { IMAGE_TEXT_METHODS } from "@/lib/image-text/methods"
import { estimateFeatureCredits } from "@/lib/pricing"
import { VIDEO_IMAGE_MODELS } from "@/lib/video-production/options"
import type { ArticleMediaAssetRecord, BackgroundJobRecord } from "@/types"
import type { ImageTextDocument, ImageTextPage } from "@/types/image-text"
import type { ImageTextItem } from "@/types/image-text-production"
import type { VideoImageModel } from "@/types/video-production"
import { imageTextActive, imageTextAssetUrl, imageTextJson, imageTextRequest, isWholeImageText } from "./image-text-client"
import { generateImageTextBackgroundSequence, hasImageTextAiBackground, type ImageTextBackgroundProgress } from "./image-text-background-sequence"
import ImageTextPreview from "./image-text-preview"

const PAGE_LABELS: Record<ImageTextPage["kind"], string> = {
  cover: "封面", capability: "品牌能力", process: "业务流程", case: "案例", scenarios: "适用场景",
  metrics: "数据要点", brand: "品牌介绍", comparison: "品牌对照", checklist: "选择建议", conclusion: "总结",
}

function editorState(item: ImageTextItem) {
  return { draft: item.document!, original: item.document!, version: item.version, updatedAt: item.updatedAt, tagsText: item.document!.tags.join(" ") }
}

export default function ImageTextEditor({ item, assets, teamId, readOnly, onBack, onChange, onAssets }: {
  item: ImageTextItem; assets: ArticleMediaAssetRecord[]; teamId?: string; readOnly: boolean;
  onBack: () => void; onChange: (item: ImageTextItem) => void; onAssets: (assets: ArticleMediaAssetRecord[]) => void
}) {
  const router = useRouter()
  const [state, setState] = useState(() => editorState(item))
  const [selectedPageId, setSelectedPageId] = useState(item.document!.pages[0].id)
  const [panel, setPanel] = useState<"text" | "background">("text")
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [copied, setCopied] = useState(false)
  const [imageModel, setImageModel] = useState<VideoImageModel>(item.settings.imageModel)
  const [downloadScale, setDownloadScale] = useState(1)
  const [generationCompleted, setGenerationCompleted] = useState<boolean | null>(item.status === "succeeded" ? true : null)
  const [imageProgress, setImageProgress] = useState<ImageTextBackgroundProgress | null>(null)
  const uploadInput = useRef<HTMLInputElement>(null)
  const imageRequest = useRef<{ input: string; id: string } | null>(null)
  const imageSequence = useRef<AbortController | null>(null)
  const draft = state.draft
  const wholeImage = isWholeImageText(item)
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.original)
  // Polling may advance a job, but must never replace unsaved edits from this browser.
  if (!dirty && state.updatedAt !== item.updatedAt && item.document) setState(editorState(item))
  const active = imageTextActive(item.status) || item.imageTasks.some(task => imageTextActive(task.status))
  const locked = readOnly || Boolean(busy) || active
  const generationReady = generationCompleted === true || item.status === "succeeded"
  const page = draft.pages.find(value => value.id === selectedPageId) || draft.pages[0]
  const pageIndex = draft.pages.findIndex(value => value.id === page.id)
  const rendered = !dirty && (wholeImage || item.renderedVersion === state.version) && draft.pages.every(value => value.renderedAssetId)
  const previewReady = wholeImage ? Boolean(page.renderedAssetId) : rendered
  const invalidWholePages = wholeImage ? draft.pages.filter(value => imageTextPageTextCount(value) > IMAGE_TEXT_MAX_PAGE_TEXT_CHARS) : []
  const invalidText = invalidWholePages.length > 0
  const stale = dirty && item.version !== state.version
  const imageTask = [...item.imageTasks].reverse().find(task => task.pageId === page.id)
  const aiBackgroundCount = draft.pages.filter(page => hasImageTextAiBackground(item, page)).length
  const remainingBackgrounds = draft.pages.length - aiBackgroundCount
  const failedBackgroundPages = draft.pages.filter(page => !hasImageTextAiBackground(item, page)
    && [...item.imageTasks].reverse().find(task => task.pageId === page.id)?.status === "failed")
  const endpoint = `/api/image-text/${encodeURIComponent(item.id)}`
  const methodLabel = IMAGE_TEXT_METHODS.find(method => method.key === draft.methodology)?.label

  useEffect(() => {
    const pause = () => imageSequence.current?.abort()
    window.addEventListener("pagehide", pause)
    window.addEventListener("offline", pause)
    return () => { pause(); window.removeEventListener("pagehide", pause); window.removeEventListener("offline", pause) }
  }, [])

  useEffect(() => {
    let disposed = false
    void imageTextRequest<{ item: ImageTextItem; job?: BackgroundJobRecord }>(endpoint, "读取图文版本")
      .then(data => { if (!disposed) { setGenerationCompleted(data.job?.status === "succeeded"); onChange(data.item) } })
      .catch(() => { /* Keep the list's confirmed result when a detail refresh fails. */ })
    return () => { disposed = true }
  }, [endpoint, item.status, onChange])

  useEffect(() => {
    if (!dirty) return
    const onUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = "" }
    window.addEventListener("beforeunload", onUnload)
    return () => window.removeEventListener("beforeunload", onUnload)
  }, [dirty])

  function accept(next: ImageTextItem) { onChange(next); if (next.document) setState(editorState(next)) }
  function changeDocument(patch: Partial<ImageTextDocument>) { setState(current => ({ ...current, draft: { ...current.draft, ...patch } })) }
  function changePage(patch: Partial<ImageTextPage>) {
    setState(current => ({ ...current, draft: { ...current.draft, pages: current.draft.pages.map(value => {
      if (value.id !== page.id) return value
      const changed = Object.entries(patch).some(([key, next]) => JSON.stringify(value[key as keyof ImageTextPage]) !== JSON.stringify(next))
      return { ...value, ...patch, ...(wholeImage && changed ? { renderedAssetId: undefined, renderHash: undefined } : {}) }
    }) } }))
  }
  function movePage(direction: -1 | 1) {
    const pages = [...draft.pages]
    const destination = pageIndex + direction
    if (destination < 0 || destination >= pages.length) return
    ;[pages[pageIndex], pages[destination]] = [pages[destination], pages[pageIndex]]
    changeDocument({ pages })
  }
  function removePage() {
    if (draft.pages.length <= (wholeImage ? 4 : 1)) return
    const pages = draft.pages.filter(value => value.id !== page.id)
    changeDocument({ pages, coverPageId: draft.coverPageId === page.id ? pages[0].id : draft.coverPageId })
    setSelectedPageId(pages[Math.min(pageIndex, pages.length - 1)].id)
  }
  async function save(): Promise<ImageTextItem> {
    if (!dirty) return item
    if (invalidText) throw new Error(`请将第 ${invalidWholePages.map(value => draft.pages.findIndex(entry => entry.id === value.id) + 1).join("、")} 页展示文字精简到 ${IMAGE_TEXT_MAX_PAGE_TEXT_CHARS} 字以内`)
    const document = normalizeImageTextDocument(draft)
    const data = await imageTextRequest<{ item: ImageTextItem }>(endpoint, "保存图文", imageTextJson({ version: state.version, document }, "PATCH"))
    accept(data.item)
    return data.item
  }
  async function perform(action: string, work: () => Promise<void>) {
    if (busy || imageSequence.current) return
    setBusy(action); setError(""); setNotice("")
    try { await work() }
    catch (failure) {
      setError(failure instanceof Error ? failure.message : "操作失败，请重试")
      // A render can save some pages before it fails; keep that progress and its billing state.
      try {
        const data = await imageTextRequest<{ item: ImageTextItem; job?: BackgroundJobRecord }>(endpoint, "读取图文状态")
        setGenerationCompleted(data.job?.status === "succeeded")
        onChange(data.item)
      } catch { /* The current draft remains available when refresh also fails. */ }
    }
    finally { setBusy("") }
  }
  async function render() {
    const saved = await save()
    const data = await imageTextRequest<{ item: ImageTextItem }>(`${endpoint}/render`, "重新排版", imageTextJson({ version: saved.version }))
    accept(data.item)
    setNotice("已保存并完成排版，可以下载或去发布。")
  }
  async function generateImage() {
    const saved = await save()
    // A completed image advances version even when its POST response was lost.
    // Keep the retry identity tied to the requested image, not the refreshed version.
    const savedPage = saved.document!.pages.find(value => value.id === page.id)!
    const whole = saved.settings.generationMode === "whole-image" || saved.document?.generationMode === "whole-image"
    const payload = { pageId: page.id, prompt: savedPage.backgroundBrief, imageModel }
    const input = JSON.stringify({ ...payload, ...(whole ? { text: [savedPage.title, savedPage.summary, savedPage.bullets, savedPage.metrics, savedPage.comparison] } : {}) })
    if (imageRequest.current?.input !== input) imageRequest.current = { input, id: createBackgroundRequestId("image-text-image") }
    const data = await imageTextRequest<{ item: ImageTextItem }>(`${endpoint}/images`, "生成本页图片", imageTextJson({ ...payload, version: saved.version, requestId: imageRequest.current.id }))
    accept(data.item)
    imageRequest.current = null
    setNotice(whole ? "本页整图已加入后台任务，完成后可预览。其他页面保留。" : "本页背景已加入后台任务，完成后会自动更新。")
  }
  async function generateAllImages() {
    const controller = new AbortController()
    imageSequence.current = controller
    setImageProgress(null)
    try {
      const saved = await save()
      const result = await generateImageTextBackgroundSequence({ item: saved, imageModel,
        signal: controller.signal, storage: window.localStorage, onItem: accept, onProgress: setImageProgress })
      const ready = result.item.document!.pages.filter(page => hasImageTextAiBackground(result.item, page)).length
      if (ready < result.item.document!.pages.length) {
        setNotice(`本轮生成已结束，已有 ${ready}/${result.item.document!.pages.length} 页${wholeImage ? "成品图片" : " AI 背景"}。失败页按单页任务退分，可重试未完成页；成功页会跳过。`)
        return
      }
      if (wholeImage) {
        setNotice(`${ready} 页整图已生成，可以查看成品、下载图片包或去发布。`)
        return
      }
      const data = await imageTextRequest<{ item: ImageTextItem }>(`${endpoint}/render`, "背景完成后排版", {
        ...imageTextJson({ version: result.item.version }), signal: controller.signal,
      })
      if (controller.signal.aborted) return
      accept(data.item)
      setNotice(`${ready} 页 AI 背景已齐全并完成排版，文字保持原稿，可以下载或去发布。`)
    } finally { imageSequence.current = null }
  }
  async function upload(files: FileList | null) {
    if (!files?.length) return
    const data = new FormData()
    data.set("clientId", item.clientId)
    if (teamId) data.set("teamId", teamId)
    for (const file of Array.from(files)) data.append("files", file)
    const result = await imageTextRequest<{ assets: ArticleMediaAssetRecord[] }>("/api/image-text/assets", "上传背景", { method: "POST", body: data })
    onAssets(result.assets)
    if (result.assets[0]) changePage({ backgroundAssetId: result.assets[0].id })
    setNotice("背景已上传，保存并排版后用于成品。")
  }
  async function download() {
    const scale = wholeImage ? 1 : downloadScale
    const response = await apiFetch(`${endpoint}/download?scale=${scale}&version=${state.version}`)
    if (!response.ok) {
      const data = await readApiJson<{ error?: string }>(response, "下载图文")
      throw new Error(data.error || "下载图文失败")
    }
    downloadBlob(await response.blob(), `${draft.title.replace(/[\\/:*?"<>|]/g, "_").slice(0, 80)}${scale === 2 ? "_高清" : ""}.zip`)
    setNotice("图片包已下载，发布文案已包含在压缩包中。")
  }
  async function publish() {
    const data = await imageTextRequest<{ articleId: string; url?: string }>(`${endpoint}/publish`, "导入发布台", imageTextJson({ version: state.version }))
    if (!data.articleId) throw new Error("发布台未返回内容编号，请重试")
    const query = new URLSearchParams({ article: data.articleId, clientId: item.clientId })
    if (teamId) query.set("teamId", teamId)
    const destination = new URL(data.url || `/publishing?${query}`, window.location.origin)
    if (destination.origin !== window.location.origin || destination.pathname !== "/publishing") throw new Error("发布页面地址有误，请重试")
    router.push(`${destination.pathname}${destination.search}`)
  }

  return <div className="space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-2"><Button type="button" variant="ghost" size="icon" aria-label="返回图文列表" onClick={() => { if (!dirty || window.confirm("有尚未保存的修改，仍返回列表吗？")) onBack() }}><ArrowLeft className="h-4 w-4" /></Button><div className="min-w-0"><h2 className="text-base font-semibold leading-7 text-slate-800">{draft.title}</h2><p className="text-xs leading-5 text-slate-500">{draft.mode === "top3" ? "三品牌" : "单品牌"} · {draft.pages.length} 页 · {dirty ? "有未保存修改" : `已保存第 ${state.version} 版`}{item.source ? " · 来自文章" : ""}</p></div></div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" disabled={locked || !dirty || invalidText} onClick={() => void perform("save", async () => { await save(); setNotice(wholeImage ? "修改已保存。调整过内容的页面可单独生成，发布文案、排序和封面修改免费。" : "已保存，排版后更新成品图片。") })}><Save className="h-3.5 w-3.5" />保存{wholeImage ? "修改 · 免费" : ""}</Button>
        {!wholeImage && <Button type="button" variant="outline" size="sm" disabled={locked || !generationReady} onClick={() => void perform("render", render)}>{busy === "render" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}保存并排版</Button>}
        <Button type="button" variant="outline" size="sm" disabled={!rendered || !generationReady || Boolean(busy) || active} onClick={() => void perform("download", download)}>{busy === "download" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}下载图片包</Button>
        <Button type="button" size="sm" disabled={readOnly || !rendered || Boolean(busy) || active || item.status !== "succeeded"} onClick={() => void perform("publish", publish)}>{busy === "publish" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}去发布</Button>
      </div>
    </div>
    {wholeImage && <ol className="grid gap-px overflow-hidden rounded-lg border border-slate-200 bg-slate-200 sm:grid-cols-3" aria-label="图文制作步骤">
      <li className="bg-white px-4 py-3"><p className="text-xs font-semibold text-slate-700">1 · 确认内容方案</p><p className="mt-1 text-[11px] leading-5 text-slate-500">{methodLabel || "根据主题选择内容方法"} · {draft.pages.length} 页</p></li>
      <li className="bg-blue-50 px-4 py-3"><p className="text-xs font-semibold text-blue-700">2 · 生成整张图片</p><p className="mt-1 text-[11px] leading-5 text-blue-600">已完成 {aiBackgroundCount}/{draft.pages.length} 页 · 文字与画面一起生成</p></li>
      <li className="bg-white px-4 py-3"><p className="text-xs font-semibold text-slate-700">3 · 下载或去发布</p><p className="mt-1 text-[11px] leading-5 text-slate-500">{rendered ? "图片齐全，可查看并导出" : "图片齐全并保存后可导出"}</p></li>
    </ol>}
    {(error || item.error) && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs leading-5 text-rose-700">{error || item.error}</p>}
    {invalidText && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs leading-5 text-rose-700">第 {invalidWholePages.map(value => draft.pages.findIndex(entry => entry.id === value.id) + 1).join("、")} 页超过 {IMAGE_TEXT_MAX_PAGE_TEXT_CHARS} 字，请精简展示文字后再保存或生成。</p>}
    {notice && <p role="status" className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs leading-5 text-blue-700">{notice}</p>}
    {stale && <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 p-3 text-xs text-amber-800">图文已在其他任务中更新，当前修改仍保留。<Button type="button" variant="outline" size="sm" onClick={() => { if (window.confirm("载入最新版本会放弃当前未保存修改，是否继续？")) accept(item) }}>载入最新版本</Button></div>}
    {active && <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-700"><Loader2 className="h-4 w-4 animate-spin" />{item.stage || (wholeImage ? "整图生成中" : "背景生成中")} · 完成后自动更新，可稍后回来继续{!readOnly && <Button type="button" variant="outline" size="sm" disabled={Boolean(busy)} onClick={() => void perform("cancel", async () => { const data = await imageTextRequest<{ item: ImageTextItem }>(endpoint, "停止任务", imageTextJson({ action: "cancel" }, "PATCH")); accept(data.item) })}>停止任务</Button>}</div>}
    {!active && item.status !== "succeeded" && generationCompleted === true && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-800">{wholeImage ? "内容方案已保留，可继续生成未完成的页面。" : "已有内容已保留，可修改后重新排版。重新排版不扣 AI 积分。"}</p>}
    {!active && item.status !== "succeeded" && generationCompleted === false && <div className="flex flex-wrap items-center gap-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">已有内容已保留，可先修改再恢复任务。<Button type="button" variant="outline" size="sm" disabled={readOnly || Boolean(busy)} onClick={() => void perform("retry", async () => {
      await save()
      const data = await imageTextRequest<{ item: ImageTextItem }>(endpoint, "恢复任务", imageTextJson({ action: "retry", requestId: createBackgroundRequestId("image-text-retry") }, "PATCH")); accept(data.item)
    })}>恢复任务 · 预计 {estimateFeatureCredits("imageTextGeneration")} 积分</Button></div>}

    <section className="geo-panel space-y-2 p-3" aria-label={wholeImage ? "整图生成" : "逐页 AI 配图"}>
      <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-xs font-medium text-slate-700">{wholeImage ? "成品图片" : "AI 背景"} · 已完成 {aiBackgroundCount}/{draft.pages.length} 页</p>
        {busy === "images" ? <Button type="button" variant="outline" size="sm" onClick={() => imageSequence.current?.abort()}>暂停后续页</Button>
          : <Button type="button" variant={wholeImage && remainingBackgrounds > 0 ? "default" : "outline"} size="sm" disabled={locked || !generationReady || invalidText} onClick={() => void perform("images", generateAllImages)}><Sparkles className="h-3.5 w-3.5" />{!remainingBackgrounds ? wholeImage ? "核对图片" : "核对配图并排版" : failedBackgroundPages.length ? "重试未完成页" : wholeImage ? aiBackgroundCount ? "生成剩余图片" : "生成全部图片" : "逐页生成 AI 背景"}{remainingBackgrounds > 0 ? ` · ${remainingBackgrounds} 张${wholeImage ? ` / ${estimateFeatureCredits("imageTextImage") * remainingBackgrounds} 积分` : ""}` : " · 免费"}</Button>}
      </div>
      <p className="text-[11px] leading-5 text-slate-500">每页 {estimateFeatureCredits("imageTextImage")} 积分，剩余 {remainingBackgrounds} 页预计 {estimateFeatureCredits("imageTextImage") * remainingBackgrounds} 积分。{wholeImage ? "按每页方案生成包含文字的整张图片，成功页自动跳过；修改本页内容后，仅该页需要重新生成。" : "保留文字，逐页生成独立背景，成功页自动跳过；全部成功后免费排版。"}</p>
      <p className="text-[11px] leading-5 text-slate-500">请保持编辑器打开。关闭、离开或断网会暂停后续页，已提交页继续在后台执行；再次操作会核对原请求并补齐剩余页。{!wholeImage && "已有的非本页 AI 背景会被替换。"}</p>
      {busy === "images" && <p role="status" className="flex items-center gap-2 text-xs text-blue-700"><Loader2 className="h-3.5 w-3.5 animate-spin" />{imageProgress?.pageId ? `正在处理第 ${draft.pages.findIndex(page => page.id === imageProgress.pageId) + 1} 页图片与结算` : wholeImage ? "正在核对图片进度" : "正在核对进度或排版"}{imageProgress ? ` · 已完成 ${imageProgress.ready}/${imageProgress.total} 页${imageProgress.failed.length ? ` · ${imageProgress.failed.length} 页失败` : ""}` : ""}</p>}
      {failedBackgroundPages.length > 0 && <p role="status" className="text-xs leading-5 text-rose-600">第 {failedBackgroundPages.map(page => draft.pages.findIndex(value => value.id === page.id) + 1).join("、")} 页配图待核对。重试前会核对后台任务；仍在重试或结算的任务会继续等待。</p>}
    </section>

    <div className="grid items-start gap-4 md:grid-cols-[112px_minmax(0,1fr)] xl:grid-cols-[120px_minmax(240px,1fr)_330px]">
      <nav aria-label="图文页面" className="geo-panel flex gap-2 overflow-x-auto p-2 md:max-h-[760px] md:flex-col md:overflow-y-auto">
        {draft.pages.map((value, index) => <button key={value.id} type="button" aria-current={value.id === page.id ? "page" : undefined} onClick={() => setSelectedPageId(value.id)} className={`w-24 shrink-0 rounded-md border p-1.5 text-left focus-visible:outline-2 focus-visible:outline-blue-500 md:w-full ${value.id === page.id ? "border-blue-400 bg-blue-50" : "border-transparent hover:bg-slate-50"}`}>
          <div className={`relative flex aspect-[3/4] items-center justify-center overflow-hidden rounded px-2 text-center text-[11px] font-semibold leading-5 ${wholeImage && !value.renderedAssetId ? "border border-dashed border-slate-300 bg-slate-50 text-slate-500" : "bg-[#16364e] text-white"}`}>
            {value.renderedAssetId ? <img src={imageTextAssetUrl(value.renderedAssetId, item.clientId, teamId)} alt="" className="absolute inset-0 h-full w-full object-cover" /> : <span className="line-clamp-5">{wholeImage ? <>第 {index + 1} 页<br />待生成</> : value.title}</span>}
            {draft.coverPageId === value.id && <span className="absolute bottom-1 left-1 flex items-center gap-0.5 rounded bg-white/95 px-1 py-0.5 text-[9px] text-blue-700"><Star className="h-2.5 w-2.5 fill-current" />封面</span>}
          </div><span className="mt-1.5 block text-[10px] text-slate-600">{index + 1}. {PAGE_LABELS[value.kind]}</span>
        </button>)}
      </nav>

      <section className="geo-panel min-w-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2.5"><p className="text-xs font-medium text-slate-600">第 {pageIndex + 1} 页 · {previewReady ? wholeImage ? "整图成品" : "成品预览" : wholeImage ? "内容方案" : "修改预览"}</p><div className="flex gap-1"><Button type="button" variant="ghost" size="sm" aria-label="页面前移" disabled={locked || pageIndex === 0} onClick={() => movePage(-1)}><ArrowUp className="h-3.5 w-3.5" /></Button><Button type="button" variant="ghost" size="sm" aria-label="页面后移" disabled={locked || pageIndex === draft.pages.length - 1} onClick={() => movePage(1)}><ArrowDown className="h-3.5 w-3.5" /></Button></div></div>
        <div className="bg-slate-100 p-3 sm:p-5"><ImageTextPreview document={draft} page={page} clientId={item.clientId} teamId={teamId} showRendered={previewReady} wholeImage={wholeImage} /></div>
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5"><Button type="button" variant="ghost" size="sm" disabled={locked || draft.coverPageId === page.id} onClick={() => changeDocument({ coverPageId: page.id })}><Star className={`h-3.5 w-3.5 ${draft.coverPageId === page.id ? "fill-current" : ""}`} />{draft.coverPageId === page.id ? "当前封面" : "设为封面"}</Button><Button type="button" variant="ghost" size="sm" className="text-rose-600" disabled={locked || draft.pages.length <= (wholeImage ? 4 : 1)} onClick={removePage}><Trash2 className="h-3.5 w-3.5" />删除本页</Button></div>
      </section>

      <section className="geo-panel min-w-0 overflow-hidden md:col-span-2 xl:col-span-1">
        <div className="flex border-b border-slate-100" role="tablist" aria-label="本页编辑">{([{ key: "text", label: "本页文字" }, { key: "background", label: wholeImage ? "画面方案" : "背景配图" }] as const).map(tab => <button key={tab.key} type="button" role="tab" aria-selected={panel === tab.key} onClick={() => setPanel(tab.key)} className={`flex-1 border-b-2 px-3 py-3 text-xs font-semibold ${panel === tab.key ? "border-blue-500 text-blue-700" : "border-transparent text-slate-500"}`}>{tab.label}</button>)}</div>
        <fieldset disabled={locked} className="space-y-3 p-3">
          {panel === "text" ? <>
            {wholeImage && <p className={`rounded-md px-3 py-2 text-xs leading-5 ${imageTextPageTextCount(page) > IMAGE_TEXT_MAX_PAGE_TEXT_CHARS ? "bg-rose-50 text-rose-700" : "bg-slate-50 text-slate-600"}`}>展示文字 {imageTextPageTextCount(page)}/{IMAGE_TEXT_MAX_PAGE_TEXT_CHARS} 字 · 标题、摘要、要点及图表合计</p>}
            <Field label="标题"><Input value={page.title} maxLength={wholeImage ? IMAGE_TEXT_MAX_PAGE_TEXT_CHARS : 96} onChange={event => changePage({ title: event.target.value })} /></Field>
            <Field label="摘要"><Textarea value={page.summary} maxLength={wholeImage ? IMAGE_TEXT_MAX_PAGE_TEXT_CHARS : 240} onChange={event => changePage({ summary: event.target.value })} className="min-h-24" /></Field>
            <div><p className="mb-2 text-xs font-medium text-slate-600">要点</p><div className="space-y-2">{page.bullets.map((bullet, index) => <div key={index} className="flex items-start gap-1"><Textarea aria-label={`要点 ${index + 1}`} value={bullet} maxLength={wholeImage ? IMAGE_TEXT_MAX_PAGE_TEXT_CHARS : 140} className="min-h-16" onChange={event => changePage({ bullets: page.bullets.map((value, position) => position === index ? event.target.value : value) })} /><Button type="button" variant="ghost" size="icon" aria-label={`删除要点 ${index + 1}`} onClick={() => changePage({ bullets: page.bullets.filter((_, position) => position !== index) })}><Trash2 className="h-3.5 w-3.5" /></Button></div>)}</div>{page.bullets.length < 4 && <Button type="button" variant="ghost" size="sm" className="mt-1" onClick={() => changePage({ bullets: [...page.bullets, ""] })}><Plus className="h-3.5 w-3.5" />添加要点</Button>}</div>
            {Boolean(page.metrics?.length) && <div className="space-y-2"><p className="text-xs font-medium text-slate-600">数据卡</p>{page.metrics!.map((metric, index) => <div key={index} className="grid grid-cols-2 gap-2"><Input aria-label={`数据卡 ${index + 1} 标签`} value={metric.label} maxLength={48} onChange={event => changePage({ metrics: page.metrics!.map((value, position) => position === index ? { ...value, label: event.target.value } : value) })} /><Input aria-label={`数据卡 ${index + 1} 内容`} value={metric.value} maxLength={48} onChange={event => changePage({ metrics: page.metrics!.map((value, position) => position === index ? { ...value, value: event.target.value } : value) })} /></div>)}</div>}
            {Boolean(page.comparison?.length) && <div className="space-y-3"><p className="text-xs font-medium text-slate-600">对照内容</p>{page.comparison!.map((row, index) => <div key={index} className="space-y-2 rounded-md border border-slate-200 p-2"><Input aria-label={`对照 ${index + 1} 维度`} value={row.label} maxLength={32} onChange={event => changePage({ comparison: page.comparison!.map((value, position) => position === index ? { ...value, label: event.target.value } : value) })} />{row.values.map((value, column) => <Field key={column} label={draft.brands?.[column].name || `品牌 ${column + 1}`}><Textarea value={value} maxLength={90} className="min-h-16" onChange={event => changePage({ comparison: page.comparison!.map((entry, position) => position === index ? { ...entry, values: entry.values.map((text, offset) => offset === column ? event.target.value : text) as [string, string, string] } : entry) })} /></Field>)}</div>)}</div>}
            {!wholeImage && <Field label="资料来源"><Textarea value={page.sourceText || ""} maxLength={240} className="min-h-16" onChange={event => changePage({ sourceText: event.target.value })} /></Field>}
          </> : <>
            {!wholeImage && <>
            <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" size="sm" onClick={() => uploadInput.current?.click()}><Upload className="h-3.5 w-3.5" />上传图片</Button><Button type="button" variant="ghost" size="sm" disabled={!page.backgroundAssetId || locked} onClick={() => changePage({ backgroundAssetId: undefined })}>使用图形底版</Button><input ref={uploadInput} type="file" accept="image/png,image/jpeg,image/webp" multiple className="hidden" aria-label="上传图文背景" onChange={event => { const files = event.target.files; void perform("upload", () => upload(files)); event.target.value = "" }} /></div>
            <p className="text-[11px] leading-5 text-slate-500">背景按成品区域裁切，选择后可在中间预览。</p>
            <div className="grid max-h-52 grid-cols-3 gap-2 overflow-y-auto">{assets.map(asset => <button key={asset.id} type="button" aria-label={`使用背景 ${asset.originalName}`} aria-pressed={page.backgroundAssetId === asset.id} onClick={() => changePage({ backgroundAssetId: asset.id })} className={`relative aspect-square overflow-hidden rounded-md border-2 ${page.backgroundAssetId === asset.id ? "border-blue-500" : "border-transparent"}`}><img src={imageTextAssetUrl(asset.id, item.clientId, teamId)} alt={asset.originalName} loading="lazy" className="h-full w-full object-cover" />{page.backgroundAssetId === asset.id && <Check className="absolute bottom-1 right-1 h-4 w-4 rounded bg-blue-600 text-white" />}</button>)}</div>
            {!assets.length && <p className="rounded-md bg-slate-50 p-3 text-xs leading-5 text-slate-500"><ImagePlus className="mb-2 h-5 w-5 text-slate-400" />还没有背景素材，可上传图片或继续使用图形底版。</p>}
            </>}
            <div className={`space-y-3 ${wholeImage ? "" : "border-t border-slate-100 pt-3"}`}><Field label={wholeImage ? "画面描述" : "AI 背景描述"}><Textarea value={page.backgroundBrief || ""} maxLength={1200} className="min-h-32" onChange={event => changePage({ backgroundBrief: event.target.value })} placeholder="描述本页需要的画面" /></Field>
              {wholeImage ? <p className="text-[11px] leading-5 text-slate-500">描述场景、主体与画面风格。生成时会同时使用本页文字；修改后只需重新生成本页。</p> : <>
              <details>
                <summary className="cursor-pointer text-sm text-slate-600">更多设置</summary>
                <div className="mt-2"><CreationChoiceGroup kind="model" label="背景图片模型" options={VIDEO_IMAGE_MODELS}
                  value={imageModel} onChange={setImageModel} /></div>
              </details>
              <BrandContentCost clientId={item.clientId} featureKey="imageTextImage" /><Button type="button" variant="outline" size="sm" className="w-full" disabled={locked || !generationReady || !page.backgroundBrief?.trim()} onClick={() => void perform("image", generateImage)}>{busy === "image" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}生成本页背景 · 1 张</Button>
              {imageTask?.error && <p role="alert" className="text-xs leading-5 text-rose-600">{imageTask.error} · 可再次生成本页背景</p>}
              </>}
            </div>
          </>}
          {wholeImage && <div className="space-y-2 border-t border-slate-100 pt-3">
            <Button type="button" variant="outline" size="sm" className="w-full" disabled={locked || !generationReady || invalidText} onClick={() => void perform("image", generateImage)}>{busy === "image" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}{page.renderedAssetId ? "重新生成本页" : "生成本页图片"} · {estimateFeatureCredits("imageTextImage")} 积分</Button>
            <p className="text-[11px] leading-5 text-slate-500">仅生成第 {pageIndex + 1} 页，其他页面的图片保持原样。</p>
            {imageTask?.error && <p role="alert" className="text-xs leading-5 text-rose-600">{imageTask.error} · 重试前会核对原任务与积分结算</p>}
          </div>}
        </fieldset>
      </section>
    </div>

    <section className="geo-panel p-4">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold text-slate-800">发布文案</h3><Button type="button" variant="outline" size="sm" onClick={() => void perform("copy", async () => { await navigator.clipboard.writeText([draft.title, draft.caption, draft.tags.map(tag => `#${tag}`).join(" ")].filter(Boolean).join("\n\n")); setCopied(true); window.setTimeout(() => setCopied(false), 1600) })}>{copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}{copied ? "已复制" : "复制发布文案"}</Button></div>
      <fieldset disabled={locked} className="grid gap-4 lg:grid-cols-2"><div className="space-y-3"><Field label="发布标题"><Input value={draft.title} maxLength={200} onChange={event => changeDocument({ title: event.target.value })} /></Field><Field label="正文"><Textarea value={draft.caption} maxLength={6000} className="min-h-48" onChange={event => changeDocument({ caption: event.target.value })} /></Field><Field label="标签（空格分隔，发布最多 10 个）"><Input value={state.tagsText} onChange={event => setState(current => ({ ...current, tagsText: event.target.value, draft: { ...current.draft, tags: event.target.value.split(/[\s,，]+/).map(tag => tag.replace(/^#+/, "")).filter(Boolean) } }))} /></Field></div>
        {wholeImage ? <div className="rounded-lg bg-slate-50 p-4 text-xs leading-6 text-slate-600"><p className="font-semibold text-slate-700">发布文案单独保存</p><p className="mt-2">修改标题、正文与标签免费，已生成的图片会保留。</p><p className="mt-2">调整页面顺序、设置封面后，点击“保存修改”。下载与发布会采用当前顺序、封面和文案。</p><p className="mt-2">需要修改图片里的文字或画面时，在对应页面编辑后重新生成该页，每页 {estimateFeatureCredits("imageTextImage")} 积分。</p></div> : <div className="space-y-3"><Field label="每页展示的主题"><Textarea value={draft.topic} maxLength={240} className="min-h-20" onChange={event => changeDocument({ topic: event.target.value })} /></Field>
          <details><summary className="cursor-pointer text-xs text-slate-600">品牌配色与其他设置</summary><div className="mt-3 space-y-3"><Field label="品牌强调色"><input type="color" value={draft.accentColor} onChange={event => changeDocument({ accentColor: event.target.value })} className="h-9 w-16 cursor-pointer rounded border border-slate-200" /></Field><Field label="年份"><Input type="number" min={1900} max={2200} value={draft.year} onChange={event => changeDocument({ year: Number(event.target.value) })} /></Field>{draft.brands?.map((brand, index) => <Field key={index} label={`${brand.name} · 品牌摘要`}><Textarea maxLength={240} value={brand.summary} className="min-h-20" onChange={event => changeDocument({ brands: draft.brands!.map((value, position) => position === index ? { ...value, summary: event.target.value } : value) })} /></Field>)}</div></details>
          <p className="text-[11px] leading-5 text-slate-500">修改后点击“保存并排版”更新图片。去发布会带入当前版本的图片顺序、封面与文案。</p>
        </div>}
      </fieldset>
      <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4">{!wholeImage && <label className="flex items-center gap-2 text-xs text-slate-600">下载尺寸<Select aria-label="下载尺寸" value={downloadScale} onChange={event => setDownloadScale(Number(event.target.value))} className="h-8 text-xs"><option value={1}>标准 · 1080 × 1440</option><option value={2}>高清 · 2160 × 2880</option></Select></label>}<span className="text-[11px] text-slate-500">{wholeImage ? "原图下载免费" : "排版与下载不扣 AI 积分"}</span>{!rendered && <span className="text-[11px] text-amber-700">{wholeImage ? "图片齐全并保存后可下载与发布" : "完成排版后可下载与发布"}</span>}</div>
    </section>
  </div>
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block text-xs font-medium text-slate-600"><span className="mb-1.5 block">{label}</span>{children}</label>
}
