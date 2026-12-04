"use client"

import Link from "next/link"
import { useRef, useState, type FormEvent } from "react"
import type { PremiumActivationBrand } from "@/lib/premium/activation-brands"
import type { PremiumActivationKind, PremiumSubscription } from "@/lib/premium/types"

const keyOf = (brand: PremiumActivationBrand) => JSON.stringify([brand.ownerUserId, brand.id])
export function ActivationForm({ contextUserId, brands, canOpenMedia }: {
  contextUserId: string
  canOpenMedia: boolean
  brands: (PremiumActivationBrand & { subscription: PremiumSubscription | null })[]
}) {
  const [selected, setSelected] = useState("")
  const [kind, setKind] = useState<PremiumActivationKind>("paid-contract")
  const [terms, setTerms] = useState("signed-9300")
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null)
  const [records, setRecords] = useState(() => Object.fromEntries(brands.map(brand => [keyOf(brand), brand.subscription])))
  const attempt = useRef({ body: "", requestId: "" })
  const brand = brands.find(item => keyOf(item) === selected)
  const subscription = records[selected]
  const internal = kind === "internal"
  const field = "mt-1 w-full rounded-md border border-slate-300 bg-white p-2"
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !brand || subscription?.status === "active") return
    const data = new FormData(event.currentTarget)
    const payload = { contextUserId, ownerUserId: brand.ownerUserId, clientId: brand.id, activationKind: kind,
      confirmed: data.has("confirmed"), expiresOn: internal || terms === "signed-supplement" ? data.get("expiresOn") : null,
      ...(internal ? { paidCents: 0, activationNote: data.get("activationNote") } : {
        contractRef: data.get("contractRef"), paymentReference: data.get("paymentReference"), paidCents: 930000, termsVersion: terms,
      }) }
    const signature = JSON.stringify(payload)
    if (attempt.current.body !== signature) attempt.current = { body: signature, requestId: crypto.randomUUID() }
    setBusy(true)
    setResult(null)
    try {
      const response = await fetch("/api/admin/premium/activations", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, ...(internal ? { requestId: attempt.current.requestId } : {}) }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || "未能开通")
      setRecords(previous => ({ ...previous, [selected]: body.subscription }))
      setResult({ ok: true, message: `${brand.name}已${internal ? "内部" : "按付费合同"}开通高级版。` })
    } catch (error) {
      setResult({ ok: false, message: error instanceof Error ? error.message : "未收到回执，请保留原信息重试" })
    } finally { setBusy(false) }
  }
  return <div className="space-y-4">
    <form onSubmit={submit} className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 text-sm">
      <p className="text-slate-600">每个品牌开通后获得 60,000 算力积分、200 条新闻额度和 7,200 条商业媒体额度。</p>
      <label className="block">选择客户<select aria-label="选择客户" className={field} value={selected} disabled={busy} required onChange={e => { setSelected(e.target.value); setResult(null) }}>
        <option value="">选择自有或团队共享客户</option>
        {brands.map(item => <option value={keyOf(item)} key={keyOf(item)}>{item.name}（{item.source}）{records[keyOf(item)]?.status === "active" ? " · 已开通" : ""}</option>)}
      </select></label>
      {subscription?.status !== "active" && <fieldset disabled={busy} className="space-y-4">
        <label className="block">开通方式<select aria-label="开通方式" className={field} value={kind} onChange={e => { setKind(e.target.value as PremiumActivationKind); setResult(null) }}>
          <option value="paid-contract">付费合同开通</option><option value="internal">内部开通</option>
        </select></label>
        {internal ? <label className="block">内部开通用途<textarea className={field} name="activationNote" required maxLength={500} placeholder="例如：公司自用、产品演示或内部验收" /></label> : <>
          <label className="block">合同编号<input className={field} name="contractRef" required maxLength={128} /></label>
          <label className="block">到账流水号<input className={field} name="paymentReference" required maxLength={128} autoComplete="off" /></label>
          <label className="block">签约条款<select className={field} value={terms} onChange={e => setTerms(e.target.value)}>
            <option value="signed-9300">9,300 元高级版原合同</option><option value="signed-supplement">已签署高级版补充条款</option>
          </select></label>
        </>}
        {(internal || terms === "signed-supplement") && <label className="block">{internal ? "最后使用日（选填）" : "合同明确的最后服务日（如有）"}<input type="date" className={field} name="expiresOn" /></label>}
        <label key={kind} className="flex items-start gap-2"><input className="mt-1" type="checkbox" name="confirmed" required />
          {internal ? "确认内部开通，本次不登记收款，记录开通用途及操作人。" : "已核对该合同、品牌和到账流水，确认人民币 9,300 元已全额到账。"}</label>
        <button disabled={!brand || busy} className="rounded-md bg-blue-700 px-4 py-2 font-semibold text-white disabled:opacity-50" type="submit">{busy ? "正在开通…" : "确认开通并发放额度"}</button>
      </fieldset>}
      {result && <p role="status" className={result.ok ? "text-emerald-700" : "text-red-700"}>{result.message}</p>}
    </form>
    {brand && subscription && <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 text-sm" aria-label="品牌开通记录">
      <h2 className="font-semibold">{brand.name} · {subscription.status === "active" ? "已开通高级版" : "高级版已到期"}</h2>
      <dl className="space-y-2 text-slate-600">
        <div>开通来源：{subscription.activationKind === "internal" ? "内部开通 · 收款 ¥0" : "付费合同开通 · 收款 ¥9,300"}</div>
        {subscription.activationKind === "internal" ? <div>用途：{subscription.activationNote}</div> : <><div>合同编号：{subscription.contractRef}</div><div>到账流水：{subscription.paymentReference}</div></>}
        <div>剩余额度：{subscription.balances.credits.available.toLocaleString()} 积分 · 新闻 {subscription.balances.news.available} 条 · 商业媒体 {subscription.balances.commercial.available} 条</div>
        <div>开通时间：{new Date(subscription.startedAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}</div>
        <div>操作人编号：{subscription.verifiedByUserId}</div>
      </dl>
      {canOpenMedia && <Link className="inline-flex rounded-md border border-blue-200 px-3 py-2 text-blue-700" href={`/account/premium/${encodeURIComponent(brand.id)}/media${brand.teamId ? `?teamId=${encodeURIComponent(brand.teamId)}` : ""}`}>进入媒体投放</Link>}
    </section>}
  </div>
}
