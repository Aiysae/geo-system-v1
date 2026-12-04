"use client"
import { useEffect, useRef, useState, type FormEvent } from "react"
import { openVisitorSession } from "./visitor-session"

export function Visit({ siteId }: { siteId: string }) {
  useEffect(() => {
    void openVisitorSession(siteId).catch(() => {})
  }, [siteId])
  return null
}
export function SalesForm({ siteId, label }: { siteId: string; label: string }) {
  const [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false)
  const lock = useRef(false)
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (lock.current) return
    const form = event.currentTarget,
      fields = new FormData(form)
    lock.current = true
    setBusy(true)
    setMessage("")
    try {
      const session = await openVisitorSession(siteId)
      if (!session.ok) throw new Error("暂时无法连接，请稍后重试。")
      const result = await fetch("/api/premium-public/sites/" + siteId + "/leads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          contact: fields.get("contact"),
          message: fields.get("message"),
          consent: fields.has("consent"),
        }),
      })
      const data = await result.json()
      if (!result.ok) throw new Error(data.error || "提交失败。")
      form.reset()
      setMessage("已收到，工作人员会按你留下的联系方式跟进。")
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "提交失败。")
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return (
    <details id="sales" className="rounded-xl border border-current/20 bg-white p-5 text-slate-900">
      <summary className="cursor-pointer font-semibold">{label}</summary>
      <form onSubmit={send} className="mt-4 grid max-w-lg gap-3 text-sm">
        <label>
          联系方式
          <input
            name="contact"
            required
            maxLength={160}
            placeholder="电话、微信或邮箱"
            className="mt-1 block w-full rounded border border-slate-300 p-2"
          />
        </label>
        <label>
          想咨询的产品或服务
          <textarea
            name="message"
            rows={3}
            maxLength={1000}
            className="mt-1 block w-full rounded border border-slate-300 p-2"
          />
        </label>
        <label className="flex items-start gap-2">
          <input type="checkbox" name="consent" required className="mt-1" />
          同意本企业使用所填信息联系我，跟进本次咨询。
        </label>
        <button
          disabled={busy}
          className="justify-self-start rounded bg-slate-900 px-4 py-2 text-white disabled:opacity-60"
        >
          {busy ? "提交中…" : "提交联系信息"}
        </button>
        <span role="status">{message}</span>
      </form>
    </details>
  )
}
