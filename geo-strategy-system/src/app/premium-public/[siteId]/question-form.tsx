"use client"

import { useRef, useState, useSyncExternalStore, type FormEvent } from "react"
import type { VisitorReply } from "@/lib/premium-public/types"
import { readReceipt, saveReceipt } from "./receipt"
import { openVisitorSession } from "./visitor-session"

function onTabStorageChange(listener: () => void) {
  window.addEventListener("storage", listener)
  return () => window.removeEventListener("storage", listener)
}

export function PublicQuestionForm({ siteId, contact }: { siteId: string; contact: string }) {
  const [question, setQuestion] = useState("")
  const [submitted, setSubmitted] = useState<string | null | undefined>()
  const [reply, setReply] = useState<VisitorReply | null>(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const endpoint = "/api/premium-public/sites/" + siteId
  const journal = useSyncExternalStore(onTabStorageChange, () => readReceipt(siteId), () => null)
  const receipt = submitted === undefined ? journal : submitted

  async function ask(event: FormEvent) {
    event.preventDefault()
    const text = question.trim()
    if ((!text && !receipt) || lock.current) return
    lock.current = true
    setBusy(true)
    setReply(null)
    setError("")
    const unconfirmed = "尚未确认答复。请稍后查看原问题，或联系工作人员。"
    let fallback = receipt ? unconfirmed : "暂时未能连接咨询入口，请稍后再试。"
    try {
      let response: Response
      if (receipt) {
        response = await fetch(endpoint + "/receipts/" + receipt, { cache: "no-store" })
      } else {
        const session = await openVisitorSession(siteId)
        if (!session.ok) {
          const data = await session.json()
          setError(data.error || fallback)
          return
        }
        const requestId = crypto.randomUUID()
        setSubmitted(requestId)
        saveReceipt(siteId, requestId)
        fallback = unconfirmed
        response = await fetch(endpoint, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ question: text, requestId }), cache: "no-store",
        })
      }
      const data = await response.json()
      if (response.ok) setReply(data)
      else setError(response.status < 500 && typeof data?.error === "string" ? data.error : fallback)
    } catch {
      setError(fallback)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  function clearTurn() {
    if (receipt) saveReceipt(siteId, receipt, true)
    setSubmitted(null); setQuestion(""); setReply(null); setError("")
  }

  return (
    <div className="space-y-7 px-6 py-7 sm:px-10">
      <form onSubmit={ask} className="space-y-3">
        {receipt ? <div>
          <p className="text-base font-semibold">上次提问</p>
          <p className="mt-1 break-words text-sm leading-6 text-slate-600">{question || "你可以查看本浏览器最近一次提问的答复。"}</p>
        </div> : <>
          <label htmlFor="visitor-question" className="block text-base font-semibold">你想了解什么？</label>
          <textarea id="visitor-question" value={question} maxLength={500} rows={3} required disabled={busy}
            onChange={event => setQuestion(event.target.value)} placeholder="例如，产品适合哪些使用场景？"
            className="block w-full resize-y rounded-lg border border-slate-300 px-3 py-3 text-base leading-6 focus-visible:outline-2 focus-visible:outline-teal-700" />
        </>}
        <div className="flex flex-wrap items-center gap-4">
          <button type="submit" disabled={busy || (!receipt && !question.trim())}
            className="rounded-lg bg-[#155364] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#103f4b] disabled:opacity-50">
            {busy ? "正在等待答复…" : receipt ? "查看原问题的答复" : "提交问题"}
          </button>
          {receipt && <button type="button" disabled={busy} onClick={clearTurn} className="text-sm text-slate-600 underline">新问题</button>}
        </div>
      </form>
      <div aria-live="polite" aria-busy={busy}>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        {reply?.status === "answered" && (
          <section className="border-l-4 border-[#50a8aa] bg-[#eff7f6] p-5">
            <h2 className="text-sm font-semibold text-[#155364]">企业资料答复</h2>
            <p className="mt-3 whitespace-pre-wrap break-words leading-7">{reply.answer}</p>
            <p className="mt-4 text-xs leading-5 text-slate-600">依据{reply.sources.map(source => "《" + source.title + "》").join("、")}</p>
          </section>
        )}
        {reply?.status === "pending" && <p className="text-sm text-slate-600">{reply.message}</p>}
        {reply?.status === "handoff" && <div className="rounded-lg bg-slate-50 p-4 text-sm"><p>{reply.message}</p><p className="mt-1 break-words">{reply.contact}</p></div>}
      </div>
      <details className="border-t border-slate-200 pt-4 text-sm">
        <summary className="cursor-pointer font-medium text-[#155364]">联系工作人员</summary>
        <p className="mt-3 break-words leading-6">{contact}</p>
      </details>
    </div>
  )
}
