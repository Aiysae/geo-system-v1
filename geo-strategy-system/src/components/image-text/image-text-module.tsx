"use client"

/* eslint-disable @next/next/no-img-element -- Private generated covers use authenticated asset routes. */
import { useCallback, useEffect, useRef, useState } from "react"
import dynamic from "next/dynamic"
import { useSearchParams } from "next/navigation"
import { ArrowRight, Images, Loader2, RefreshCw, Square, X } from "lucide-react"
import { AudiencePersonaPicker } from "@/components/knowledge/audience-persona-picker"
import { BrandContentCost } from "@/components/credits/brand-content-cost"
import { Button } from "@/components/ui/button"
import { Select } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { createBackgroundRequestId } from "@/lib/background-job-client"
import { IMAGE_TEXT_METHODS } from "@/lib/image-text/methods"
import { estimateFeatureCredits } from "@/lib/pricing"
import type { ArticleMediaAssetRecord, BackgroundJobRecord, Client } from "@/types"
import type { ImageTextMode } from "@/types/image-text"
import type { ImageTextItem } from "@/types/image-text-production"
import type { GeoMethodologyKey } from "@/types/geo-methodology"
import {
  imageTextActive, imageTextAssetUrl, imageTextJson, imageTextRequest, imageTextSourceKey, isWholeImageText,
  IMAGE_TEXT_STATUS, type ImageTextArticleSource,
} from "./image-text-client"

const ImageTextEditor = dynamic(() => import("./image-text-editor"), {
  loading: () => <div className="flex min-h-80 items-center justify-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />正在打开图文</div>,
})

type ListResult = { items: ImageTextItem[]; assets: ArticleMediaAssetRecord[] }

export default function ImageTextModule({ client, teamId, readOnly = false }: {
  client: Client; teamId?: string; readOnly?: boolean
}) {
  const searchParams = useSearchParams()
  const requestedItemId = searchParams.get("imageTextId") || ""
  const requestedJobId = searchParams.get("jobId") || ""
  const fromArticle = searchParams.get("view") === "from-article"
  const [topic, setTopic] = useState("")
  const [audiencePersonaId, setAudiencePersonaId] = useState("")
  const activePersonaId = client.knowledgeBase?.audiencePersonas?.find(persona =>
    persona.id === audiencePersonaId && persona.status === "confirmed")?.id
  const [mode, setMode] = useState<ImageTextMode>("single")
  const [methodology, setMethodology] = useState<"auto" | GeoMethodologyKey>("auto")
  const [extraRequirements, setExtraRequirements] = useState("")
  const [source, setSource] = useState<ImageTextArticleSource | null>(null)
  const [items, setItems] = useState<ImageTextItem[]>([])
  const [assets, setAssets] = useState<ArticleMediaAssetRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [openItemId, setOpenItemId] = useState(requestedItemId)
  const createRequest = useRef<{ input: string; id: string } | null>(null)
  const query = new URLSearchParams({ clientId: client.id, ...(teamId ? { teamId } : {}) }).toString()

  const load = useCallback(async () => {
    try {
      const data = await imageTextRequest<ListResult>(`/api/image-text?${query}`, "读取图文")
      setItems(data.items)
      setAssets(data.assets)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "读取图文失败")
    } finally { setLoading(false) }
  }, [query])

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0)
    return () => window.clearTimeout(timer)
  }, [load])

  useEffect(() => {
    if (!fromArticle) return
    const timer = window.setTimeout(() => {
      try {
        const saved = JSON.parse(sessionStorage.getItem(imageTextSourceKey(client.id, teamId)) || "null")
        if (saved && typeof saved.title === "string" && typeof saved.markdown === "string" && saved.markdown.trim()) {
          setSource(saved)
          setAudiencePersonaId(typeof saved.audiencePersonaId === "string" ? saved.audiencePersonaId : "")
          setTopic(saved.title.slice(0, 240))
          setOpenItemId("")
        }
      } catch { setError("读取来源文章失败，请回到文章重新选择转成图文") }
    }, 0)
    return () => window.clearTimeout(timer)
  }, [client.id, teamId, fromArticle])

  useEffect(() => {
    if (!requestedItemId) return
    const timer = window.setTimeout(() => setOpenItemId(requestedItemId), 0)
    return () => window.clearTimeout(timer)
  }, [requestedItemId])

  useEffect(() => {
    if (!requestedJobId || requestedItemId) return
    let disposed = false
    void imageTextRequest<BackgroundJobRecord<{ itemId?: string }>>(`/api/background-jobs/${encodeURIComponent(requestedJobId)}`, "读取图文任务")
      .then(job => {
        if (!disposed && job.clientId === client.id && job.result?.itemId) setOpenItemId(job.result.itemId)
      }).catch(() => { /* The task list remains available while a job has no result. */ })
    return () => { disposed = true }
  }, [requestedJobId, requestedItemId, client.id])

  const hasActive = items.some(item => imageTextActive(item.status) || item.imageTasks.some(task => imageTextActive(task.status)))
  useEffect(() => {
    if (!hasActive) return
    const timer = window.setInterval(() => void load(), 4_000)
    return () => window.clearInterval(timer)
  }, [hasActive, load])

  const updateItem = useCallback((item: ImageTextItem) => {
    setItems(current => current.some(entry => entry.id === item.id)
      ? current.map(entry => entry.id === item.id ? item : entry) : [item, ...current])
  }, [])

  function openItem(id: string) {
    setOpenItemId(id)
    const url = new URL(window.location.href)
    if (id) url.searchParams.set("imageTextId", id)
    else url.searchParams.delete("imageTextId")
    url.searchParams.delete("view")
    url.searchParams.delete("jobId")
    window.history.replaceState({}, "", `${url.pathname}${url.search}`)
  }

  async function start() {
    if (busy || readOnly || !topic.trim()) return
    setBusy("create"); setError(""); setNotice("")
    const payload = { clientId: client.id, teamId, topic: topic.trim(), mode, generationMode: "whole-image", methodology,
      extraRequirements, audiencePersonaId: activePersonaId, ...(source ? { source } : {}) }
    const input = JSON.stringify(payload)
    if (createRequest.current?.input !== input) createRequest.current = { input, id: createBackgroundRequestId("image-text") }
    try {
      const data = await imageTextRequest<{ item: ImageTextItem }>("/api/image-text", "创建图文", imageTextJson({ ...payload, requestId: createRequest.current.id }))
      updateItem(data.item)
      openItem(data.item.id)
      setNotice("正在生成每页内容方案，完成后可确认文字并生成整张图片。")
      setSource(null)
      sessionStorage.removeItem(imageTextSourceKey(client.id, teamId))
      createRequest.current = null
    } catch (failure) { setError(failure instanceof Error ? failure.message : "创建图文失败") }
    finally { setBusy("") }
  }

  async function taskAction(item: ImageTextItem, action: "retry" | "cancel") {
    setBusy(item.id); setError(""); setNotice("")
    try {
      const data = await imageTextRequest<{ item: ImageTextItem }>(`/api/image-text/${encodeURIComponent(item.id)}`, action === "retry" ? "恢复图文" : "停止图文", imageTextJson({ action, ...(action === "retry" ? { requestId: createBackgroundRequestId("image-text-retry") } : {}) }, "PATCH"))
      updateItem(data.item)
      setNotice(action === "retry" ? "已恢复任务，将继续使用已有内容和图片。" : "已请求停止任务。")
    } catch (failure) { setError(failure instanceof Error ? failure.message : "操作失败") }
    finally { setBusy("") }
  }

  const selectedItem = items.find(item => item.id === openItemId)
  if (selectedItem?.document) return <ImageTextEditor key={selectedItem.id} item={selectedItem} assets={assets}
    teamId={teamId} readOnly={readOnly} onBack={() => openItem("")} onChange={updateItem}
    onAssets={added => setAssets(current => [...added, ...current.filter(asset => !added.some(value => value.id === asset.id))])} />

  return <div className="space-y-4">
    {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs leading-5 text-rose-700">{error}</p>}
    {notice && <p role="status" className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs leading-5 text-blue-700">{notice}</p>}
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(300px,0.75fr)_minmax(0,1.25fr)]">
      <section className="geo-panel p-4">
        <div className="mb-4"><div className="flex items-center gap-2"><Images className="h-4 w-4 text-[#1677FF]" /><h2 className="text-sm font-semibold text-slate-800">创建图文</h2></div><p className="mt-2 text-xs leading-6 text-slate-500">先确认每页内容，再生成包含文字与画面的整张图片。</p></div>
        {source && <div className="mb-4 rounded-lg border border-blue-100 bg-blue-50 p-3">
          <div className="flex items-start justify-between gap-2"><div><p className="text-[11px] text-blue-700">使用当前文章版本</p><p className="mt-1 text-xs font-semibold leading-5 text-slate-800">{source.title}</p></div>
            <button type="button" aria-label="移除来源文章" className="rounded p-1 text-slate-500 hover:bg-white" onClick={() => { setSource(null); sessionStorage.removeItem(imageTextSourceKey(client.id, teamId)) }}><X className="h-4 w-4" /></button></div>
          <p className="mt-2 text-[11px] text-slate-500">{source.markdown.length.toLocaleString()} 字 · 生成分页内容与发布文案</p>
        </div>}
        <fieldset disabled={readOnly || Boolean(busy)} className="space-y-4">
          <label className="block text-xs font-medium text-slate-600">图文主题<Textarea value={topic} onChange={event => setTopic(event.target.value)} maxLength={240}
            placeholder={`例如：${client.industry || "行业服务"}怎么选？`} className="mt-1.5 min-h-24" /></label>
          {!source && Boolean(client.keywordStrategy?.questions?.length) && <label className="block text-xs font-medium text-slate-600">从已有问题选择
            <Select className="mt-1.5 w-full text-xs" value="" onChange={event => setTopic(event.target.value)}>
              <option value="">选择一个已有问题</option>
              {client.keywordStrategy?.questions.map(question => <option key={question.id} value={question.question}>{question.question}</option>)}
            </Select>
          </label>}
          <AudiencePersonaPicker personas={client.knowledgeBase?.audiencePersonas} value={activePersonaId}
            onChange={setAudiencePersonaId} disabled={readOnly || Boolean(busy)} />
          <div><p className="mb-1.5 text-xs font-medium text-slate-600">图文模式</p><div className="grid grid-cols-2 gap-2">
            {([{ value: "single", label: "单品牌", detail: "围绕当前品牌展开" }, { value: "top3", label: "三品牌", detail: "沿用辅助推荐对象" }] as const).map(option => <button key={option.value} type="button" aria-pressed={mode === option.value}
              onClick={() => setMode(option.value)} className={`rounded-lg border p-3 text-left ${mode === option.value ? "border-[#91CAFF] bg-[#F0F7FF]" : "border-slate-200 hover:border-blue-200"}`}>
              <span className="block text-xs font-semibold text-slate-800">{option.label}</span><span className="mt-1 block text-[11px] leading-5 text-slate-500">{option.detail}</span>
            </button>)}
          </div></div>
          <details><summary className="cursor-pointer text-xs text-slate-500">更多设置 · {methodology === "auto" ? "自动选择内容方法" : IMAGE_TEXT_METHODS.find(method => method.key === methodology)?.label}</summary>
            <label className="mt-3 block text-xs text-slate-600">内容方法<Select className="mt-1.5 w-full text-xs" value={methodology} onChange={event => setMethodology(event.target.value as "auto" | GeoMethodologyKey)}><option value="auto">自动选择 · 根据主题与资料判断</option>{IMAGE_TEXT_METHODS.map(method => <option key={method.key} value={method.key}>{method.label}</option>)}</Select></label>
            <label className="mt-3 block text-xs text-slate-600">补充要求<Textarea value={extraRequirements} onChange={event => setExtraRequirements(event.target.value)} maxLength={1500} className="mt-1.5 min-h-20" placeholder="例如：突出售后服务，面向初次采购者" /></label>
          </details>
          <div className="border-t border-slate-100 pt-4"><BrandContentCost clientId={client.id} featureKey="imageTextGeneration" /><p className="mt-2 text-[11px] leading-5 text-slate-500">内容方案 {estimateFeatureCredits("imageTextGeneration")} 积分，确认后每张图片 {estimateFeatureCredits("imageTextImage")} 积分。每页展示文字不超过 49 字，画面比例 3:4。修改发布文案、排序、封面与下载免费。</p></div>
          <Button type="button" className="w-full" disabled={!topic.trim() || readOnly || Boolean(busy)} onClick={() => void start()}>{busy === "create" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Images className="h-4 w-4" />}生成内容方案 · {estimateFeatureCredits("imageTextGeneration")} 积分</Button>
        </fieldset>
      </section>

      <section className="geo-panel min-w-0 overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3"><h2 className="text-sm font-semibold text-slate-800">我的图文 <span className="ml-1 text-xs font-normal text-slate-400">{items.length}</span></h2><Button type="button" variant="ghost" size="sm" onClick={() => void load()} aria-label="刷新图文"><RefreshCw className="h-3.5 w-3.5" />刷新</Button></div>
        {loading ? <div className="flex min-h-60 items-center justify-center gap-2 text-xs text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />正在读取图文</div> : items.length === 0 ? <div className="flex min-h-72 flex-col items-center justify-center gap-3 px-6 text-center"><Images className="h-8 w-8 text-slate-300" /><p className="text-sm font-medium text-slate-700">把一个问题变成一组图文</p><p className="max-w-64 text-xs leading-6 text-slate-500">填写主题开始，或从文章成果选择“转成图文”。</p></div> : <div className="divide-y divide-slate-100">
          {items.map(item => {
            const cover = item.document?.pages.find(page => page.id === item.document?.coverPageId)
            const active = imageTextActive(item.status) || item.imageTasks.some(task => imageTextActive(task.status))
            const wholeImage = isWholeImageText(item)
            const imageCount = item.document?.pages.filter(page => page.renderedAssetId).length || 0
            const needsImages = wholeImage && item.document && imageCount < item.document.pages.length
            return <article key={item.id} className={`flex items-start gap-3 p-4 ${openItemId === item.id ? "bg-blue-50/60" : ""}`}>
              <button type="button" disabled={!item.document} onClick={() => openItem(item.id)} aria-label={`打开 ${item.document?.title || item.topic}`} className="flex aspect-[3/4] w-16 shrink-0 items-center justify-center overflow-hidden rounded-md bg-slate-100 text-slate-400 focus-visible:outline-2 focus-visible:outline-blue-500">
                {cover?.renderedAssetId ? <img src={imageTextAssetUrl(cover.renderedAssetId, client.id, teamId)} alt="图文封面" className="h-full w-full object-cover" /> : <Images className="h-5 w-5" />}
              </button>
              <div className="min-w-0 flex-1"><p className="text-sm font-semibold leading-6 text-slate-800">{item.document?.title || item.topic}</p><div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-500"><span>{item.settings.mode === "top3" ? "三品牌" : "单品牌"}{item.document ? ` · ${item.document.pages.length} 页` : ""}</span><span className={item.status === "failed" ? "text-rose-600" : active ? "text-blue-600" : "text-emerald-700"}>{active && <Loader2 className="mr-1 inline h-3 w-3 animate-spin" />}{active && !imageTextActive(item.status) ? wholeImage ? "整图生成中" : "配图中" : needsImages && item.status === "succeeded" ? "内容方案已就绪" : IMAGE_TEXT_STATUS[item.status]}</span>{wholeImage && item.document && <span>图片 {imageCount}/{item.document.pages.length}</span>}<time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleDateString("zh-CN")}</time></div>
                {active && <p className="mt-2 text-xs text-blue-700" role="status">{item.stage || (imageTextActive(item.status) ? "正在整理内容" : wholeImage ? "正在生成整张图片" : "正在制作背景")} · 已提交任务会继续执行</p>}
                {item.error && <p className="mt-2 text-xs leading-5 text-rose-600">{item.error}</p>}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {item.document && <Button type="button" variant="outline" size="sm" onClick={() => openItem(item.id)}>{wholeImage ? needsImages ? "确认方案与生成图片" : "查看图片" : "预览修改"}<ArrowRight className="h-3.5 w-3.5" /></Button>}
                  {active && !readOnly && <Button type="button" variant="ghost" size="sm" disabled={Boolean(busy)} onClick={() => void taskAction(item, "cancel")}><Square className="h-3 w-3" />停止</Button>}
                  {!active && item.status !== "succeeded" && !item.document && !readOnly && <Button type="button" variant="outline" size="sm" disabled={Boolean(busy)} onClick={() => void taskAction(item, "retry")}>{busy === item.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}恢复任务 · 预计 {estimateFeatureCredits("imageTextGeneration")} 积分</Button>}
                </div>
              </div>
            </article>
          })}
        </div>}
      </section>
    </div>
  </div>
}
