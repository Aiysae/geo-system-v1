"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useEffect, useRef, useState, type FormEvent } from "react"
import { mediaKinds, type MediaChannel, type MediaKind } from "@/lib/premium-media/types"
import { MediaMark } from "./media-mark"
import { MediaCatalog } from "./media-catalog"
import { ModuleIcon } from "@/components/ui/module-icon"
import { buildWorkspaceResultUrl } from "@/lib/workspace-navigation"

const field = "geo-control mt-1 px-3 py-2 text-sm font-normal"
const retryMessage = "暂未确认下单结果，请用原定稿和栏目重试。"

export function MediaOrderForm({ userId, clientId, teamId, subscriptionId, channels, available, outputs = [], preferWorkspace = false, initialOutput }: {
  userId: string
  clientId: string
  teamId?: string
  subscriptionId: string
  channels: MediaChannel[]
  available: Record<MediaKind, number>
  outputs?: { id: string; title: string; at: string }[]
  initialOutput?: string
  preferWorkspace?: boolean
}) {
  const router = useRouter()
  const apiBase = `/api/account/premium/${encodeURIComponent(clientId)}/media` + (teamId ? `?teamId=${encodeURIComponent(teamId)}` : "")
  const pageBase = `/account/premium/${encodeURIComponent(clientId)}/media` + (teamId ? `?teamId=${encodeURIComponent(teamId)}` : "")
  const [reviewing, setReviewing] = useState(false)
  const [kind, setKind] = useState<MediaKind>("news")
  const [title, setTitle] = useState("")
  const [body, setBody] = useState("")
  const [selected, setSelected] = useState<string[]>([])
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [receipt, setReceipt] = useState("")
  const [source, setSource] = useState(outputs.length || preferWorkspace ? "" : "manual")
  const [outputUpdatedAt, setOutputUpdatedAt] = useState("")
  const [loadingOutput, setLoadingOutput] = useState(false)
  const outputRequest = useRef<AbortController | null>(null)
  const sending = useRef(false)
  useEffect(() => () => outputRequest.current?.abort(), [])
  const category = mediaKinds[kind]
  const targets = channels.filter(channel => channel.kind === kind)
  const max = Math.min(available[kind], category.limit)
  const ready = !!title.trim() && !!body.trim() && selected.length > 0 && selected.length <= max
    && (source === "manual" || !!outputUpdatedAt) && !loadingOutput

  async function chooseSource(value: string) {
    outputRequest.current?.abort()
    setSource(value)
    setConfirmed(false)
    setOutputUpdatedAt("")
    setError("")
    setTitle("")
    setBody("")
    setLoadingOutput(false)
    if (!value || value === "manual") return
    const controller = new AbortController()
    outputRequest.current = controller
    setLoadingOutput(true)
    try {
      const response = await fetch(`${apiBase}${teamId ? "&" : "?"}output=${encodeURIComponent(value)}`, { signal: controller.signal, cache: "no-store" })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || "稿件载入失败，请重新选择。")
      if (!controller.signal.aborted) {
        setTitle(result.output.title)
        setBody(result.output.body)
        setOutputUpdatedAt(result.output.updatedAt)
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "稿件载入失败，请重新选择。")
    } finally {
      if (!controller.signal.aborted) setLoadingOutput(false)
    }
  }

  useEffect(() => {
    // Re-run after effect cleanup (including StrictMode) has aborted the load.
    // This URL handoff starts an async request and resets the editable form once.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (initialOutput) void chooseSource(initialOutput)
    // chooseSource only reads this page’s immutable brand and output ID.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialOutput])

  function changeKind(next: MediaKind) {
    setReviewing(false)
    setKind(next)
    setSelected([])
    setConfirmed(false)
  }

  function selectTargets(ids: string[]) {
    setSelected(ids)
    setReviewing(false)
    setConfirmed(false)
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!ready || !confirmed || sending.current) return
    sending.current = true
    setBusy(true)
    setError("")
    try {
      const response = await fetch(apiBase, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subscriptionId, kind, title, body, channelIds: selected, confirmed }),
      })
      const result = await response.json()
      if (!response.ok || !result.orderId) throw new Error(response.status >= 500 ? retryMessage : result.error || retryMessage)
      const href = `${pageBase}${teamId ? "&" : "?"}order=${encodeURIComponent(result.orderId)}#media`
      setReceipt(href)
      router.push(href)
    } catch (cause) {
      setError(cause instanceof Error && !(cause instanceof TypeError || cause instanceof SyntaxError)
        ? cause.message : retryMessage)
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  return <section id="media-order" className="geo-panel scroll-mt-4 p-5">
    <h2 className="geo-panel-title">{reviewing ? "核稿下单" : "选择媒体"}</h2>
    {initialOutput && !reviewing && <p className="mt-2 text-sm text-slate-600">{loadingOutput ? "正在带入当前稿件…" : title ? `已带入：${title}` : "正在读取已保存稿件"}</p>}
    {error && !reviewing && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
    {receipt ? <p role="status" className="mt-4 text-sm">已收到订单。<Link className="text-blue-700 underline" href={receipt}>查看订单进度</Link></p>
      : <form className="mt-5" onSubmit={submit}>
        <fieldset disabled={busy || loadingOutput} className="min-w-0 space-y-5">
          {!reviewing && <fieldset>
            <legend className="sr-only">投放类别</legend>
            <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-4">{(["news", "commercial"] as const).map(value => {
              return <label key={value} className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border px-4 py-3 text-sm ${kind === value ? "border-blue-600 bg-blue-600 text-white" : "border-slate-200 bg-white text-slate-600 hover:border-blue-300"}`}>
                <input className="sr-only peer" type="radio" name="media-kind" value={value} checked={kind === value} onChange={() => changeKind(value)} />
                <ModuleIcon module={value === "news" ? "media" : "commercial"} className="size-4 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4" />
                <span className="font-semibold">{mediaKinds[value].label}</span><span className={`text-xs ${kind === value ? "text-blue-100" : "text-slate-400"}`}>可用 {available[value]} 条</span>
              </label>
            })}</div>
            <p className="mt-3 text-xs text-slate-500">每批最多 {category.limit} 个{category.label}栏目，每个栏目预占 1 条。</p>
          </fieldset>}
          {!reviewing && <MediaCatalog key={kind} channels={targets} selected={selected} onSelect={selectTargets} max={max}
            storageKey={`shitu:media-favorites:${userId}:${clientId}`} emptyMessage={kind === "commercial" ? "商业媒体使用势途提供的账号，请联系运营开通可用账号。" : undefined} onReview={() => { setReviewing(true); document.getElementById("media-order")?.scrollIntoView({ block: "start" }) }} />}
          {reviewing && <>
          <button type="button" className="text-sm text-blue-700" onClick={() => setReviewing(false)}>← 调整已选媒体（{selected.length}）</button>
          <ul aria-label="已选投放栏目" className="flex flex-wrap gap-2">{targets.filter(item => selected.includes(item.id)).map(item =>
            <li key={item.id} className="inline-flex items-center gap-2 rounded-md bg-slate-50 px-2 py-1.5 text-sm font-medium"><MediaMark channel={item} />{item.name}</li>)}</ul>
          <div id="media-draft" className="space-y-2 scroll-mt-4 border-t border-slate-200 pt-5">
            <div className="mb-3 flex flex-wrap items-center gap-2"><h3 className="font-semibold text-slate-800">核对投放稿件</h3><span className="text-xs text-slate-400">选择已保存成稿，或录入最终版本</span></div>
            <label className="block text-sm font-semibold">稿件来源
              <select aria-label="稿件来源" className={field} value={source} onChange={event => void chooseSource(event.target.value)}>
                <option value="">选择本品牌已保存稿件</option>
                {initialOutput && !outputs.some(output => output.id === initialOutput) && <option value={initialOutput}>当前编辑定稿</option>}
                {outputs.map(output => <option value={output.id} key={output.id}>{output.title} · {new Date(output.at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}</option>)}
                <option value="manual">手动录入定稿</option>
              </select>
            </label>
            <p className="text-xs leading-6 text-muted-foreground">{outputs.length ? "已载入保存稿件。你可以继续修改，本单以当前核对的正文为准。" : "本品牌还没有已保存的成稿。可先生成文章，或选择手动录入定稿。"}</p>
            <Link href={buildWorkspaceResultUrl({ clientId, teamId, module: "article" })} className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline"><ModuleIcon module="article" className="h-4 w-4" />前往文章生成</Link>
            {loadingOutput && <p role="status" className="text-sm text-muted-foreground">正在载入所选稿件…</p>}
            {outputUpdatedAt && <p className="text-xs text-muted-foreground">已载入保存于 {new Date(outputUpdatedAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })} 的版本。</p>}
          </div>
          <div className="space-y-3">
            <label className="block text-sm font-semibold">稿件标题
              <input className={field} value={title} maxLength={180} required disabled={!source} onChange={e => { setTitle(e.target.value); setConfirmed(false) }} />
            </label>
            <label className="block text-sm font-semibold">定稿正文
              <textarea className={field} rows={7} value={body} maxLength={60000} required disabled={!source} placeholder="载入本品牌成稿，或手动填写已核对的完整稿件"
                onChange={e => { setBody(e.target.value); setConfirmed(false) }} />
            </label>
          </div>
          <div className="space-y-3 border-t border-slate-200 pt-4 text-sm">
            <p aria-live="polite"><strong>本单预占 {selected.length} 条{category.label}额度</strong><span className="text-slate-600"> · 算力消耗 0 分</span></p>
            <p className="text-xs text-slate-600">核验见刊后计入已用，确认退稿后返还。待核实的栏目继续预占。</p>
            <label className="flex items-start gap-2"><input className="mt-1" type="checkbox" checked={confirmed} disabled={!ready}
              onChange={e => setConfirmed(e.target.checked)} />我已核对定稿和目标栏目，确认提交此版本。</label>
            <button type="submit" disabled={!confirmed || !ready || busy} className="rounded-lg bg-primary px-4 py-2.5 font-semibold text-primary-foreground hover:bg-primary/90 disabled:bg-muted disabled:text-muted-foreground">
              {busy ? "正在下单…" : "提交媒体订单"}
            </button>
            {error && <p role="alert" className="text-red-700">{error} <a href="#media" className="text-blue-700 underline">查看订单列表</a></p>}
          </div>
          </>}
        </fieldset>
      </form>}
  </section>
}
