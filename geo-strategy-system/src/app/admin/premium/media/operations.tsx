"use client"

import { useRouter } from "next/navigation"
import { useRef, useState, useTransition, type FormEvent } from "react"
import type { getMediaOrder } from "@/lib/premium-media/store"
import { linkPolicies, mediaKinds, stationTypes, turnarounds, type MediaChannel, type MediaState } from "@/lib/premium-media/types"

type OrderItem = Awaited<ReturnType<typeof getMediaOrder>>["items"][number]
type ReceiptState = Exclude<MediaState, "queued">
type Draft = { state: ReceiptState; from: MediaState; value: string }
type ReceiptResult = { id: string; ok: boolean; error?: string }
const states = { queued: "待提交", submitted: "已提交", unknown: "待核实", published: "已见刊", rejected: "已退稿" } as const
const field = "geo-control mt-1 block px-3 py-2 text-sm"
const primary = "rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:bg-muted disabled:text-muted-foreground"
const retryMessage = "尚未确认保存结果，请保留原始凭据，刷新查看或重试。"

async function post<T>(body: unknown): Promise<T> {
  const response = await fetch("/api/admin/premium/media", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }).catch(() => { throw new Error(retryMessage) })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) throw new Error(data?.error || retryMessage)
  return data
}

export function ChannelForm({ channels }: { channels: MediaChannel[] }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState("")
  const [editingId, setEditingId] = useState("")
  const channel = channels.find(item => item.id === editingId)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const values = new FormData(form)
    setBusy(true)
    setMessage("")
    try {
      const weekend = values.get("weekend")
      await post({ action: "channel", kind: channel?.kind || values.get("kind"), name: channel?.name || values.get("name"),
        hostname: channel?.hostname || values.get("hostname"), station: values.get("station"),
        category: values.get("category"), region: values.get("region"), linkPolicy: values.get("linkPolicy"),
        turnaround: values.get("turnaround"), weekend: weekend === "" ? null : weekend === "true", notes: values.get("notes"),
      })
      setMessage(channel ? "栏目资料已更新，客户目录同步显示。" : "栏目已登记，客户可选。")
      if (!channel) form.reset()
      router.refresh()
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : retryMessage)
    } finally { setBusy(false) }
  }
  return <form onSubmit={submit} className="mt-4 text-sm">
    <fieldset key={editingId || "new"} disabled={busy} className="grid gap-3 sm:grid-cols-2">
      <label className="sm:col-span-2">维护栏目<select className={field} value={editingId} onChange={event => { setEditingId(event.target.value); setMessage("") }}>
        <option value="">登记新栏目</option>
        {channels.map(item => <option key={item.id} value={item.id}>{mediaKinds[item.kind].label} · {item.name} · {item.hostname}</option>)}
      </select></label>
      <label>栏目类别<select name="kind" disabled={!!channel} defaultValue={channel?.kind || "news"} className={field}>
        <option value="news">新闻媒体</option><option value="commercial">商业媒体</option></select></label>
      <label>合作分站<select name="station" defaultValue={channel?.station || ""} className={field}><option value="">普通栏目</option>
        {Object.entries(stationTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label>栏目名称<input name="name" required readOnly={!!channel} defaultValue={channel?.name || ""} maxLength={100} className={field} /></label>
      <label>公开文章域名<input name="hostname" required readOnly={!!channel} defaultValue={channel?.hostname || ""} maxLength={240} className={field} placeholder="例如 press.example.com" /></label>
      <label>频道行业<input name="category" defaultValue={channel?.category || ""} maxLength={40} className={field} placeholder="例如 科技、财经" /></label>
      <label>地区<input name="region" defaultValue={channel?.region || ""} maxLength={40} className={field} placeholder="例如 全国、浙江" /></label>
      <label>链接政策<select name="linkPolicy" defaultValue={channel?.linkPolicy || "unknown"} className={field}>
        {Object.entries(linkPolicies).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>出稿时效<select name="turnaround" defaultValue={channel?.turnaround || "unknown"} className={field}>
        {Object.entries(turnarounds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>周末可发<select name="weekend" defaultValue={channel?.weekend == null ? "" : String(channel.weekend)} className={field}>
        <option value="">待确认</option><option value="true">可发</option><option value="false">不支持</option>
      </select></label>
      <label className="sm:col-span-2">投稿说明（客户可见）<textarea name="notes" defaultValue={channel?.notes || ""} maxLength={2000} rows={3} className={field}
        placeholder="填写稿件要求、限制及其他需客户知晓的信息" /></label>
      <p className="text-xs leading-5 text-slate-600 sm:col-span-2">目录资料对客户可见，请按已核实的信息填写；未登记的项目显示待确认。</p>
      <div className="self-end"><button type="submit" className={primary}>{channel ? "保存栏目资料" : "登记栏目"}</button></div>
    </fieldset>
    {message && <p role="status" className="mt-2 text-sm">{message}</p>}
  </form>
}

function options(state: MediaState): ReceiptState[] {
  if (state === "queued") return ["submitted", "rejected"]
  if (state === "submitted" || state === "unknown") return ["published", "rejected", state === "submitted" ? "unknown" : "submitted"]
  return []
}

function isFinal(state: ReceiptState) { return state === "published" || state === "rejected" }

export function OrderOperations({ orderId, accepted, operator, items }: {
  orderId: string; accepted: boolean; operator: string; items: OrderItem[]
}) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [refreshing, refresh] = useTransition()
  const lock = useRef(false)
  const [message, setMessage] = useState("")
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [verified, setVerified] = useState(false)
  const [paste, setPaste] = useState("")
  const chosen = Object.values(drafts)
  const needsCheck = chosen.some(draft => isFinal(draft.state))
  const blocked = busy || refreshing

  function changeDraft(id: string, draft: Draft | null) {
    setDrafts(current => {
      const next = { ...current }
      if (draft) next[id] = draft
      else delete next[id]
      return next
    })
    setErrors(current => ({ ...current, [id]: "" }))
    setVerified(false)
    setMessage("")
  }

  function previewPaste() {
    const parsed: Record<string, Draft> = {}
    const lines = paste.trim().split(/\r?\n/)
    for (const [index, line] of lines.entries()) {
      const [number, label, value, ...extra] = line.split("\t").map(cell => cell.trim())
      const item = /^\d+$/.test(number) ? items[Number(number) - 1] : undefined
      const state = item && options(item.state).find(option => states[option] === label)
      if (!item || !state || !value || extra.length || parsed[item.id]) {
        setMessage(`第 ${index + 1} 行未填入。请核对序号、可登记状态、凭据及重复行。`)
        return
      }
      parsed[item.id] = { state, from: item.state, value }
    }
    setDrafts(current => ({ ...current, ...parsed }))
    setErrors({})
    setVerified(false)
    setMessage(`已填入 ${lines.length} 项，核对后点击保存回执。`)
    setPaste("")
  }

  async function accept() {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setMessage("")
    try {
      const result = await post<{ mine: boolean }>({ action: "accept", orderId })
      setMessage(result.mine ? "已确认接单。" : "另一位运营已接单，请先核对现有进度。")
      window.dispatchEvent(new Event("premium-media-accepted"))
      refresh(() => router.refresh())
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : retryMessage) }
    finally { lock.current = false; setBusy(false) }
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (lock.current || !chosen.length || (needsCheck && !verified)) return
    lock.current = true
    setBusy(true)
    setMessage("")
    const rows = items.flatMap(item => {
      const draft = drafts[item.id]
      if (!draft) return []
      return [{
        itemId: item.id, state: draft.state, expectedState: draft.from, verified,
        supplierRef: !isFinal(draft.state) ? draft.value : undefined,
        url: draft.state === "published" ? draft.value : undefined,
        note: draft.state === "rejected" ? draft.value : undefined,
      }]
    })
    try {
      const { results } = await post<{ results: ReceiptResult[] }>({ action: "receipts", rows })
      const remaining = { ...drafts }
      const problems: Record<string, string> = {}
      for (const result of results) {
        if (result.ok) delete remaining[result.id]
        else problems[result.id] = result.error || "请核对凭据"
      }
      const failures = Object.keys(problems).length
      setDrafts(remaining)
      setErrors(problems)
      setVerified(false)
      setMessage(`已保存 ${results.length - failures} 项回执。${failures ? `还有 ${failures} 项需修正，见相应栏目。` : ""}`)
      refresh(() => router.refresh())
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : retryMessage) }
    finally { lock.current = false; setBusy(false) }
  }

  return <section className="geo-panel space-y-4 p-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="font-semibold">{accepted ? "登记栏目回执" : "待接单"}</h2>
        <p className="mt-1 text-sm text-slate-600">{accepted ? `${operator}已接单。按原渠道单号跟进，每个栏目单独核算。` : "接单后可登记提交状态、见刊链接或退稿原因。"}</p></div>
      {!accepted && <button className={primary} onClick={accept} disabled={blocked}>确认接单</button>}
    </div>
    {!accepted ? <ul className="flex flex-wrap gap-2">{items.map(item => <li key={item.id} className="rounded-lg bg-slate-50 px-3 py-1.5 text-sm">{item.name}</li>)}</ul>
      : <form onSubmit={save}>
        <fieldset disabled={blocked} className="min-w-0 space-y-4">
          {items.length > 1 && items.some(item => options(item.state).length > 0) && <details className="rounded-md bg-slate-50 p-3 text-sm">
            <summary className="cursor-pointer font-medium text-blue-700">从表格批量填入</summary>
            <label className="mt-3 block">粘贴三列，以制表符分隔，每行一个栏目
              <textarea className={field} rows={3} value={paste} onChange={e => setPaste(e.target.value)} placeholder={"序号\t状态\t凭据"} />
            </label>
            <p className="mt-1 text-xs leading-5 text-slate-600">序号见下方列表。已提交、待核实填原渠道单号，已见刊填文章链接，已退稿填客户可见原因。</p>
            <button type="button" onClick={previewPaste} disabled={!paste.trim()} className="mt-2 rounded-md border border-blue-300 bg-white px-3 py-2 text-blue-700 disabled:opacity-50">填入表单</button>
          </details>}
          {items.map((item, index) => {
            const choices = options(item.state)
            const draft = drafts[item.id]
            return <fieldset key={item.id} className="min-w-0 rounded-lg border border-slate-200 p-3">
              <legend className="max-w-full break-words px-1 text-sm font-semibold">{index + 1}. {item.name}</legend>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                <span className="rounded-full bg-slate-100 px-2 py-1 font-medium">{states[item.state]}</span>
                <span className="break-all">{item.hostname}</span>
                {item.ref && <span className="break-all">原渠道单号 {item.ref}</span>}
                {item.url && <a href={item.url} target="_blank" rel="noopener noreferrer" className="text-blue-700 underline">查看见刊原文</a>}
                {item.note && <span className="break-words">{item.note}</span>}
              </div>
              {choices.length > 0 && <div className="mt-3 grid gap-3 text-sm sm:grid-cols-[10rem_1fr]">
                <label>回执状态<select className={field} value={draft?.state || ""} onChange={e => {
                  const state = e.target.value as ReceiptState | ""
                  changeDraft(item.id, state ? { state, from: item.state, value: isFinal(state) ? "" : item.ref || "" } : null)
                }}>
                  <option value="">选择状态</option>{choices.map(state => <option key={state} value={state}>{states[state]}</option>)}
                </select></label>
                {draft && <label>{draft.state === "published" ? "文章链接" : draft.state === "rejected" ? "退稿原因（客户可见）" : "原渠道单号"}
                  <input className={field} required type={draft.state === "published" ? "url" : "text"}
                    maxLength={draft.state === "published" ? 1000 : draft.state === "rejected" ? 500 : 200}
                    value={draft.value} onChange={e => changeDraft(item.id, { ...draft, value: e.target.value })} />
                </label>}
              </div>}
              {errors[item.id] && <p role="alert" className="mt-2 text-sm text-red-700">{errors[item.id]}</p>}
              {draft && draft.from !== item.state && <button type="button" onClick={() => changeDraft(item.id, null)}
                className="mt-2 text-sm text-blue-700 underline">按最新进度清除此项修改</button>}
            </fieldset>
          })}
          {needsCheck && <label className="flex items-start gap-2 text-sm"><input type="checkbox" required className="mt-1" checked={verified} onChange={e => setVerified(e.target.checked)} />
            我已逐项核对见刊原文、目标栏目与定稿，并确认退稿项未见刊。</label>}
          {items.some(item => options(item.state).length > 0) && <div className="flex items-center gap-3">
            <button type="submit" className={primary} disabled={blocked || !chosen.length || (needsCheck && !verified)}>保存回执</button>
            <span className="text-xs text-slate-600">本次登记 {chosen.length} 项</span>
          </div>}
        </fieldset>
      </form>}
    {message && <p role="status" className="text-sm text-slate-700">{message}</p>}
  </section>
}
