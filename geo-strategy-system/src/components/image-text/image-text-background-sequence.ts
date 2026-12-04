import { createBackgroundRequestId } from "@/lib/background-job-client"
import { isVideoImageModel } from "@/lib/video-production/options"
import type { BackgroundJobRecord } from "@/types"
import type { ImageTextDocument, ImageTextPage } from "@/types/image-text"
import type { ImageTextItem } from "@/types/image-text-production"
import type { VideoImageModel } from "@/types/video-production"
import { imageTextActive, imageTextJson, imageTextRequest, isWholeImageText } from "./image-text-client"

export function hasImageTextAiBackground(item: ImageTextItem, page: ImageTextPage): boolean {
  const assetId = isWholeImageText(item) ? page.renderedAssetId : page.backgroundAssetId
  return Boolean(assetId && item.imageTasks.some(task => task.pageId === page.id
    && task.status === "succeeded" && task.assetId === assetId))
}

function contentSnapshot(document: ImageTextDocument) {
  return JSON.stringify({ ...document, pages: document.pages.map(({ backgroundAssetId: _background,
    renderedAssetId: _rendered, renderHash: _hash, ...content }) => content) })
}

function pageSnapshot(document: ImageTextDocument, page: ImageTextPage) {
  const { backgroundAssetId: _background, renderedAssetId: _rendered, renderHash: _hash, ...content } = page
  return JSON.stringify({ generationMode: "whole-image", topic: document.topic, brandName: document.brandName,
    accentColor: document.accentColor, page: content })
}

const pagePrompt = (page: ImageTextPage) => page.backgroundBrief?.trim() || page.summary || page.title
type PendingImage = { requestId: string; pageId: string; prompt: string; imageModel: VideoImageModel;
  jobId?: string; version?: number; pageSnapshot?: string }
export type ImageTextBackgroundProgress = { ready: number; total: number; pageId?: string; failed: string[] }

/** One request at a time. A lost response retains its ID; closing the editor stops only future submissions. */
export async function generateImageTextBackgroundSequence(options: {
  item: ImageTextItem
  imageModel: VideoImageModel
  signal: AbortSignal
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">
  onItem: (item: ImageTextItem) => void
  onProgress: (progress: ImageTextBackgroundProgress) => void
}) {
  const { signal, storage } = options
  const endpoint = `/api/image-text/${encodeURIComponent(options.item.id)}`
  const storageKey = `geo:image-text:pending-background:${options.item.id}`
  const frozen = contentSnapshot(options.item.document!)
  const requestedPages = new Set(options.item.document!.pages.filter(page => !hasImageTextAiBackground(options.item, page)).map(page => page.id))
  const failed: string[] = []
  let current = options.item
  const check = () => {
    if (signal.aborted) throw new Error("逐页配图已暂停。已提交页仍在后台继续，回来后可补齐剩余页。")
  }
  const accept = (item: ImageTextItem) => {
    check()
    if (!item.document || contentSnapshot(item.document) !== frozen) {
      throw new Error("图文已在其他页面修改，已暂停后续配图，请载入最新版本后继续。")
    }
    current = item
    options.onItem(item)
  }
  const progress = (pageId?: string) => options.onProgress({ pageId, failed: [...failed],
    total: current.document!.pages.length,
    ready: current.document!.pages.filter(page => hasImageTextAiBackground(current, page)).length })
  const refresh = async () => {
    check()
    const data = await imageTextRequest<{ item: ImageTextItem }>(endpoint, "读取配图进度", {
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    })
    accept(data.item)
  }
  const readPending = (): PendingImage | undefined => {
    const raw = storage.getItem(storageKey)
    if (!raw) return
    const value = JSON.parse(raw) as PendingImage
    if (!value || !/^[A-Za-z0-9_-]{16,120}$/.test(value.requestId) || typeof value.pageId !== "string"
      || typeof value.prompt !== "string" || !isVideoImageModel(value.imageModel)
      || (value.jobId !== undefined && typeof value.jobId !== "string")
      || (value.version !== undefined && (!Number.isSafeInteger(value.version) || value.version < 0))
      || (value.pageSnapshot !== undefined && typeof value.pageSnapshot !== "string")) {
      throw new Error("上次配图的提交记录读取失败，请刷新后重试。")
    }
    return value
  }
  const clearPending = (requestId: string) => {
    if (readPending()?.requestId === requestId) storage.removeItem(storageKey)
  }
  // The worker writes creditsRefunded (false for success, true for release) only after settlement.
  // imageTasks.failed/succeeded can already be visible while this job is still retrying or settling.
  const settled = (job: BackgroundJobRecord) => ["succeeded", "failed", "cancelled"].includes(job.status)
    && typeof job.creditsRefunded === "boolean"
  const requestSignal = () => AbortSignal.any([signal, AbortSignal.timeout(30_000)])
  const readJob = async (request: PendingImage): Promise<BackgroundJobRecord> => {
    check()
    const job = await imageTextRequest<BackgroundJobRecord>(`/api/background-jobs/${encodeURIComponent(request.jobId!)}`, "读取配图任务", { signal: requestSignal() })
    if (job.requestId !== request.requestId || job.kind !== "imageTextImage") throw new Error("配图任务信息不一致，请刷新后核对。")
    return job
  }
  const requestChanged = (request: PendingImage) => {
    const page = current.document!.pages.find(page => page.id === request.pageId)
    return !page || request.prompt !== pagePrompt(page) || (request.pageSnapshot !== undefined
      && request.pageSnapshot !== pageSnapshot(current.document!, page))
  }
  const submit = async (request: PendingImage, deletedPage = false) => {
    if (!deletedPage && !requestedPages.has(request.pageId) && !request.jobId
      && !current.imageTasks.some(task => task.requestId === request.requestId)) {
      throw new Error("本页背景已发生变化，请刷新并确认配图数量后再继续。")
    }
    // Store before the paid POST. Keep the same ID when its HTTP response is lost.
    storage.setItem(storageKey, JSON.stringify(request))
    check()
    if (request.jobId) return readJob(request)
    // A previous request may still be in flight. Replay its original version so a changed
    // page can only recover an existing job, never create a new job using the old prompt.
    // Old records have no version; completed plans start at version 1, so 0 only reconciles.
    const version = request.version === undefined || (requestChanged(request) && request.version === current.version)
      ? 0 : request.version
    let data: { item: ImageTextItem; job: BackgroundJobRecord }
    try {
      data = await imageTextRequest<{ item: ImageTextItem; job: BackgroundJobRecord }>(`${endpoint}/images`, "生成本页图片", {
        ...imageTextJson({ requestId: request.requestId, pageId: request.pageId, prompt: request.prompt,
          imageModel: request.imageModel, version }), signal: requestSignal(),
      })
    } catch (error) {
      if (error instanceof Error && "status" in error && error.status === 409) {
        await refresh()
        if (!current.imageTasks.some(task => task.requestId === request.requestId)) {
          clearPending(request.requestId)
          throw new Error("原请求未创建图片任务，未新增扣费。请再次点击，按当前内容生成未完成页。")
        }
      }
      throw error
    }
    if (!data.job?.id || data.job.requestId !== request.requestId || data.job.kind !== "imageTextImage") {
      throw new Error("配图任务状态尚未确认，已保留原请求，请稍后重试。")
    }
    request.jobId = data.job.id
    storage.setItem(storageKey, JSON.stringify(request))
    accept(data.item)
    return data.job
  }
  const waitForSettlement = async (request: PendingImage, initial: BackgroundJobRecord) => {
    let job = initial
    while (!settled(job)) {
      check()
      await new Promise<void>((resolve, reject) => {
        const abort = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); reject(new Error("逐页配图已暂停，已提交页仍在后台继续。")) }
        const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve() }, 2_000)
        signal.addEventListener("abort", abort, { once: true })
        if (signal.aborted) abort()
      })
      job = await readJob(request)
      await refresh()
      progress(request.pageId)
    }
    await refresh()
    return job
  }

  await refresh()
  const pending = readPending()
  // Reconcile an interrupted request first, including a request whose HTTP response was lost.
  const ids = [...new Set([...(pending ? [pending.pageId] : []), ...current.document!.pages.map(page => page.id)])]
  for (const pageId of ids) {
    await refresh()
    const page = current.document!.pages.find(page => page.id === pageId)
    let request = readPending()
    if (request?.pageId !== pageId) request = undefined
    if (!page) {
      if (!request) throw new Error("待核对配图的页面已删除，请刷新后重试。")
      try {
        const job = await submit(request, true)
        await waitForSettlement(request, job)
      } catch (error) {
        if (error instanceof Error && "status" in error && error.status === 404) {
          await refresh()
          if (!current.document!.pages.some(page => page.id === pageId)) {
            clearPending(request.requestId)
            throw new Error("已核对删除页，原任务已不存在，本次未新增扣费。请再次点击，生成当前未完成页。")
          }
        }
        throw error
      }
      clearPending(request.requestId)
      throw new Error("已删除页面的原请求与积分结算已核对。请再次点击，生成当前未完成页。")
    }
    // A different completed background can supersede a POST that was rejected before creating a task.
    if (hasImageTextAiBackground(current, page) && (!request || (!request.jobId
      && !current.imageTasks.some(task => task.requestId === request!.requestId)))) {
      if (request?.pageId === pageId) clearPending(request.requestId)
      progress()
      continue
    }
    // Only replay this browser's pending request; another team member may own historical tasks.
    // The images endpoint checks those jobs and their settlement before accepting a new ID.
    if (current.imageTasks.some(task => imageTextActive(task.status) && task.requestId !== request?.requestId)) {
      throw new Error("已有配图任务正在执行，已暂停后续提交；请等待完成后再补齐。")
    }
    progress(pageId)
    const changedPending = request && requestChanged(request)
    let job = request ? await submit(request) : undefined
    if (request && job && changedPending) {
      await waitForSettlement(request, job)
      clearPending(request.requestId)
      throw new Error("原请求与积分结算已核对，本页内容已有修改。请再次点击，按当前方案生成未完成页。")
    }
    if (request && job && settled(job)) {
      await refresh()
      clearPending(request.requestId)
      if (hasImageTextAiBackground(current, current.document!.pages.find(page => page.id === pageId)!)) { progress(); continue }
      request = undefined // An explicit retry may now create one new attempt after confirmed settlement.
    }
    if (!request) {
      if (!requestedPages.has(pageId)) throw new Error("本页背景已发生变化，请刷新并确认配图数量后再继续。")
      request = { requestId: createBackgroundRequestId("image-text-image"), pageId,
        prompt: pagePrompt(page), imageModel: options.imageModel, version: current.version,
        ...(isWholeImageText(current) ? { pageSnapshot: pageSnapshot(current.document!, page) } : {}) }
      job = await submit(request)
    }
    job = await waitForSettlement(request, job!)
    const task = current.imageTasks.find(task => task.requestId === request!.requestId)
    if (job.status === "succeeded" && (!task || !hasImageTextAiBackground(current, current.document!.pages.find(page => page.id === pageId)!))) {
      throw new Error("配图任务与图片结果尚未对齐，已保留原请求，请刷新后核对。")
    }
    clearPending(request.requestId)
    if (job.status === "cancelled") throw new Error("本页配图已停止，后续页尚未提交。")
    if (job.status !== "succeeded") failed.push(pageId)
    progress()
  }
  await refresh()
  progress()
  return { item: current, failed }
}
