import "server-only"
import { getWorkflow } from "@/lib/geo-workflow/service"
import { getStoredWorkflow, listStoredWorkflows } from "@/lib/geo-workflow/store"
import type { GeoWorkflowRun } from "@/lib/geo-workflow/types"
import { shanghaiLocalDateTime } from "@/lib/penetration/automation-time"
import { requireOperationAccess } from "@/lib/team-access"
import { calendarWeek, reportDownloadLinks, type HistoryReply } from "./history"
import { geoNumberValue, modelsInGeoText, parseGeoTurn } from "./geo-language"
import { describeGeoResult, parseGeoResultQuestion } from "./geo-results"
import { selectWorkflowArticle, summarizeWorkflow, workflowStatusText } from "./geo-summary"
import type { AssistantState } from "./store"
import { MODEL_LABELS } from "@/lib/model-labels"
import type { PenetrationResult } from "@/types"

const previousRun = /上一?轮|上次|前一轮/u
const weekName = /上上周|上周|本周|这周/u
const exactDate = /\b\d{4}-\d{2}-\d{2}\b/u
const runIdPattern = /gw_[a-f0-9]{32}/iu

function timeLabel(run: GeoWorkflowRun) {
  return new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "short", hour12: false })
    .format(new Date(run.createdAt)) + " 启动"
}

export async function readGeoHistory(state: AssistantState, text: string, focused: boolean): Promise<HistoryReply | null> {
  const period = text.match(weekName)?.[0] || text.match(exactDate)?.[0]
  const prior = previousRun.test(text)
  const id = text.match(runIdPattern)?.[0]
  const bare = text.replace(runIdPattern, "").replace(/任务编号(?:为|是)?/u, "").replace(weekName, "").replace(exactDate, "").replace(/前一轮/u, "上一轮")
  const scoped = focused || Boolean(id) || /GEO|运营/iu.test(text)
  const query = parseGeoResultQuestion(bare, scoped)
  const metric = scoped && /(?:提及率|渗透率)(?:是?多少|有多少|如何|怎么样|变化|是多少)?[？?。！!]?$/u.test(bare)
    && !/生成|启动|开始|重新|安排|写|提高|提升|优化|改善|为什么|如何判断|怎么理解|测一下|跑一轮|对比|比较/u.test(bare)
  const report = scoped && /报告[？?。！!]?$/u.test(bare) && /查|看|读|下载|打开|结果/u.test(bare) && !/写|生成|重新|制作|安排/u.test(bare)
  const status = (id || prior || period) && scoped && parseGeoTurn(bare, true)?.kind === "status"
  const article = scoped && (id || prior || period || !state.geo?.runId) && /^(?:(?:请|帮我|查看|看看|读一下|展开|显示|打开|上次|上一?轮|本轮|这轮|GEO|运营|的|\s)+)第\s*([\d一二两三四五六七八九十]+)\s*篇(?:运营)?(?:文章|稿件|稿子|正文)[。！!]?$/iu.exec(bare)
  if (!query && !metric && !status && !article && !report) return null
  if (period && /对比|比较|相比|跟.{0,8}比|和.{0,8}比/u.test(text)) return null
  const scope = state.scope
  const moduleKey = query === "keywords" ? "keyword" : query === "receipts" || query === "planning" ? "feedback"
    : query === "questions" || metric ? "penetration" : article ? "article" : "report"
  const access = await requireOperationAccess({ userId: scope.userId, teamId: scope.teamId, clientId: scope.clientId, module: moduleKey, action: "view" })
  if (access.dataOwnerUserId !== scope.ownerId || access.teamId !== scope.teamId)
    throw Object.assign(new Error("当前企业的运营查看权限已变更。"), { name: "CLIENT_ACCESS_DENIED" })
  const visible = (r: GeoWorkflowRun | null): r is GeoWorkflowRun => !!r && r.clientId === scope.clientId
    && r.teamId === scope.teamId && r.ownerUserId === scope.ownerId && (r.actorUserId === scope.userId || access.mode === "team")
  const currentId = state.geo?.runId || state.messages.findLast(m => m.role === "assistant" && m.geoRunId)?.geoRunId
  let run: GeoWorkflowRun | undefined
  if (id) {
    const named = await getStoredWorkflow(id)
    if (visible(named)) run = named
  } else if (period || prior || !currentId) {
    const filter = { teamId: scope.teamId, actorUserId: access.mode === "team" ? undefined : scope.userId }
    if (period) {
      const range = exactDate.test(period) ? { start: period, end: period } : calendarWeek(period === "上周" ? 1 : period === "上上周" ? 2 : 0)
      let from: Date, until: Date
      try {
        from = shanghaiLocalDateTime(range.start, "00:00")
        until = new Date(shanghaiLocalDateTime(range.end, "00:00").valueOf() + 86_400_000)
      } catch { return { text: "请提供有效的运营日期，例如 2026-11-18。" } }
      const matches = await listStoredWorkflows(scope.ownerId, scope.clientId, { ...filter, from: from.toISOString(), until: until.toISOString(), limit: 10 })
      if (matches.length > 1) return { text: "这段时间有多轮 GEO 运营。请在提问中写明任务编号。\n" + matches.map(r => timeLabel(r) + " · " + r.id).join("\n") }
      run = matches[0]
    } else if (prior && currentId) {
      const anchor = await getStoredWorkflow(currentId)
      if (visible(anchor)) [run] = await listStoredWorkflows(scope.ownerId, scope.clientId, { ...filter, before: anchor, limit: 1 })
    } else if (prior) {
      const [latest, previous] = await listStoredWorkflows(scope.ownerId, scope.clientId, { ...filter, limit: 2 })
      // A run started from the workbench can still be in progress when this chat opens.
      run = latest && ["queued", "running", "waiting", "blocked", "paused", "cancelling"].includes(latest.status) ? previous : latest
    } else {
      [run] = await listStoredWorkflows(scope.ownerId, scope.clientId, { ...filter, limit: 1 })
    }
  } else {
    const current = await getStoredWorkflow(currentId)
    if (visible(current)) run = current
  }
  if (!run) return { text: (period || (prior ? "上一轮" : "当前企业")) + "没有找到可查看的 GEO 运营记录。" }
  let body: string
  if (query) body = describeGeoResult(run, query)
  else if (article) body = await selectWorkflowArticle(state, run, geoNumberValue(article[1]))
  else if (report) {
    const step = run.steps.find(s => s.id === "report")
    const refs = step?.status === "succeeded" ? step.outputRefs.filter(ref => ref.kind === "report") : []
    const links = await reportDownloadLinks(scope, refs)
    return { text: "GEO 运营 · " + timeLabel(run) + "（" + run.id + "）\n" +
      (refs.length ? refs.map(r => r.label).join("、") + "已生成。" + (links.length ? "" : "当前没有可下载的报告文件。") : "本轮尚未生成报告。当前阶段为“" + run.stage + "”。"), links }
  }
  else if (metric) {
    const selected = modelsInGeoText(text)
    const models = new Set(selected)
    const byModel = run.steps.flatMap(s => {
      if (!selected.length || !["baseline","retest"].includes(s.id) || s.status !== "succeeded") return []
      const data = s.data.result as PenetrationResult | undefined
      return (data?.aggregated?.perModelRate || []).filter(row => models.has(row.model))
        .map(row => ({ label:s.label + " · " + MODEL_LABELS[row.model], mentions:row.mentions, slots:row.total }))
    })
    const stages = ["复测", "基线"].filter(label => text.includes(label))
    const rows = (selected.length ? byModel : summarizeWorkflow(run).detections).filter(row =>
      row.slots > 0 && (!stages.length || stages.some(stage => row.label.includes(stage))))
    body = rows.map(row => row.label + "品牌提及率 " + Number((100 * row.mentions / row.slots).toFixed(1)) + "%（" + row.mentions + "/" + row.slots + "）。").join("\n")
      || "该轮还没有对应的已完成检测结果。"
  } else {
    // The general workflow summary also contains other modules' outputs.
    const authorized = await getWorkflow(scope.userId, run.id)
    body = authorized && visible(authorized) ? workflowStatusText(authorized) : "这条运营记录已不可见。"
  }
  return { text: "GEO 运营 · " + timeLabel(run) + "（" + run.id + "）\n" + body }
}
