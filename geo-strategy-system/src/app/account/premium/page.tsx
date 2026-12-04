import { ModuleIcon } from "@/components/ui/module-icon"
import Link from "next/link"
import { redirect } from "next/navigation"
import { PremiumWorkspaceFrame } from "@/components/premium-workspace/premium-workspace-frame"
import { listPremiumUsage } from "@/lib/premium/store"
import { getFeaturePrice } from "@/lib/pricing"
import type { PremiumAction } from "@/lib/premium/types"
import { getPremiumPageContext } from "./page-context"
import { PremiumUnavailable, PremiumWorkflowLinks } from "./workflow-links"

export const dynamic = "force-dynamic"

function chargeLabel(action: PremiumAction) {
  if (action === "public_text_answer") return "访客问答"
  if (action === "knowledge_import") return "企业资料批量提炼"
  if (action === "standard_article") return "标准文章生成"
  if (action === "site_build") return "AI 官网生成"
  if (action === "site_section") return "官网栏目重生成"
  if (action === "employee_voice_answer") return "访客语音问答"
  if (action === "employee_presentation") return "员工 PPT 生成"
  if (action === "employee_meeting") return "录音及会议总结"
  if (action === "keyword_titles") return "关键词策略 · 标题生成"
  return getFeaturePrice(action).label
}

export default async function PremiumAccountPage({ searchParams }: {
  searchParams: Promise<{ brand?: string; order?: string; before?: string }>
}) {
  const { brand: requested, order, before } = await searchParams
  const context = await getPremiumPageContext("/account/premium" + (requested ? "?brand=" + encodeURIComponent(requested) : ""), requested)
  const { brands, brand, scope, subscription: sub, brandQuota } = context
  if (brand && (order || before)) {
    const query = new URLSearchParams({ ...(order ? { order } : {}), ...(before ? { before } : {}) })
    redirect(`/account/premium/${encodeURIComponent(brand.id)}/media?${query}#media`)
  }
  const usage = scope && sub ? await listPremiumUsage(scope, 20) : []
  const labels = { credits: "算力积分", news: "新闻额度", commercial: "商业媒体额度" }
  return <PremiumWorkspaceFrame userId={context.userId} isAdmin={context.isAdmin} brands={brands} clientId={brand?.id} activeModule="quota" title="套餐与账单"
    subtitle="查看当前品牌的可用额度、处理中用量与最近扣分记录。" brandQuota={brandQuota}>
    <div className="space-y-5">
      {brand && <PremiumWorkflowLinks clientId={brand.id} current="quota" />}
      {!sub || !brand ? <PremiumUnavailable clientId={brand?.id} /> : <>
        <section aria-label="套餐权益" className="geo-panel overflow-hidden">
          <div className="geo-panel-header flex-wrap">
            <div><h2 className="geo-panel-title">{brand.name} · {sub.status === "active" ? "服务中" : "服务已到期"}</h2>
              <p className="mt-1 text-xs text-muted-foreground">{sub.expiresAt
                ? `有效至 ${new Date(Date.parse(sub.expiresAt) - 1).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" })}`
                : "按签约条款提供服务"}</p></div>
            <Link href={`/account/premium/${encodeURIComponent(brand.id)}/media`} className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"><ModuleIcon module="media" className="h-4 w-4" />查看媒体订单与回执</Link>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-100 text-left text-sm">
              <thead className="geo-table-head"><tr>{["权益", "可用", "已用", "处理中"].map(label => <th className="px-4 py-3 font-medium" key={label}>{label}</th>)}</tr></thead>
              <tbody>{(["credits", "news", "commercial"] as const).map(key => {
                const quota = sub.balances[key]
                return <tr className="border-t border-border" key={key}><th className="px-4 py-4 font-medium"><span className="inline-flex items-center gap-2"><ModuleIcon module={key === "credits" ? "quota" : key === "news" ? "media" : "commercial"} className="h-4 w-4 shrink-0 text-slate-500" />{labels[key]}</span></th>
                  <td className="px-4 py-4 font-semibold tabular-nums text-primary">{quota.available.toLocaleString("zh-CN")}</td>
                  <td className="px-4 py-4 tabular-nums">{quota.spent.toLocaleString("zh-CN")}</td>
                  <td className="px-4 py-4 tabular-nums">{quota.held.toLocaleString("zh-CN")}</td></tr>
              })}</tbody>
            </table>
          </div>
          <p className="border-t border-border px-4 py-3 text-xs leading-6 text-muted-foreground">处理中用量为已预占额度。媒体见刊后计入已用，确认退稿后返还；生成任务处理失败时退回积分。</p>
        </section>
        <section className="geo-panel overflow-hidden" id="usage">
          <div className="geo-panel-header"><h2 className="geo-panel-title">最近算力记录</h2><span className="text-xs text-muted-foreground">最近 20 条 · 北京时间</span></div>
          {usage.length ? <ul className="divide-y divide-border px-4">{usage.map(row => <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
            <span className="font-medium">{chargeLabel(row.action)}</span>
            <time className="text-xs text-muted-foreground">{new Date(row.createdAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}</time>
            <span className="tabular-nums">{row.status === "settled" ? "已扣" : row.status === "reserved" ? "处理中，预留" : "已退回"} {row.credits} 分</span>
          </li>)}</ul> : <p className="p-5 text-sm text-muted-foreground">暂无使用记录。完成内容生成或员工办公任务后，可在这里核对扣分。</p>}
        </section>
      </>}
    </div>
  </PremiumWorkspaceFrame>
}
