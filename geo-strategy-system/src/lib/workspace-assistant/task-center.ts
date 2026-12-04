import "server-only"
import { getTaskCenterCancellationTarget, getTaskCenterTask, listTaskCenterTasks } from "@/lib/task-center/store"
import { cancelTaskCenterTask } from "@/lib/task-center/cancel"
import { isBackgroundJobKind } from "@/lib/background-job-definitions"
import { moduleForBackgroundJob } from "@/lib/team-job-modules"
import { resolveOperationAccess } from "@/lib/team-access"
import type { TaskCenterTask } from "@/types/task-center"
import { geoNumberValue } from "./geo-language"
import { catalogTask } from "./catalog-executor"
import { answer, replyingToQuote } from "./plans"
import type { AssistantState } from "./store"

type TaskSelection = { ids: string[]; replyId: string; cancelId?: string }
export type AssistantTaskSelection = TaskSelection
async function permitted(state: AssistantState, task: TaskCenterTask, action: "view" | "execute") {
  const scope = state.scope
  if (task.clientId !== scope.clientId || task.teamId !== scope.teamId) return false
  const moduleKey = task.source === "background" && isBackgroundJobKind(task.kind) ? moduleForBackgroundJob(task.kind) : task.module
  const access = await resolveOperationAccess({ ...scope, module: moduleKey, action })
  if (!access.ok || access.access.dataOwnerUserId !== scope.ownerId || access.access.teamId !== scope.teamId) return false
  const target = await getTaskCenterCancellationTarget(task.id, scope.userId)
  if (!target || target.workspaceOwnerUserId !== scope.ownerId || target.teamId !== scope.teamId) return false
  if (task.source === "geoWorkflow") {
    const { getWorkflow } = await import("@/lib/geo-workflow/service")
    if (!await getWorkflow(scope.userId, task.sourceJobId)) return false
  }
  return true
}
export async function handleTaskCenterTurn(state: AssistantState, text: string, replyTo?: string) {
  const list = /^(?:途途[,， ]*)?(?:帮我|请|列出|列一下|查看|查询|看看|显示|打开|有哪些|当前|我的|本企业|最近|所有|后台|正在运行的|失败的|已完成的)*(?:任务中心|任务列表|后台任务|任务清单|最近的任务|任务有哪些)[？?。]?$/u.test(text)
    || /^(?:我(?:现在)?有哪些|列出(?:我的|本企业|所有|全部|最近的)*|查看(?:所有|全部|正在运行的|失败的|已完成的))任务[？?。]?$/u.test(text)
  if (list) {
    const scope = state.scope
    const { tasks } = await listTaskCenterTasks(scope.userId, { limit: 30, clientFilters: [{ clientId: scope.clientId, teamId: scope.teamId }], status: text.includes("失败") ? "failed" : text.includes("已完成") ? "succeeded" : undefined })
    const allowed = await Promise.all(tasks.map(task => permitted(state, task, "view")))
    const visible = tasks.filter((task, i) => allowed[i] && (!text.includes("正在运行") || ["queued","running","retrying"].includes(task.status)))
    answer(state, visible.length ? "当前企业的最近任务如下。可以回复“查看第几个任务”或“停止第几个任务”。\n" + visible.map((t, i) => `${i + 1}. ${t.title} · ${t.stage || t.status}（${t.progressPercent}%）`).join("\n") : "当前企业没有符合条件的任务。")
    state.taskSelection = { ids: visible.map(t => t.id), replyId: state.messages.at(-1)!.id }
    return true
  }
  const selection = state.taskSelection
  const confirmation = /^确认停止(?:任务)?[。！!]?$/u.test(text)
  const targetId = /\btask_[\w-]+/u.exec(text)?.[0]
  const index = /(?:查看|打开|取消|停止|终止)第?\s*([一二两三四五六七八九十\d]+)\s*(?:个|项|条)任务/u.exec(text)
  if (!targetId && !index && !(confirmation && selection?.cancelId)) return false
  if (targetId && !/查看|查询|进度|结果|状态|取消|停止|终止/u.test(text)) return false
  const own = !!selection && replyingToQuote(state, selection.replyId) && (!replyTo || replyTo === selection.replyId)
  if (!targetId && !own) { answer(state, "请先说“查看任务列表”，再按最新列表指定任务。"); return true }
  const id = targetId || (confirmation ? selection?.cancelId : selection?.ids[geoNumberValue(index![1]) - 1])
  const task = id && await getTaskCenterTask(id, state.scope.userId)
  const cancel = confirmation || /^(?:请|帮我)?(?:取消|停止|终止)/u.test(text)
  if (!task || !await permitted(state, task, cancel ? "execute" : "view")) { answer(state, "当前企业没有可按该指令处理的任务。"); return true }
  if (!cancel) {
    const result = await catalogTask(state.scope, task.id)
    answer(state, result.text, { links: result.links })
  } else if (confirmation && own && replyTo === selection?.replyId && selection.cancelId === task.id) {
    const result = await cancelTaskCenterTask(task.id, state.scope.userId)
    answer(state, result.message)
    delete state.taskSelection
  } else if (!task.canCancel) answer(state, `“${task.title}”当前阶段为“${task.stage}”，已提交的工作无法在这一阶段停止。`)
  else {
    answer(state, `准备停止“${task.title}”。当前阶段为“${task.stage}”。回复“确认停止”继续。`)
    state.taskSelection = { ids: [task.id], cancelId: task.id, replyId: state.messages.at(-1)!.id }
  }
  return true
}
