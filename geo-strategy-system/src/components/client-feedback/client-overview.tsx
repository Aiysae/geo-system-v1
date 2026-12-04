"use client"

import { ArrowRight, ChartNoAxesCombined } from "lucide-react"
import type { ClientExecutionProfile, ClientFeedbackReport } from "@/types/client-feedback"
import EffectDashboard, { NextActions } from "@/components/reports/effect-dashboard"
import s from "@/components/reports/effect-dashboard.module.css"

export default function ClientOverview({ reports, profile, onOpenReport }: {
  reports: ClientFeedbackReport[]
  profile: ClientExecutionProfile
  onOpenReport: (report: ClientFeedbackReport) => void
}) {
  // Only use published snapshots from the existing permission-filtered response.
  const latest = reports.filter(report => report.status === "published")
    .sort((a, b) => b.periodEnd.localeCompare(a.periodEnd) || b.createdAt.localeCompare(a.createdAt))[0]
  return <section id="client-overview" aria-label="客户项目概览" className={`${s.dashboard} ${s.surface}`}>
    <div className={s.heading}>
      <div><h2>项目进展与效果</h2>{latest ? <p className={s.muted}>{latest.periodStart} 至 {latest.periodEnd}</p> : null}</div>
      {latest ? <button type="button" onClick={() => onOpenReport(latest)} className={s.button}>查看完整报告<ArrowRight size={16} /></button> : null}
    </div>
    {latest ? <EffectDashboard snapshot={latest.snapshot} plans={profile.nextPlan} owner={profile.projectOwner} /> : <div><div className="flex items-start gap-3 py-3 text-slate-600"><ChartNoAxesCombined className="mt-0.5 h-5 w-5 shrink-0" /><div><strong className="block text-sm text-slate-700">暂无已发布报告</strong><p className="mt-1 text-sm leading-6">报告发布后会显示在这里，可先查看执行进度与记录。</p></div></div>{profile.nextPlan.some(plan => plan.trim()) ? <section className={s.panel}><NextActions plans={profile.nextPlan} owner={profile.projectOwner} /></section> : null}</div>}
  </section>
}
