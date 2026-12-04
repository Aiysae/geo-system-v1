import type { AssistantGeoRun } from "@/lib/workspace-assistant/types"

const labels = {
  pending: "待执行", queued: "排队中", running: "进行中", waiting: "等待中", blocked: "待处理",
  paused: "已暂停", cancelling: "正在取消", cancelled: "已取消", succeeded: "已完成", skipped: "已跳过", failed: "失败",
}

export default function AssistantGeoRunCard({ run }: { run: AssistantGeoRun }) {
  return <section aria-label="GEO 运营进度" className="mt-3 min-w-0 space-y-3 rounded-xl border border-blue-100 bg-white p-4 text-sm">
    <div className="flex items-baseline justify-between gap-3">
      <h3 className="font-semibold text-slate-900">GEO 运营进度</h3>
      <span className="text-xs text-slate-600">{labels[run.status]} · {run.progressPercent}%</span>
    </div>
    <progress aria-label="运营完成进度" value={run.progressPercent} max={100} className="block h-1.5 w-full accent-[#0958d9]" />
    <p className="break-words text-sm leading-6 text-slate-700">{run.stage}</p>
    {run.mandateUrl && <a href={run.mandateUrl} className="inline-flex min-h-11 items-center font-medium text-blue-800 underline">查看托管记录与接手稿件</a>}
    <details><summary className="cursor-pointer text-sm font-medium text-blue-800">查看执行步骤</summary>
      <ol className="mt-2 space-y-1.5">{run.steps.map(step => <li key={step.id} className="flex justify-between gap-3 text-xs text-slate-700">
        <span>{step.label}</span><span>{labels[step.status]}</span>
      </li>)}</ol>
    </details>
    {!!run.detections.length && <div className="border-t border-slate-100 pt-2">{run.detections.map(item =>
      <p key={item.label} className="text-xs leading-6 text-slate-700">{item.label} · {item.slots} 个检测单元中有 {item.mentions} 个提及品牌</p>)}</div>}
    {!!run.outputRefs.length && <div aria-label="运营成果" className="flex flex-wrap gap-2">{run.outputRefs.map((ref, index) =>
      <a key={ref.kind + ref.id + index} href={ref.url} target="_blank" rel="noopener noreferrer" className="rounded-md border border-blue-100 px-2 py-1 text-xs leading-5 font-medium text-blue-800 underline-offset-2 hover:underline">
        {ref.label}</a>)}</div>}
  </section>
}
