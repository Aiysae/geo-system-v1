import "server-only"
import { estimateAgentAction } from "@/lib/agent/action-catalog"
import { createBackgroundJob, getBackgroundJob } from "@/lib/background-jobs"
import { createClientFeedbackReport } from "@/lib/client-feedback/report-service"
import { getClientExecutionProfile, feedbackPeriodForDate, shanghaiDateOnly } from "@/lib/client-feedback/store"
import { submitPenetrationJob } from "@/lib/penetration/job-creation"
import { getPenetrationJob } from "@/lib/penetration/jobs"
import { normalizePenetrationSamplesPerQuestion } from "@/lib/penetration/user-location"
import { requireOperationAccess } from "@/lib/team-access"
import { getWorkspaceClientSections, listWorkspaceClients } from "@/lib/workspace-store"
import { MODEL_LABELS } from "@/lib/model-labels"
import type { Client } from "@/types"
import { extractMarkdownTitle } from "@/lib/article-publishing/content"
import { loadConversationArticle, readSource } from "./article-source"
import type { NativeIntent } from "./native-language"
import type { AssistantScope, AssistantState } from "./store"

const actions = { detect: "penetration.run", competitors: "research.compare", keywords: "keyword.strategy.run", rewrite: "article.rewrite", report: "feedback.report.create" } as const
const modules = { detect: "penetration", competitors: "research", keywords: "keyword", rewrite: "article", report: "feedback" } as const
const jobs = { competitors: "competitorCompare", keywords: "keywordStrategy", rewrite: "articleGeneration" } as const
export type NativeTask = { delivered?: boolean; kind: NativeIntent["kind"]; id: string; label: string; sourceId?: string; sourceJob?: string; decisionFocus?: boolean }
export type NativePlan = { kind: NativeIntent["kind"]; payload: Record<string, unknown>; label: string; requestId: string; sourceId?: string; sourceJob?: string; decisionFocus?: boolean }
export type NativeSlot = "questions" | "models" | "competitors" | "industry" | "article"
export class MissingNativeInput extends Error {
  constructor(readonly slot: NativeSlot, message: string) { super(message) }
}
export async function nativeAccess(scope: AssistantScope, kind: NativeIntent["kind"], read = false) {
  const access = await requireOperationAccess({ userId: scope.userId, clientId: scope.clientId, teamId: scope.teamId,
    module: modules[kind], action: read ? "view" : kind === "report" ? "edit" : "execute" })
  if (access.dataOwnerUserId !== scope.ownerId || access.teamId !== scope.teamId || (!read && access.billingUserId !== scope.billingUserId)) throw new Error("企业或团队权限已变化，请重新打开对话。")
  return access
}
export async function prepareNativePlan(state: AssistantState, intent: NativeIntent, requestId: string): Promise<NativePlan> {
  const { scope } = state
  const access = await nativeAccess(scope, intent.kind)
  const sections = intent.kind === "keywords" ? ["keywordStrategy", "knowledgeBase"] as const
    : intent.kind === "competitors" ? ["research"] as const : intent.kind === "rewrite" ? ["articleGeneration"] as const : []
  const snapshot = await getWorkspaceClientSections(scope.ownerId, scope.clientId, sections)
  if (!snapshot) throw new Error("企业资料不存在或已移除。")
  const client = Object.assign({}, ...Object.values(snapshot.sections)) as Client
  const context = { clientId: scope.clientId, teamId: scope.teamId, requestId }
  const brand = client.ourBrand || client.name
  const common = { ourBrand: brand, subjectType: client.subjectType, personProfile: client.personProfile, industry: client.industry, competitors: client.competitors || [] }
  const kind = intent.kind
  if (intent.kind === "detect") {
    const models = intent.models.length ? intent.models : client.selectedModels || []
    const savedQuestions = intent.questions?.length ? intent.questions : client.questions || []
    if (intent.count !== undefined && (!Number.isInteger(intent.count) || intent.count < 1 || intent.count > savedQuestions.length)) throw new MissingNativeInput("questions", `当前可用问题有 ${savedQuestions.length} 道。请分行给出本次要检测的问题。`)
    const questions = intent.count ? savedQuestions.slice(0, intent.count) : savedQuestions
    if (!models.length) throw new MissingNativeInput("models", "要在哪个模型上检测？可以回复“豆包”或“豆包和千问”。")
    if (!questions.length) throw new MissingNativeInput("questions", "这个企业还没有检测问题。请回复要检测的具体问题，多道题可分行填写。")
    if (intent.samples !== undefined && ![1,2,3].includes(intent.samples)) throw new Error("每个问题目前支持 1 至 3 次采样，请调整后重新提交。")
    const samplesPerQuestion = intent.samples ?? normalizePenetrationSamplesPerQuestion(client.penetrationSamplesPerQuestion)
    return { kind, requestId, label: `检测${brand}在${models.map(m => MODEL_LABELS[m]).join("、")}的提及情况，${questions.length} 道问题，每题采样 ${samplesPerQuestion} 次。问题：${questions.slice(0,4).join(" / ")}${questions.length > 4 ? " 等" : ""}`,
      payload: { ...context, ...common, models, questions, brandAliases: client.brandAliases, userLocation: client.penetrationUserLocation, samplesPerQuestion } }
  }
  if (intent.kind === "competitors") {
    const industry = intent.industry || client.industry
    const selected = intent.names || (client.competitorCompareSelectedCompetitors?.length ? client.competitorCompareSelectedCompetitors : client.competitors) || []
    if (!selected.length || selected.length > 5) throw new MissingNativeInput("competitors", "希望和哪几家竞品对比？请回复 1 至 5 家企业的名称。")
    if (!industry) throw new MissingNativeInput("industry", "这次竞品对比针对哪个行业？")
    return { kind, requestId, decisionFocus:intent.decisionFocus, label: `按${industry}行业资料对比${brand}与${selected.join("、")}${intent.decisionFocus ? "，列出影响采购选择的差异" : ""}`, payload: { ...context, ...common, industry, website: client.website, selectedCompetitors: selected } }
  }
  if (intent.kind === "keywords") {
    const saved = client.keywordStrategy
    const profile = saved?.extractedProfile || { project_name: brand, industry: client.industry, subject_type: client.subjectType,
      audience: saved?.audience || client.knowledgeBase?.audiences?.join("、"), product_description: saved?.productDesc || client.knowledgeBase?.products?.join("、"),
      competitors: (client.competitors || []).map((text, i) => ({ id: String(i), text, enabled: true, confidence: "medium" })) }
    return { kind, requestId, label: `基于${brand}的企业资料生成关键词策略`, payload: { ...context, profile: { ...profile, geo_goals: [saved?.geoGoals, intent.brief].filter(Boolean).join("\n") },
        strategySettings: { target_region: saved?.locationTerms, language_style: saved?.strategyLanguageStyle,
          custom_language_style: saved?.strategyCustomLanguageStyle, custom_keywords: saved?.strategyCustomKeywords?.split(/[、,，;；\n]+/u).map(s => s.trim()).filter(Boolean) } } }
  }
  if (intent.kind === "rewrite") {
    const ids = state.latestArticles
    if (!intent.title && /(?:上次|上周|上个月|昨天|前天|以前|上(?:一)?(?:轮|批)|上一组|前一组)/u.test(intent.instruction)) {
      throw new MissingNativeInput("article", "这句话指定的是历史稿件。请回复完整标题，我会在本企业对话的已保存稿件里核对。")
    }
    const named = intent.title ? state.outputs.filter(o => o.kind === "article" && o.title === intent.title) : []
    const selected = ids.find(id => id === state.selectedArticleId)
    const other = /(?:另一|另外一|剩下那)篇/u.test(intent.instruction)
    const implied = other ? selected && ids.length === 2 ? ids.find(id => id !== selected) : undefined
      : /[这那]篇|该稿|此稿/u.test(intent.instruction) ? selected : undefined
    const id = intent.title ? named.length === 1 ? named[0].id : undefined
      : intent.ordinal ? ids[intent.ordinal - 1] : implied || (!other && ids.length === 1 ? ids[0] : undefined)
    const source = id && await loadConversationArticle(state, access, id, ids.indexOf(id) + 1 || undefined)
    if (!source) {
      const choices = ids.map((id, i) => `${i + 1}. ${state.outputs.find(o => o.id === id)?.title || (id.startsWith("batch:") ? "运营稿件" : "暂无可用原稿")}`)
      throw new MissingNativeInput("article", choices.length ? "要改写哪一篇？请回复稿件序号或完整标题。\n" + choices.join("\n") : "这段对话中还没有可改写的成稿。可以先写一篇文章。")
    }
    const sourceJob = source.jobId || source.id
    return { kind, requestId, label: `改写《${source.title}》。要求：${intent.instruction}`, sourceId: source.id, sourceJob,
      payload: { ...context, promptKey: "rewrite", outputKind: "article", assistantRevisionSource: sourceJob,
        assistantRevisionInstruction: intent.instruction, coreQuestion: source.title, modelProvider: client.articleGeneration?.modelProvider, model: client.articleGeneration?.model } }
  }
  const today = shanghaiDateOnly()
  const d = new Date(today + "T00:00:00Z")
  d.setUTCDate(d.getUTCDate() - (d.getUTCDay() || 7))
  const targetDate = intent.targetDate || (intent.previousWeek ? d.toISOString().slice(0,10) : today)
  const profile = await getClientExecutionProfile(scope.ownerId, scope.clientId)
  const period = feedbackPeriodForDate(profile, "weekly", targetDate)
  if (targetDate > today) throw new Error("周报截止日期晚于今天，请给出已结束的日期。")
  return { kind, requestId, label: `生成${brand}的周报草稿（${period.start} 至 ${period.end}）`, payload: { ...context, type: "weekly", targetDate, publish: false } }
}
export function nativePrice(plan: NativePlan) { return estimateAgentAction(actions[plan.kind], plan.payload).credits }

export async function submitNativePlan(scope: AssistantScope, plan: NativePlan): Promise<{ text: string; task?: NativeTask }> {
  const access = await nativeAccess(scope, plan.kind)
  const common = { clientId: scope.clientId, teamId: scope.teamId, requestId: plan.requestId }
  if (plan.kind === "report") {
    const profile = await getClientExecutionProfile(scope.ownerId, scope.clientId)
    const period = feedbackPeriodForDate(profile, "weekly", String(plan.payload.targetDate))
    const client = (await listWorkspaceClients(scope.ownerId)).find(entry => entry.client.id === scope.clientId)?.client
    if (!client) throw new Error("企业资料已移除。")
    const { report } = await createClientFeedbackReport({ ownerUserId: scope.ownerId, actorUserId: scope.userId, client, profile, period, publish: false, requestId: plan.requestId })
    return { text: [`${report.snapshot.reportTitle}（${report.periodStart} 至 ${report.periodEnd}）已保存为草稿。`, ...report.snapshot.executiveSummary, `报告编号 ${report.id}`].join("\n") }
  }
  let id: string
  if (plan.kind === "detect") {
    const admission = await submitPenetrationJob({ ...plan.payload, ...common, actorUserId: scope.userId, operation: "replace", requireAllModelsReady: true, origin: "manual" })
    id = admission.job.id
  } else {
    if (plan.kind === "rewrite" && plan.sourceJob) await readSource(access, plan.sourceJob)
    const result = await createBackgroundJob({ ...common, kind: jobs[plan.kind], payload: plan.payload, ownerUserId: scope.userId,
      workspaceOwnerUserId: scope.ownerId, billingUserId: access.billingUserId, runtimeUserId: access.billingUserId })
    if (!result.ok) { const body = await result.response.json(); throw new Error(body.error || "后台未接收这项任务。") }
    id = result.job.id
  }
  return { text: `已提交“${plan.label}”。任务编号 ${id}。结果会回到这段对话，也可以问“这个任务的进度”。`, task: { kind: plan.kind, id, label: plan.label, sourceId: plan.sourceId, sourceJob: plan.sourceJob, decisionFocus:plan.decisionFocus } }
}

export async function nativeTaskResult(state: AssistantState, task: NativeTask) {
  const { scope } = state
  await nativeAccess(scope, task.kind, true)
  if (task.kind === "detect") {
    const job = await getPenetrationJob(task.id, scope.userId)
    if (!job || job.clientId !== scope.clientId) return { done: true, text: "该企业下找不到这次检测。" }
    const metrics = job.result?.aggregated
    const rate = metrics?.totalSlots ? `品牌提及率 ${(metrics.ourMentions * 100 / metrics.totalSlots).toFixed(1)}%（${metrics.ourMentions}/${metrics.totalSlots}）。` : ""
    return { done: !["queued", "running"].includes(job.status), text: [`检测状态 ${statusLabels[job.status] || job.status}，已完成 ${job.completedSlots}/${job.totalSlots} 个检测单元。`, rate, job.error].filter(Boolean).join("\n") }
  }
  const job = await getBackgroundJob(task.id, scope.userId)
  if (!job || job.clientId !== scope.clientId || task.kind === "report" || job.kind !== jobs[task.kind]) return { done: true, text: "该企业下找不到这项任务。" }
  if (job.status !== "succeeded") return { done: job.status === "failed" || job.status === "cancelled", text: [`${task.label}：${statusLabels[job.status] || job.status}`, job.error || job.stage].filter(Boolean).join("\n") }
  const result = job.result as { article?: string; ourWeaknessSummary?: string[]; competitor?: string; positioningSummary?: string; sources?: { title?: string; url?: string }[]; comparisons?: { competitor: string; positioningSummary: string; userChoiceDrivers?: string[]; contentActions?: string[] }[];
    keyword_strategy?: Record<string, { keyword?: string }[]> } | undefined
  if (task.kind === "rewrite") {
    if (!result?.article) return { done: true, text: "改写任务已结束，但后台没有返回改写正文。" }
    const source = state.outputs.find(o => o.id === task.sourceId)
    if (source && job.outputSavedAt && (source.jobId || source.id) === task.sourceJob) {
      source.jobId = job.id; source.title = extractMarkdownTitle(result.article); source.version = (source.version || 1) + 1; source.markdown = result.article
    }
    return { done: Boolean(job.outputSavedAt), text: [job.outputSavedAt ? "改写稿已保存。" : "改写已完成，正在保存。", result.article].join("\n\n") }
  }
  if (task.kind === "keywords") {
    const groups = Object.entries(result?.keyword_strategy || {}).filter(([,items]) => Array.isArray(items)).flatMap(([,items]) => items.map(x => x.keyword).filter(Boolean))
    return { done: true, text: groups.length ? `关键词策略已生成。\n${[...new Set(groups)].join("、")}` : "关键词策略已生成并保存，可在工作台关键词策略中查看。" }
  }
  const comparisons = result?.comparisons?.length
    ? result.comparisons.map(item => [item.competitor, item.positioningSummary, ...(task.decisionFocus ? item.userChoiceDrivers || [] : []), ...(item.contentActions || []).slice(0, 2)].filter(Boolean).join(" · "))
    : [result?.competitor, result?.positioningSummary].filter(Boolean)
  const sources = (result?.sources || []).filter(s => /^https?:\/\//iu.test(s.url || "")).slice(0, 8).map(s => [s.title, s.url].filter(Boolean).join(" "))
  return { done: true, text: ["竞品对比已完成。", ...comparisons, ...(result?.ourWeaknessSummary || []), ...sources].join("\n") }
}
const statusLabels: Record<string,string> = { queued: "排队中", running: "正在执行", succeeded: "已完成", failed: "失败", cancelled: "已取消", partial: "部分完成", blocked: "等待处理" }
