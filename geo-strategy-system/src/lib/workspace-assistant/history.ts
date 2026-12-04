import "server-only"
import { listClientFeedbackReports, shanghaiDateOnly } from "@/lib/client-feedback/store"
import { feedbackHistoryDate } from "@/lib/client-feedback/metrics"
import { buildPenetrationComparisonSignature } from "@/lib/penetration/automation-comparison"
import { getPenetrationHistoryViewerPolicy } from "@/lib/penetration/history-access"
import { getPenetrationHistoryOverviewRecord, listPenetrationHistoryRecords } from "@/lib/penetration/history-store"
import { MODEL_LABELS } from "@/lib/model-labels"
import { requireOperationAccess } from "@/lib/team-access"
import type { ModelKey, PenetrationHistoryRecord } from "@/types"
import type { AssistantLink } from "./types"
import type { AssistantScope } from "./store"
import { geoNumberValue, modelsInGeoText } from "./geo-language"

type Range = { start: string; end: string }
export type HistoryReply = { text: string; weakQuestion?: string; links?: AssistantLink[] }
const day = 86_400_000

/** Natural Monday–Sunday in the workspace's Asia/Shanghai timezone. */
export function calendarWeek(offset: number, now = new Date()): Range {
  const today = new Date(shanghaiDateOnly(now) + "T00:00:00Z")
  const monday = today.valueOf() - ((today.getUTCDay() + 6) % 7 + 7 * offset) * day
  return { start: new Date(monday).toISOString().slice(0, 10), end: new Date(monday + 6 * day).toISOString().slice(0, 10) }
}

function weekOffset(text: string): number | undefined {
  if (/本周|这周|本星期|这星期/u.test(text)) return 0
  if (/上(?:一)?周|上星期/u.test(text.replace(/上上周|上上星期/g, ""))) return 1
  if (/上上周|上上星期/u.test(text)) return 2
  if (/前一周|前周/u.test(text)) return 2
}

function earlierWeek(text: string, offset: number): number | undefined {
  if (!/对比|比较|比一?下|环比|相差|变化|差多少|跟.{0,8}比|和.{0,8}比|相比/u.test(text)) return
  return /上上周|上上星期|两周前/u.test(text) && offset < 2 ? 2 : offset + 1
}

async function historyAccess(scope: AssistantScope, module: "penetration" | "feedback" | "report") {
  const access = await requireOperationAccess({ userId: scope.userId, teamId: scope.teamId, clientId: scope.clientId, module, action: "view" })
  if (access.dataOwnerUserId !== scope.ownerId || access.teamId !== scope.teamId)
    throw Object.assign(new Error("当前企业的历史记录查看权限已变更。"), { name: "CLIENT_ACCESS_DENIED" })
  return access
}

function recordMetric(record: PenetrationHistoryRecord, model?: ModelKey) {
  const stats = record.result?.aggregated
  if (!stats) return
  const count = model ? stats.perModelRate?.find(item => item.model === model)
    : { mentions: stats.ourMentions, total: stats.totalSlots }
  if (!count || !Number.isInteger(count.total) || count.total <= 0 || !Number.isInteger(count.mentions) || count.mentions < 0 || count.mentions > count.total) return
  const questions = (stats.questionStats || []).flatMap(q => {
    const sample = model ? q.perModel?.find(m => m.model === model) : { mentions: q.ourMentions, total: q.answers }
    return sample && sample.total > 0 ? [{ question: q.question, mentions: sample.mentions, total: sample.total }] : []
  })
  const weak = questions.filter(q => q.mentions < q.total)
    .sort((a, b) => a.mentions / a.total - b.mentions / b.total || b.total - a.total)[0]
  const signature = buildPenetrationComparisonSignature({ ...record.request,
    activeModels: model ? [model] : record.request.activeModels })
  const coverage = new Map<string, number>()
  for (const question of stats.questionStats || []) {
    for (const sample of question.perModel || []) {
      if ((model && sample.model !== model) || sample.total <= 0) continue
      const key = sample.model + "\u0000" + question.question.normalize("NFKC").trim().toLocaleLowerCase("zh-CN")
      coverage.set(key, (coverage.get(key) || 0) + sample.total)
    }
  }
  return { ...count, weak, signature, questions, coverage, date: feedbackHistoryDate(record), id: record.id }
}

type Metric = NonNullable<ReturnType<typeof recordMetric>>

function sameCoverage(a: Metric, b: Metric) {
  if (a.signature !== b.signature || !a.coverage.size || a.coverage.size !== b.coverage.size) return false
  let samples = 0
  for (const [question, total] of a.coverage) {
    const baseline = b.coverage.get(question)
    if (!baseline || total * b.total !== baseline * a.total) return false
    samples += total
  }
  return samples === a.total
}

const pct = (n: number) => String(Number(n.toFixed(1)))
function showMetric(metric: Metric) {
  return metric.date + " 检测，提及 " + metric.mentions + "/" + metric.total + " 次（" + pct(100 * metric.mentions / metric.total) + "%）。"
}

function describeHistoryMetrics(latest: Metric | undefined, base: Metric | undefined, range?: Range, previous?: Range, model?: ModelKey): HistoryReply {
  const label = model ? MODEL_LABELS[model] : "所有受测模型"
  const periodName = (p?: Range) => p ? p.start + " 至 " + p.end : "检测历史"
  const lines = [label + "的品牌提及情况（取本期最近一次有效独立检测，比较时优先采用前期同口径记录）。",
    periodName(range) + " · " + (latest ? showMetric(latest) : "没有可见的有效样本。")]
  if (previous) {
    lines.push(periodName(previous) + " · " + (base ? showMetric(base) : "没有可见的有效样本。"))
    if (base && latest && sameCoverage(latest, base)) {
      const delta = 100 * (latest.mentions / latest.total - base.mentions / base.total)
      lines.push(delta === 0 ? "同口径提及率持平。" : "同口径提及率" + (delta > 0 ? "上升 " : "下降 ") + pct(Math.abs(delta)) + " 个百分点。")
    } else lines.push(base && latest ? "两次检测的品牌、问题或采样口径不一致，或缺少逐题样本，没有计算升降。" : "缺少其中一期的样本，暂时没有可比结果。")
  }
  if (latest?.weak) lines.push("本期薄弱问题是“" + latest.weak.question + "”，" + latest.weak.total + " 次回答中提及品牌 " + latest.weak.mentions + " 次。")
  else if (latest) lines.push(latest.questions.length ? "现有逐题样本均提及品牌。" : "这份记录没有保留逐题统计。")
  const links = [latest, base].filter((record): record is Metric => Boolean(record)).map(record => ({
    label: "查看 " + record.date + " 检测记录", href: "/workspace/results/penetration/" + encodeURIComponent(record.id),
  }))
  return { text: lines.join("\n"), links, weakQuestion: latest && (!previous || base && sameCoverage(latest, base)) ? latest.weak?.question : undefined }
}

async function detectionHistory(scope: AssistantScope, text: string, offset: number | undefined, now: Date): Promise<HistoryReply> {
  const access = await historyAccess(scope, "penetration")
  const models = modelsInGeoText(text)
  if (models.length > 1) return { text: "想比较哪个模型的前后表现？可以先告诉我一个模型名。" }
  const range = offset === undefined ? undefined : calendarWeek(offset, now)
  const previousOffset = offset !== undefined ? earlierWeek(text, offset) : undefined
  const previous = previousOffset !== undefined ? calendarWeek(previousOffset, now) : undefined
  const earliest = previous?.start || range?.start
  let latest: Metric | undefined, base: Metric | undefined
  const reply = () => describeHistoryMetrics(latest, base, range, previous, models[0])
  for (let page = 1; ; page++) {
    const data = await listPenetrationHistoryRecords(access.dataOwnerUserId, { clientId: scope.clientId, page, pageSize: 50, operation: "replace" })
    for (const item of data.items) {
      const date = feedbackHistoryDate(item)
      if (earliest && date < earliest) return reply()
      if (range && date > range.end || item.status !== "succeeded" && item.status !== "partial") continue
      const inBaseline = Boolean(previous && date >= previous.start && date <= previous.end)
      if (range && date < range.start && !inBaseline || latest && !inBaseline) continue
      if (access.mode === "client" && !(await getPenetrationHistoryViewerPolicy({ userId: scope.userId, access, record: item })).visible) continue
      const overview = await getPenetrationHistoryOverviewRecord(access.dataOwnerUserId, item.id)
      if (overview?.clientId !== scope.clientId) continue
      const metric = recordMetric(overview, models[0])
      if (!metric) continue
      if (!inBaseline) {
        latest = metric
        if (!previous) return reply()
      } else {
        if (!base) base = metric
        if (!latest || sameCoverage(latest, metric)) {
          base = metric
          return reply()
        }
      }
    }
    if (!data.hasMore) break
  }
  return reply()
}

async function listDetections(scope: AssistantScope, text: string, range?: Range): Promise<HistoryReply> {
  const access = await historyAccess(scope, "penetration")
  const count = text.match(/([一二两三四五六七八九十百\d]+)\s*(?:次|份|条)/u)?.[1]
  const limit = count ? Math.min(30, Math.max(1, geoNumberValue(count))) : 5
  const models = modelsInGeoText(text)
  const lines: string[] = [], links: AssistantLink[] = []
  const statusLabels = { succeeded: "完成", partial: "部分完成", cancelled: "已取消", failed: "失败" }
  const operationLabels = { replace: "独立检测", append: "追加检测", model_rerun: "模型复测", question_rerun: "问题复测" }
  for (let page = 1; ; page++) {
    const items = await listPenetrationHistoryRecords(access.dataOwnerUserId, { clientId: scope.clientId, page, pageSize: 50 })
    for (const record of items.items) {
      const date = feedbackHistoryDate(record)
      if (range && date < range.start) break
      if (range && date > range.end) continue
      if (access.mode === "client" && !(await getPenetrationHistoryViewerPolicy({ userId:scope.userId, access, record })).visible) continue
      if (models.length) {
        const overview = await getPenetrationHistoryOverviewRecord(access.dataOwnerUserId, record.id)
        const used = overview?.request.activeModels || []
        if (!models.every(model => used.includes(model))) continue
      }
      const label = date + " " + operationLabels[record.operation]
      lines.push(label + " · " + statusLabels[record.status] + " · " + record.summary.questionCount + " 个问题，" + record.summary.completedSlots + " 份回答")
      links.push({ label: "查看第 " + lines.length + " 条记录", href: "/workspace/results/penetration/" + encodeURIComponent(record.id) })
      if (lines.length >= limit) break
    }
    const last = items.items.at(-1)
    if (!items.hasMore || lines.length >= limit || (range && last && feedbackHistoryDate(last) < range.start)) break
  }
  return { text: lines.length ? "按检测时间从近到远排列。\n" + lines.join("\n") : "该范围没有可查看的检测记录。", links }
}

export async function reportDownloadLinks(scope: AssistantScope, refs: { id: string; label: string }[]): Promise<AssistantLink[]> {
  if (!refs.length) return []
  const { resolveOperationAccess } = await import("@/lib/team-access")
  const permission = await resolveOperationAccess({ userId:scope.userId, clientId:scope.clientId, teamId:scope.teamId, module:"report", action:"export" })
  if (!permission.ok || permission.access.dataOwnerUserId !== scope.ownerId || permission.access.teamId !== scope.teamId) return []
  const { getCommercialReportJobScope, getCommercialReportFileMetadata } = await import("@/lib/reports/report-jobs")
  const links = await Promise.all(refs.map(async ref => {
    const job = await getCommercialReportJobScope(ref.id)
    if (!job || job.ownerUserId !== scope.ownerId || job.clientId !== scope.clientId || job.teamId !== scope.teamId) return null
    if (!await getCommercialReportFileMetadata(ref.id, scope.ownerId)) return null
    return { label: "下载" + ref.label, href: "/api/reports/jobs/" + encodeURIComponent(ref.id) + "/download" }
  }))
  return links.filter((link): link is AssistantLink => link !== null)
}

export async function readAssistantHistory(scope: AssistantScope, text: string, now = new Date()): Promise<HistoryReply | null> {
  if (/(?:写|撰写|投放|开始|暂停|创建|生成|重新检测|测一下|跑一轮|出一份|做一份|发一份|发布到)/u.test(text)) return null
  const week = weekOffset(text)
  const reportType = /周报|周度报告/u.test(text) ? "weekly" : /月报|月度报告/u.test(text) ? "monthly" : undefined
  if (reportType && /看|查|读|列|有哪些|有吗|有没有|内容|摘要|显示|打开|最新|历史/u.test(text)) {
    const access = await historyAccess(scope, "feedback")
    let range = week === undefined ? undefined : calendarWeek(week, now)
    if (!range && /本月|这(?:个)?月|上(?:个)?月/u.test(text)) {
      const today = new Date(shanghaiDateOnly(now) + "T00:00:00Z")
      const month = today.getUTCMonth() - (/上(?:个)?月/u.test(text) ? 1 : 0)
      range = { start: new Date(Date.UTC(today.getUTCFullYear(), month, 1)).toISOString().slice(0, 10),
        end: new Date(Date.UTC(today.getUTCFullYear(), month + 1, 0)).toISOString().slice(0, 10) }
    }
    const reports = (await listClientFeedbackReports(access.dataOwnerUserId, scope.clientId)).filter(report =>
      report.type === reportType && report.ownerUserId === scope.ownerId && report.clientId === scope.clientId
      && (access.mode !== "client" || report.status === "published")
      && (!range || (report.periodEnd >= range.start && report.periodEnd <= range.end)))
    const label = reportType === "weekly" ? "周报" : "月报"
    if (!reports.length) return { text: (range ? range.start + " 至 " + range.end : "当前企业") + "没有可查看的" + label + "。" }
    const listed = /哪些|列出|清单|列表|全部/u.test(text)
    return { text: (listed ? reports.slice(0, 10) : reports.slice(0, 1)).map(report => [
      report.snapshot.reportTitle + "（" + report.periodStart + " 至 " + report.periodEnd + "，第 " + report.version + " 版，" + (report.status === "published" ? "已发布" : "草稿") + "）",
      ...(!listed ? report.snapshot.executiveSummary : []),
    ].join("\n")).join("\n\n") }
  }
  if (!/运营|(?:上|本|这)轮|GEO|周报|月报/iu.test(text) && /(?:专业|PDF|所有|哪些|最新|已有|历史|最近)(?:的)?报告|报告(?:列表|清单)/iu.test(text)
    && /看|查|列|打开|下载|显示|哪些|列表|清单/u.test(text)) {
    const access = await historyAccess(scope, "report")
    const { listCommercialReportJobs, getCommercialReportJobScope } = await import("@/lib/reports/report-jobs")
    const jobs = (await listCommercialReportJobs(access.dataOwnerUserId)).filter(job => job.clientId === scope.clientId)
    const visible = (await Promise.all(jobs.map(async job => {
      const native = await getCommercialReportJobScope(job.id)
      return native?.ownerUserId === scope.ownerId && native.clientId === scope.clientId && native.teamId === scope.teamId ? job : null
    }))).filter(job => job !== null)
    const shown = visible.slice(0, /最新/u.test(text) ? 1 : 10)
    const labels = { combined:"综合", penetration:"渗透率", research:"调研", diagnosis:"网站诊断", difficulty:"难度测评", keyword:"关键词策略" }
    const refs = shown.map(job => ({ id:job.id, label:job.fileName || labels[job.kind] + "报告" }))
    const summaries = shown.map((job,i) => shanghaiDateOnly(new Date(job.createdAt)) + " · " + refs[i].label + " · " + job.stage)
    return { text: summaries.join("\n") || "当前企业没有可查看的专业报告。", links: await reportDownloadLinks(scope, refs) }
  }
  if (/运营|(?:上一|这|本|上)轮|周报|月报/u.test(text)) return null
  if (/(?:查|看|读|列|哪些|有几|最近|历史)/u.test(text)
    && /(?:检测历史|历史检测|检测记录|几次检测|[一二两三四五六七八九十\d]+次检测)/u.test(text)
    && !/提及|渗透率|薄弱|对比|比较|环比|表现|相比|升降/u.test(text)) {
    return listDetections(scope, text, week === undefined ? undefined : calendarWeek(week, now))
  }
  if (!/提及|渗透率|检测历史|历史检测|检测记录|检测结果|薄弱问题/u.test(text) && !(/表现/u.test(text) && (modelsInGeoText(text).length || /GEO|AI/iu.test(text)))) return null
  if (week === undefined && !/最近|历史|记录|上次|最新/u.test(text)) return null
  if (week === undefined && /月|去年|今年|季度|\d{1,4}[-年/月日]/u.test(text))
    return { text: "你要看哪一周的检测？可以说“查上周在豆包的提及情况”。" }
  return detectionHistory(scope, text, week, now)
}
