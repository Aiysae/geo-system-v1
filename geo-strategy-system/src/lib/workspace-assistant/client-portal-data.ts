import "server-only"
import { NextRequest } from "next/server"
import { GET as feedback } from "@/app/api/client-feedback/[clientId]/route"
import { GET as reports } from "@/app/api/client-feedback/[clientId]/reports/route"
import { GET as plans } from "@/app/api/client-feedback/[clientId]/publishing-plans/route"
import { GET as history } from "@/app/api/penetration/history/route"
import { GET as historyRecord } from "@/app/api/penetration/history/[historyId]/route"
import { GET as workspace, PATCH as patchWorkspace } from "@/app/api/workspace/clients/[clientId]/route"
import { getClientExecutionActionDetail } from "@/lib/client-feedback/action-detail"
import { MODEL_LABELS } from "@/lib/model-labels"
import type { WorkspaceSectionSnapshot, WorkspaceVersions } from "@/lib/workspace-sync"
import type { Client, ModelKey, PenetrationHistoryListItem, PenetrationHistoryRecord } from "@/types"
import type { ClientExecutionAction, ClientExecutionProfile, ClientFeedbackReport } from "@/types/client-feedback"
import type { PublishingPlan } from "@/types/publishing-plan"
import type { AssistantScope } from "./store"

export type PortalKind = "report" | "feedback" | "history"
export type PortalSource = PortalKind | "plan" | "core" | "research" | "compare" | "diagnosis" | "difficulty" | "keywordStrategy" | "articleGeneration"
export type PortalRef = {kind:PortalKind; id:string}
export type PortalItem = PortalRef & {label:string; summary:string}
export type DeliveryView = ReturnType<typeof deliveryView>
async function body<T>(response: Response): Promise<T> {
  const value = await response.json()
  if (!response.ok) throw new Error(value.error || "当前授权范围内没有这项资料。")
  return value as T
}
const modelNames = (models?: ModelKey[]) => models?.map(model => MODEL_LABELS[model]).join("、") || "未设置"
export function deliveryView(scope: AssistantScope) {
  const context = {params:Promise.resolve({clientId:scope.clientId})}
  const request = (path:string) => {
    const url=new URL(path,"http://workspace.internal")
    if (scope.teamId) url.searchParams.set("teamId",scope.teamId)
    return new NextRequest(url)
  }
  const clientPath = "/api/workspace/clients/" + encodeURIComponent(scope.clientId)
  const feedbackPath = "/api/client-feedback/" + encodeURIComponent(scope.clientId)
  let feedbackPromise: Promise<{actions:ClientExecutionAction[];profile:ClientExecutionProfile}> | undefined
  let reportPromise: Promise<{reports:ClientFeedbackReport[]}> | undefined
  let historyPromise: Promise<PenetrationHistoryListItem[]> | undefined
  let planPromise: Promise<{current?:PublishingPlan}> | undefined
  const sections = new Map<string,Promise<{snapshot:WorkspaceSectionSnapshot}>>()
  function saved(section:string) {
    const current = sections.get(section) ?? workspace(request(clientPath+"?sections="+section),context).then(body<{snapshot:WorkspaceSectionSnapshot}>)
    sections.set(section,current)
    return current
  }
  const visibleFeedback = () => feedbackPromise ??= feedback(request(feedbackPath),context).then(body<{actions:ClientExecutionAction[];profile:ClientExecutionProfile}>)
  const visibleReports = () => reportPromise ??= reports(request(feedbackPath+"/reports"),context).then(body<{reports:ClientFeedbackReport[]}>)
  async function historyItems() {
    const items: PenetrationHistoryListItem[] = []
    for (let page = 1; items.length < 25; page++) {
      const next = await body<{items:PenetrationHistoryListItem[];hasMore:boolean}>(await history(request("/api/penetration/history?clientId="+encodeURIComponent(scope.clientId)+"&pageSize=50&page="+page)))
      items.push(...next.items)
      if (!next.hasMore) break
    }
    return items
  }
  async function items(kind: PortalKind, filter?:string): Promise<PortalItem[]> {
    if (kind==="report") return (await visibleReports()).reports
      .filter(r=> !filter || r.type===filter).map(r=>({kind,id:r.id,label:r.snapshot.reportTitle,summary:r.periodStart+" 至 "+r.periodEnd}))
    if (kind==="feedback") return (await visibleFeedback()).actions.map(a=>({kind,id:a.id,label:a.title,summary:a.occurredAt.slice(0,10)+(a.status==="completed"?" 已完成":" 已计划")}))
    return (await (historyPromise ??= historyItems())).map(r=>({kind,id:r.id,label:r.createdAt.slice(0,10)+" "+r.summary.ourBrand+" 检测",
      summary:r.summary.questionCount+" 道问题，"+r.summary.modelCount+" 个模型，完成 "+r.summary.completedSlots+"/"+r.summary.totalSlots+" 个检测单元"}))
  }
  async function detail(ref:PortalRef,raw?:boolean) {
    if (ref.kind==="report") {
      const r = (await visibleReports()).reports.find(r=>r.id===ref.id)
      if (!r) return "这份报告当前未向你发布。"
      const snapshot=r.snapshot
      const metrics=[["起始检测",snapshot.comparison?.baseline],["当前检测",snapshot.comparison?.current]] as const
      const results=metrics.flatMap(([label,metric])=>metric ? [label+" · "
        + (typeof metric.penetrationRate === "number" ? "品牌渗透率 "+(metric.penetrationRate*100).toFixed(1)+"%，" : "")
        + metric.completedSlots+"/"+metric.totalSlots+" 个检测单元，来源网站 "+metric.uniqueDomainCount+" 个。"] : [])
      const progress=snapshot.publicationProgress
      const actions=(snapshot.actions || []).map(a=>[a.occurredAt.slice(0,10),a.title,a.description].filter(Boolean).join(" · "))
      return [snapshot.reportTitle,r.periodStart+" 至 "+r.periodEnd,...snapshot.executiveSummary,...results,
        results.length ? snapshot.comparison.comparabilityNote : "",
        progress ? "发布进度：计划 "+progress.plannedCount+" 次，实际发布 "+progress.actualCount+" 次。" : "",
        ...(actions.length ? ["执行记录",...actions] : []),
        ...(snapshot.nextPlan?.length ? ["下一步",...snapshot.nextPlan] : [])].filter(Boolean).join("\n")
    }
    if (ref.kind==="feedback") {
      const d = await getClientExecutionActionDetail({userId:scope.userId,clientId:scope.clientId,actionId:ref.id})
      return [d.action.title,d.action.description,...d.evidence.map(e=>e.label+" "+e.url)].filter(Boolean).join("\n")
    }
    const r = await body<PenetrationHistoryRecord>(await historyRecord(request("/api/penetration/history/"+encodeURIComponent(ref.id)+(raw?"?view=full":"?view=overview")),
      {params:Promise.resolve({historyId:ref.id})}))
    if (r.clientId!==scope.clientId) return "本企业没有这条检测记录。"
    const stats = r.result?.aggregated
    if (raw) {
      const lines = Object.entries(r.result?.byModel || {}).flatMap(([m,rows])=>(rows || []).map(row=>MODEL_LABELS[m as ModelKey]+" · "+row.question+"\n"+row.answer))
      return lines.length ? lines.slice(0,15).join("\n\n").slice(0,18000) : "当前可见的是检测概览，这次检测没有对你开放原始回答。"
    }
    return [r.summary.ourBrand+" · "+r.createdAt.slice(0,10),r.summary.questionCount+" 道问题，"+r.summary.modelCount+" 个模型，已完成 "+r.summary.completedSlots+"/"+r.summary.totalSlots+" 个检测单元。",
      stats?.totalSlots ? "品牌提及率 "+(100*stats.ourMentions/stats.totalSlots).toFixed(1)+"%" : ""].filter(Boolean).join("\n")
  }
  async function overview(source: Exclude<PortalSource,PortalKind>) {
    if (source==="plan") {
      const current = (await (planPromise ??= plans(request(feedbackPath+"/publishing-plans"),context).then(body<{current?:PublishingPlan}>))).current
      if (!current) return "当前没有向你开放的生效发布规划。"
      return [current.clientName+" · 发布规划（第 "+current.version+" 版）",current.input.startDate+" 至 "+current.input.endDate,
        "计划发布 "+current.calculation.summary.totalPublicationCount+" 次",...current.calculation.tasks.slice(0,20).map(task=>[task.plannedDate,task.platformName,task.title].filter(Boolean).join(" · "))].join("\n")
    }
    const section = source==="compare"?"research":source
    const snapshot = (await saved(section)).snapshot
    const client = snapshot.sections[section] as Partial<Client> | undefined
    if (!client) return "当前企业在这个模块还没有已保存的结果。"
    switch(source) {
      case "core": return [client.ourBrand || client.name,"检测模型："+modelNames(client.selectedModels),"检测问题",...(client.questions || [])].join("\n")
      case "research": return client.research?.executiveSummary || "还没有保存的调研报告。"
      case "compare": return client.competitorCompare?.positioningSummary || "还没有保存的竞品对比。"
      case "diagnosis": return client.diagnosis ? ["GEM 评分 "+client.diagnosis.gemScore,...Object.entries(client.diagnosis.modelDiagnosis || {}).map(([key,item])=>MODEL_LABELS[key as ModelKey]+" · "+item.fix)].join("\n") : "还没有保存的诊断结果。"
      case "difficulty": return client.difficultyAssessments?.map(d=>d.createdAt.slice(0,10)+" · "+d.result.summary).join("\n") || "还没有保存的难度评估。"
      case "keywordStrategy": return client.keywordStrategy?.strategyPlan ? Object.values(client.keywordStrategy.strategyPlan.keyword_strategy || {}).flat().map(k=>k.keyword).filter(Boolean).join("、") || "策略中暂无关键词。" : "还没有保存的关键词策略。"
      case "articleGeneration": return client.articleGeneration?.output?.slice(0,20000) || "还没有保存的单篇成稿。"
    }
  }
  async function saveDetectionInputs(patch:Pick<Partial<Client>,"questions"|"selectedModels">,expectedVersions: WorkspaceVersions) {
    await body(await patchWorkspace(new NextRequest(new URL(clientPath,"http://workspace.internal"),{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({patch,expectedVersions})}),context))
  }
  return {items, detail, overview, saved, saveDetectionInputs}
}
