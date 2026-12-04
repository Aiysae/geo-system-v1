import Link from "next/link"
import { notFound, redirect } from "next/navigation"
import { Newspaper } from "lucide-react"
import { AdminHeader } from "@/components/admin/admin-header"
import { getCurrentUser, getUserById } from "@/lib/auth"
import { isAdminUser } from "@/lib/admin"
import { workspaceStoreBackend } from "@/lib/workspace-store"
import { getMediaInbox, getMediaOrder, listMediaChannels, listMediaOrders, MediaError } from "@/lib/premium-media/store"
import { mediaKinds } from "@/lib/premium-media/types"
import { ChannelForm, OrderOperations } from "./operations"

export const dynamic = "force-dynamic"
const path = "/admin/premium/media"
const card = "geo-panel p-5"

export default async function AdminMediaPage({ searchParams }: {
  searchParams: Promise<{ order?: string; view?: string; before?: string }>
}) {
  const user = await getCurrentUser()
  if (!user) redirect("/sign-in?redirect_url=/admin/premium/media")
  if (!isAdminUser(user)) notFound()
  const { order, view, before } = await searchParams
  return <div className="geo-app-surface min-h-screen geo-workspace-bg">
    <AdminHeader title="势途 GEO · 管理后台" subtitle="高级版媒体投放" icon={<Newspaper className="h-5 w-5 text-white" />} active="media" />
    <main className="mx-auto max-w-5xl space-y-5 px-4 py-6 md:px-8">
      <header><h1 className="geo-display-title text-xl font-bold text-foreground">媒体订单工作台</h1>
        <p className="mt-2 text-sm text-muted-foreground">按品牌接单、登记栏目回执，见刊或退稿后同步客户额度。</p></header>
      {workspaceStoreBackend() !== "postgres" ? <p className={card}>启用 PostgreSQL 工作区后，可在此接收品牌媒体订单。</p>
        : order ? <OrderDetail orderId={order} adminId={user.id} /> : <OrderList pending={view === "pending"} before={before} />}
    </main>
  </div>
}

async function OrderDetail({ orderId, adminId }: { orderId: string; adminId: string }) {
  const order = await getMediaOrder({ admin: true }, orderId).catch(invalidOrder)
  const operator = order.acceptedBy && order.acceptedBy !== adminId ? await getUserById(order.acceptedBy) : null
  return <>
    <Link href={path} className="inline-block text-sm text-blue-700">← 返回订单列表</Link>
    <section className={card}>
      <p className="text-sm text-slate-600">{order.brandName} · {mediaKinds[order.kind].label} · {order.items.length} 个栏目</p>
      <h2 className="mt-2 break-words text-xl font-semibold">{order.title}</h2>
      <details className="mt-4 text-sm"><summary className="cursor-pointer font-medium text-blue-700">查看客户确认的定稿</summary>
        <p className="mt-3 whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-4 leading-7">{order.body}</p></details>
    </section>
    <OrderOperations orderId={order.id} accepted={order.accepted} items={order.items}
      operator={order.acceptedBy === adminId ? "你" : operator?.name || operator?.email || "运营"} />
  </>
}

function invalidOrder(error: unknown): never {
  if (error instanceof MediaError && [400, 404].includes(error.status)) notFound()
  throw error
}

async function OrderList({ pending, before }: { pending: boolean; before?: string }) {
  const [orders, inbox, channels] = await Promise.all([
    listMediaOrders({ admin: true }, before, pending).catch(invalidOrder), getMediaInbox(), listMediaChannels(),
  ])
  const view = pending ? "?view=pending" : "?view=all"
  return <>
    <section className={card} aria-label="媒体订单列表">
      <nav className="flex flex-wrap items-center gap-3 border-b border-slate-200 pb-3 text-sm" aria-label="筛选媒体订单">
        <Link href={path} aria-current={!pending ? "page" : undefined} className={!pending ? "font-bold text-blue-700" : "text-slate-600"}>全部订单</Link>
        <Link href={path + "?view=pending"} aria-current={pending ? "page" : undefined} className={pending ? "font-bold text-blue-700" : "text-slate-600"}>待接单 {inbox.pendingCount}</Link>
      </nav>
      {orders.length ? <ul className="divide-y divide-slate-100">{orders.map(order => <li key={order.id}>
        <Link href={path + "?order=" + order.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg px-1 py-3 text-sm hover:bg-slate-50">
          <span className="min-w-0 flex-1"><strong className="block break-words text-blue-700">{order.title}</strong>
            <span className="mt-1 block text-xs text-slate-600">{order.brandName} · {mediaKinds[order.kind].label} · {order.count} 个栏目 · 已见刊 {order.published}</span></span>
          <span className={`rounded-full px-2 py-1 text-xs ${order.accepted ? "bg-slate-100 text-slate-700" : "bg-amber-50 text-amber-800"}`}>
            {order.accepted ? (order.held ? "已接单" : "已结案") : "待接单"}</span>
          <time className="text-xs text-slate-500">{order.createdAt.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}</time>
        </Link>
      </li>)}</ul> : <p className="py-5 text-sm text-slate-600">{pending ? "暂无待接订单。" : "暂无媒体订单。"}</p>}
      {orders.length === 30 && <Link className="mr-4 text-sm text-blue-700" href={path + view + "&before=" + orders[29].id}>更早订单</Link>}
      {before && <Link className="text-sm text-blue-700" href={path + view}>回到最新订单</Link>}
    </section>
    <details className={card}><summary className="cursor-pointer font-semibold">可投放栏目 · {channels.length}</summary>
      <p className="mt-2 text-sm text-slate-600">登记后，该栏目将出现在对应类别的客户下单页。</p>
      <ChannelForm channels={channels} />
      {channels.length > 0 && <ul className="mt-4 max-h-60 divide-y divide-slate-100 overflow-y-auto border-t text-sm">{channels.map(channel =>
        <li className="flex flex-wrap items-center gap-2 py-2" key={channel.id}><span className="text-xs text-slate-500">{mediaKinds[channel.kind].label}</span>
          <span>{channel.name}</span><span className="break-all text-xs text-slate-600">{channel.hostname}</span></li>)}</ul>}
    </details>
  </>
}
