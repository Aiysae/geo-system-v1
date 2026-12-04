import type { MouseEventHandler, ReactNode } from "react"
import { ArrowRight, Ban, CheckCircle2, Circle, CircleAlert, CircleX, Clock3, LoaderCircle, SkipForward } from "lucide-react"
import { publishingStatusNames } from "@/components/publishing/status-labels"
import { PlatformIdentity } from "@/components/platform-identity"
import type { GeoWorkflowRun, GeoWorkflowStatus, GeoWorkflowStep } from "@/lib/geo-workflow/types"
import { ScopeIdentities, writingPlatforms } from "./workflow-identities"

export const runStatusLabels: Record<GeoWorkflowStatus, string> = {
  queued: "等待执行", running: "正在执行", waiting: "等待后续条件", blocked: "需要处理",
  paused: "已暂停", cancelling: "正在停止并结算", cancelled: "已停止", succeeded: "已完成", failed: "执行失败",
}
const stepStates = {
  pending: { label: "待执行", icon: Circle, tone: "text-slate-500" },
  running: { label: "进行中", icon: LoaderCircle, tone: "text-blue-700 motion-safe:animate-spin" },
  waiting: { label: "等待中", icon: Clock3, tone: "text-amber-700" },
  blocked: { label: "需处理", icon: CircleAlert, tone: "text-amber-700" },
  succeeded: { label: "已完成", icon: CheckCircle2, tone: "text-emerald-700" },
  skipped: { label: "已跳过", icon: SkipForward, tone: "text-slate-500" },
  cancelled: { label: "已停止", icon: Ban, tone: "text-slate-500" },
  failed: { label: "失败", icon: CircleX, tone: "text-red-700" },
} satisfies Record<GeoWorkflowStep["status"], { label: string; icon: typeof Circle; tone: string }>
function StepDetails({ data }: { data: Record<string, unknown> }) {
  const questions = Array.isArray(data.questions) ? data.questions.filter((value): value is string => typeof value === "string") : []
  const allocations = Array.isArray(data.allocations) ? data.allocations.filter((value): value is { platform: string; plannedDate?: string; questions: string[] } => Boolean(value && typeof value === "object" && typeof value.platform === "string" && Array.isArray(value.questions))) : []
  if (!questions.length && !allocations.length) return null
  return <details className="mt-2 text-sm"><summary className="inline-flex min-h-11 cursor-pointer items-center text-blue-700 underline-offset-4 hover:underline">{allocations.length ? "查看执行安排" : "查看问题明细"}</summary>
    {questions.length > 0 && <ol className="ml-5 list-decimal space-y-1 py-2 text-slate-600">{questions.map((question, index) => <li key={index}>{question}</li>)}</ol>}
    {allocations.map((allocation, index) => <div key={index} className="mt-2 rounded-lg bg-slate-50 p-3">
      <p className="flex flex-wrap items-center gap-2 font-medium"><PlatformIdentity platform={allocation.platform} label={writingPlatforms.find(item => item.id === allocation.platform)?.label} />
        <span>{allocation.questions.length} 篇{allocation.plannedDate ? ` · ${allocation.plannedDate}` : ""}</span></p>
      <ul className="mt-1 space-y-1 text-slate-600">{allocation.questions.map((question, qIndex) => <li key={qIndex}>{question}</li>)}</ul>
    </div>)}
  </details>
}

const decisionLabels = { complete: "完成托管", observe: "继续观察", revise: "调整内容", handoff: "人工接手" }
type Props = { run: GeoWorkflowRun; openResult: MouseEventHandler<HTMLAnchorElement>; requestHandoff: () => void; busy: boolean; children?: ReactNode }
function MandateProgress({ run, openResult, requestHandoff, busy }: Props) {
  const goal = run.input.mandate
  const mandate = run.mandate
  if (!goal || !mandate) return null
  const publishing = run.steps.find(step => step.id === "publishing")
  const publishingPending = publishing?.status === "pending" && !publishing.startedAt
  const publishingStarted = Boolean(publishing?.startedAt || publishing?.children.length)
  const canRequestEdit = ["queued", "running", "waiting", "blocked", "paused"].includes(run.status) && publishingPending
  const drafts = run.steps.find(step => step.id === "transfer")?.outputRefs.filter(ref => ref.kind === "publishing_article") || []
  const editable = run.status === "paused" && publishingPending && drafts.length > 0
  return <section aria-label="托管进度" className="space-y-3 rounded-xl border border-slate-200 p-4">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h4 className="font-semibold">托管第 {mandate.round} 轮 <span className="text-sm font-normal text-slate-500">/ 最多 {goal.maxRounds} 轮</span></h4>
      <span className="text-sm text-slate-700">提及率目标 {goal.targetMentionPercent}%</span>
    </div>
    <p className="text-sm leading-6 text-slate-700">截止于 {new Date(goal.deadline).toLocaleString("zh-CN")}
      {run.nextRunAt && <> · 下次检查 {new Date(run.nextRunAt).toLocaleString("zh-CN")}</>}
    </p>
    {mandate.history.length > 0 && <ol aria-label="各轮决策" className="divide-y divide-slate-200 border-y border-slate-200">
      {mandate.history.map((entry, index) => <li key={`${entry.round}-${entry.at}-${index}`} className="space-y-1 py-2.5 text-sm">
        <p className="font-medium">第 {entry.round} 轮 · {decisionLabels[entry.decision]} <time dateTime={entry.at} className="ml-1 text-xs font-normal text-slate-500">{new Date(entry.at).toLocaleString("zh-CN")}</time></p>
        <p className="whitespace-pre-line break-words leading-6">{entry.reason}</p>
        {entry.topic && <p className="text-slate-700">选题方向　{entry.topic}</p>}
        {entry.evidenceQuote && <blockquote className="border-l-2 border-slate-300 pl-2 text-slate-600">{entry.evidenceQuote}</blockquote>}
        {entry.evidenceSource && <p className="break-words text-xs text-slate-600">资料出处　{entry.evidenceSource}</p>}
        {entry.refs.map(ref => <a key={ref.kind + ":" + ref.id} href={ref.url} onClick={openResult} className="mr-4 inline-flex min-h-9 items-center gap-1 text-blue-700 hover:underline">{ref.label}<ArrowRight size={14}/></a>)}
      </li>)}
    </ol>}
    {editable ? <div className="space-y-2 rounded-lg bg-blue-50 p-3">
      <p className="text-sm text-slate-700">素材库将在新窗口打开。保存修改后，回到这里点击「继续执行」，将按保存的版本发布。</p>
      {drafts.map(ref => <a key={ref.id} href={ref.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-blue-700 hover:underline">编辑发布稿<ArrowRight size={15}/></a>)}
    </div> : mandate.handoffRequested && publishingPending && canRequestEdit ? <p role="status" className="text-sm text-amber-800">已请求人工改稿。{run.status === "paused" ? "点击「继续执行」准备稿件，转入素材库后将再次暂停。" : "稿件转入素材库后，任务会在提交发布前暂停。"}</p>
      : canRequestEdit && <button type="button" disabled={busy} onClick={requestHandoff} className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 px-3 py-2 text-sm hover:bg-slate-50 disabled:opacity-50">这篇我来改</button>}
    {publishingStarted && <p className="text-xs leading-5 text-slate-600">本轮已进入发布阶段。提交后按发布任务保存的稿件版本核对回执。</p>}
  </section>
}
export default function WorkflowProgress({ run, openResult, requestHandoff, busy, children }: Props) {
  const terminal = run.status === "succeeded" || run.status === "cancelled"
  const active = !terminal && (run.steps.find(step => ["blocked", "failed", "waiting", "running"].includes(step.status)) || run.steps.find(step => step.status === "pending"))
  const isPrepared = run.status === "succeeded" && run.completedScope === "prepared"
  const result = run.status === "succeeded" && (isPrepared
    ? run.steps.find(step => step.id === "content")?.outputRefs.find(ref => ref.kind === "article_batch")
    : run.steps.find(step => step.id === "report")?.outputRefs.find(ref => ref.kind === "report"))
  const stage = run.input.mandate ? run.stage : active ? active.label : runStatusLabels[run.status]
  const detail = run.error || (active && active.message) || (isPrepared ? "稿件与发布规划已准备好，可审阅成稿后继续投放。" : run.stage)
  const mandate = run.mandate
  const lastRoundCredits = mandate?.history.findLast(entry => entry.round < mandate.round)?.admittedCredits ?? 0
  return <section aria-label="自动执行进度" className="space-y-5">
    <div className="border-b border-slate-200 pb-5">
      <div className="flex items-baseline justify-between gap-3">
        <div>{active && <p className="text-sm font-medium text-blue-700">{runStatusLabels[run.status]}</p>}
          <h3 className="mt-1 text-xl font-semibold text-slate-950">{stage}</h3></div>
        <strong className="text-2xl tabular-nums text-slate-900">{run.progressPercent}<span className="ml-0.5 text-sm">%</span></strong>
      </div>
      <progress max={100} value={run.progressPercent} aria-label="自动执行进度" className="my-3 block h-2 w-full accent-blue-600" />
      {detail !== stage && <p className="whitespace-pre-line break-words text-sm leading-6 text-slate-700">{detail}</p>}
      {result && <a href={result.url} onClick={openResult} className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-lg bg-[#0958d9] px-4 text-sm font-semibold text-white">{isPrepared ? "审阅本轮稿件" : "查看本轮报告"}<ArrowRight size={16}/></a>}
      {children}
    </div>
    {run.input.mandate && <MandateProgress run={run} openResult={openResult} requestHandoff={requestHandoff} busy={busy} />}
    <ScopeIdentities models={run.input.models} platforms={run.input.platforms} />
    <p className="text-sm text-slate-600">{run.input.mandate ? "托管总上限" : "预算上限"} <strong>{run.maxCredits.toLocaleString()}</strong> 积分 · {run.input.mandate ? "本轮预计" : "预计使用"} <strong>{Math.max(0, run.estimatedCredits - lastRoundCredits).toLocaleString()}</strong> 积分。实际扣退分以积分明细为准。</p>
    <ol className="divide-y divide-slate-200 border-t border-slate-200">{run.steps.map(step => {
      const { label, icon: Icon, tone } = stepStates[step.status]
      const receipts = Array.isArray(step.data.receipts) ? step.data.receipts : []
      return <li key={step.id} className="flex gap-3 py-3.5">
        <Icon aria-hidden="true" className={`mt-0.5 size-5 shrink-0 ${tone}`} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-2"><h4 className="font-semibold">{step.label}</h4><span className="text-sm text-slate-600">{label}</span></div>
          {step.message && <p className="mt-1 whitespace-pre-line break-words text-sm leading-6 text-slate-600">{step.message}</p>}
          <StepDetails data={step.data} />
          {step.outputRefs.map(ref => {
            const receipt = ref.kind === "publishing_task" && receipts.find(item => item?.id === ref.id)
            const platform = receipt && typeof receipt.platform === "string" ? receipt.platform : undefined
            return <a key={ref.kind+":"+ref.id} href={ref.url} onClick={openResult} className="mr-4 inline-flex min-h-11 max-w-full flex-wrap items-center gap-1.5 break-words text-sm font-medium text-blue-700 underline-offset-4 hover:underline">
              {platform && <PlatformIdentity platform={platform}/>}<span>{ref.label}</span>
              {ref.status && ["publishing_task","media_receipt"].includes(ref.kind) && <span className="text-slate-600">{ref.status === "unknown" ? "待核实" : publishingStatusNames[ref.status] || ref.status}</span>}<ArrowRight aria-hidden="true" size={14}/>
            </a>
          })}
        </div>
      </li>
    })}</ol>
  </section>
}
