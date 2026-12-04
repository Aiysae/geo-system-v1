import { MediaMark } from "./media-mark"
import { ModuleIcon } from "@/components/ui/module-icon"
import Link from "next/link"
import { notFound } from "next/navigation"
import { getMediaOrder, listMediaOrders, MediaError, type MediaState } from "@/lib/premium-media/store"
import type { PremiumScope } from "@/lib/premium/store"

const labels: Record<MediaState, string> = {
  queued: "待提交 · 预占 1 次",
  submitted: "已提交 · 预占 1 次",
  unknown: "待核实 · 预占 1 次",
  published: "已见刊 · 已用 1 次",
  rejected: "已退稿 · 已返还 1 次",
}

export async function MediaReceipts({ scope, teamId, orderId, before }: {
  scope: PremiumScope; teamId?: string; orderId?: string; before?: string
}) {
  const base = `/account/premium/${encodeURIComponent(scope.clientId)}/media` + (teamId ? `?teamId=${encodeURIComponent(teamId)}` : "")
  const query = (value: string) => base + (teamId ? "&" : "?") + value + "#media"
  let order: Awaited<ReturnType<typeof getMediaOrder>> | null
  let orders: Awaited<ReturnType<typeof listMediaOrders>>
  try {
    order = orderId ? await getMediaOrder(scope, orderId) : null
    orders = order ? [] : await listMediaOrders(scope, before)
  } catch (error) {
    if (error instanceof MediaError && [400, 404].includes(error.status)) notFound()
    throw error
  }
  return <section id="media" className="geo-panel space-y-3 p-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="geo-panel-title flex items-center gap-2"><ModuleIcon module="media" className="h-5 w-5 shrink-0" />媒体订单与见刊回执</h2>
      {!teamId && <Link href={`/account/premium?brand=${encodeURIComponent(scope.clientId)}#usage`} className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline"><ModuleIcon module="quota" className="h-4 w-4" />核对品牌额度</Link>}</div>
    {order ? <>
      <Link href={query("tab=orders")} className="text-sm text-blue-700">← 返回订单列表</Link>
      <h3 className="break-words font-medium">{order.title}</h3>
      <p className="text-sm font-medium" aria-label="订单额度汇总">共 {order.items.length} 条 · 已使用 {order.items.filter(item => item.state === "published").length} · 已返还 {order.items.filter(item => item.state === "rejected").length} · 处理中 {order.items.filter(item => !["published", "rejected"].includes(item.state)).length}</p>
      <p className="text-sm text-slate-600">{order.kind === "news" ? "新闻媒体" : "商业媒体"} · {order.accepted ? "运营已接单" : "等待运营接单"}</p>
      <details className="text-sm"><summary className="cursor-pointer text-blue-700">查看提交的定稿</summary>
        <p className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-3 leading-6">{order.body}</p></details>
      <ul className="divide-y divide-slate-100">{order.items.map(item => <li key={item.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-sm">
        <span className="inline-flex items-center gap-2 font-semibold"><MediaMark channel={{ kind: order.kind, iconPath: item.iconPath }} />{item.name}</span>
        <span className={item.state === "published" ? "font-semibold text-emerald-700" : item.state === "rejected" || item.state === "unknown" ? "font-semibold text-amber-800" : "text-slate-600"}>{labels[item.state]}</span>
        {item.state === "published" && item.url && <a href={item.url} target="_blank" rel="noopener noreferrer" className="text-blue-700 underline">查看见刊原文</a>}
        {item.state === "rejected" && item.note && <span className="text-slate-600">{item.note}</span>}
      </li>)}</ul>
    </> : <>
      {orders.length ? <ul className="divide-y divide-slate-100">{orders.map(row => <li key={row.id} className="space-y-1 py-2 text-sm">
        <Link className="break-words font-medium text-blue-700 underline" href={query("order=" + encodeURIComponent(row.id))}>{row.title}</Link>
        <p>{row.kind === "news" ? "新闻" : "商业媒体"} {row.count} 条 · 已见刊 {row.published} · 已退稿 {row.count - row.published - row.held} · 处理中 {row.held}</p>
        <span className="text-xs text-slate-500">{row.accepted ? "运营已接单" : "等待运营接单"}</span>
      </li>)}</ul> : <p className="text-sm text-slate-500">{before ? "已到最后一页。" : "暂无媒体订单。"}</p>}
      {orders.length === 30 && <Link className="mr-4 text-sm text-blue-700" href={query("tab=orders&before=" + encodeURIComponent(orders[29].id))}>更早订单</Link>}
      {before && <Link href={query("tab=orders")} className="text-sm text-blue-700">回到最新订单</Link>}
    </>}
  </section>
}
