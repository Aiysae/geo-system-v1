import { ModuleIcon } from "@/components/ui/module-icon"
import Link from "next/link"
import { PremiumWorkspaceFrame } from "@/components/premium-workspace/premium-workspace-frame"
import { readBrandKeywords } from "@/lib/premium-insights/store"
import { buildWorkspaceResultUrl } from "@/lib/workspace-navigation"
import { listPenetrationHistoryRecords } from "@/lib/penetration/history-store"
import { KeywordPanel } from "./keyword-panel"
import { getPremiumPageContext } from "../../page-context"
import { PremiumUnavailable } from "../../workflow-links"

export const dynamic = "force-dynamic"
export default async function BrandInsights({ params, searchParams }: {
  params: Promise<{ clientId: string }>
  searchParams: Promise<{ view?: string }>
}) {
  const [{ clientId }, query] = await Promise.all([params, searchParams])
  const topics = query.view === "topics"
  const key = encodeURIComponent(clientId)
  const context = await getPremiumPageContext("/account/premium/" + key + "/insights", clientId)
  const frame = { userId: context.userId, isAdmin: context.isAdmin, brands: context.brands, clientId, activeModule: "insights" as const,
    title: topics ? "选题词库" : "效果概览", subtitle: topics ? "整理关键词，选择本次需要写作的主题。" : "查看最近检测结果，按依据安排下一步。", brandQuota: context.brandQuota }
  if (!context.scope || context.subscription?.status !== "active") return <PremiumWorkspaceFrame {...frame}>
    <PremiumUnavailable clientId={clientId} expired={context.subscription?.status === "expired"} />
  </PremiumWorkspaceFrame>
  if (topics) {
    const words = await readBrandKeywords(context.scope)
    return <PremiumWorkspaceFrame {...frame}><KeywordPanel key={clientId} clientId={clientId} initial={words} /></PremiumWorkspaceFrame>
  }
  const history = await listPenetrationHistoryRecords(context.scope.ownerUserId, { clientId, status: "succeeded", pageSize: 2 })
  const [latest, previous] = history.items
  const rate = latest?.summary.penetrationRate
  const previousRate = previous?.summary.penetrationRate
  const difference = typeof rate === "number" && typeof previousRate === "number" ? (rate - previousRate) * 100 : null
  return <PremiumWorkspaceFrame {...frame}><div className="space-y-5">
    <section className="geo-panel space-y-4 p-5" aria-label="最近完成的 GEO 检测">
      <h2 className="flex items-center gap-2 font-semibold"><ModuleIcon module="penetration" className="h-5 w-5 shrink-0" />{latest ? "最近检测结果" : "还没有检测结果"}</h2>
      {latest ? <>
        <p className="text-sm text-muted-foreground">检测时间 {new Date(latest.completedAt || latest.updatedAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}</p>
        <p>品牌被提及率 <strong className="tabular-nums">{typeof rate === "number" ? (rate * 100).toFixed(1) + "%" : "尚无有效结果"}</strong></p>
        {difference !== null && <p className="text-sm">较上一份已完成报告{difference > 0 ? "增加 " : difference < 0 ? "减少 " : "持平"}{difference !== 0 ? Math.abs(difference).toFixed(1) + " 个百分点" : ""}。<span className="text-muted-foreground">比较前请核对两次问题与模型范围。</span></p>}
        <p className="text-sm text-muted-foreground">有效回答 {latest.summary.completedSlots}/{latest.summary.totalSlots} · 问题 {latest.summary.questionCount} 个 · 模型 {latest.summary.modelCount} 个</p>
        {latest.summary.completedSlots < latest.summary.totalSlots && <p className="text-sm text-amber-800">本次有效回答少于计划样本，先查看未完成项，再判断变化。</p>}
        <Link className="inline-flex rounded-lg bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90" href={buildWorkspaceResultUrl({ clientId, module: "penetration", view: "report-history" })}>查看完整报告与依据</Link>
      </> : <>
        <p className="text-sm leading-6 text-muted-foreground">运行一次 GEO 检测，了解品牌在所选问题与模型回答中的表现。</p>
        <Link className="inline-flex rounded-lg bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90" href={buildWorkspaceResultUrl({ clientId, module: "penetration" })}>开始检测</Link>
      </>}
    </section>
    <div className="flex flex-wrap gap-x-5 gap-y-3 text-sm text-primary">
      <Link href={buildWorkspaceResultUrl({ clientId, module: "diagnosis" })}>诊断网站内容</Link>
      <Link href={buildWorkspaceResultUrl({ clientId, module: "difficulty" })}>评估竞争难度</Link>
      <Link href={"/account/premium/" + key + "/site?tab=leads"}>查看官网客户线索</Link>
    </div>
  </div></PremiumWorkspaceFrame>
}
