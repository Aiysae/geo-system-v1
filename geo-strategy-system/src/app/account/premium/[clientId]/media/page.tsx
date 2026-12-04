import Link from "next/link"
import { PremiumWorkspaceFrame } from "@/components/premium-workspace/premium-workspace-frame"
import { listMediaChannels } from "@/lib/premium-media/store"
import { listSystemOutputRecords } from "@/lib/system-output/store"
import { getMediaPageContext } from "../../media-page-context"
import { MediaOrderForm } from "../../media-order-form"
import { MediaReceipts } from "../../media-receipts"
import { PremiumUnavailable, PremiumWorkflowLinks } from "../../workflow-links"

export const dynamic = "force-dynamic"

export default async function PremiumMediaPage({ params, searchParams }: {
  params: Promise<{ clientId: string }>
  searchParams: Promise<{ order?: string; before?: string; source?: string; output?: string; tab?: string; teamId?: string }>
}) {
  const [{ clientId }, query] = await Promise.all([params, searchParams])
  const teamId = typeof query.teamId === "string" && query.teamId.trim() ? query.teamId : undefined
  const base = `/account/premium/${encodeURIComponent(clientId)}/media` + (teamId ? `?teamId=${encodeURIComponent(teamId)}` : "")
  const context = await getMediaPageContext(base, clientId, teamId)
  const { subscription: sub, scope } = context
  const showOrders = !!query.order || query.tab === "orders" || !!query.before
  const [channels, outputs] = sub?.status === "active" && scope && !showOrders ? await Promise.all([
    listMediaChannels(),
    listSystemOutputRecords(scope.ownerUserId, { clientId, kind: "article_generation", status: "succeeded", pageSize: 30 }),
  ]) : [[], null]
  return <PremiumWorkspaceFrame userId={context.userId} isAdmin={context.isAdmin} brands={context.brands} clientId={clientId} activeModule="media" title="媒体投放与回执"
    subtitle="从媒体目录选用栏目，沿用本品牌稿件与合同额度，全程跟进运营接单和发布回执。" brandQuota={context.brandQuota} access={context.access}>
    <div className="space-y-5">
      <PremiumWorkflowLinks clientId={clientId} current="media" />
      <nav aria-label="媒体投放" className="flex gap-5 border-b border-border pb-3 text-sm"><Link aria-current={!showOrders ? "page" : undefined} className={!showOrders ? "font-semibold text-primary" : "text-slate-600"} href={base}>选购媒体</Link><Link aria-current={showOrders ? "page" : undefined} className={showOrders ? "font-semibold text-primary" : "text-slate-600"} href={base + (teamId ? "&" : "?") + "tab=orders"}>订单与回执</Link></nav>
      {!sub || !scope ? <PremiumUnavailable clientId={clientId} teamId={teamId} /> : <>
        {sub.status === "active" && !showOrders && context.canOrder && <MediaOrderForm key={clientId} userId={context.userId} clientId={clientId} teamId={teamId} subscriptionId={sub.id} channels={channels}
          available={{ news: sub.balances.news.available, commercial: sub.balances.commercial.available }}
          outputs={(outputs?.items || []).map(item => ({ id: item.id, title: item.summary.title, at: item.completedAt || item.createdAt }))}
          preferWorkspace={query.source === "workspace"} initialOutput={query.output} />}
        {sub.status === "active" && !showOrders && !context.canOrder && <p className="text-sm text-slate-600">当前账号可查看订单；下单需要团队文章执行权限。</p>}
        {sub.status !== "active" && <PremiumUnavailable clientId={clientId} teamId={teamId} expired />}
        {showOrders && <MediaReceipts scope={scope} teamId={teamId} orderId={query.order} before={query.before} />}
      </>}
    </div>
  </PremiumWorkspaceFrame>
}
