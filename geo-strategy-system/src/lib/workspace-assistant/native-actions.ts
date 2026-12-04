import "server-only"
import { randomUUID } from "node:crypto"
import { isOperationAccessError } from "@/lib/team-access"
import { answer } from "./plans"
import { geoNumberValue } from "./geo-language"
import { parseNativeRequest, namedModels, splitNativeList, type NativeIntent } from "./native-language"
import { prepareNativePlan, submitNativePlan, nativePrice, nativeTaskResult, MissingNativeInput, type NativeSlot, type NativePlan, type NativeTask } from "./native-jobs"
import { interpretNativeRequest } from "./native-semantic"
import { nativeReceipts } from "./native-receipts"
import type { AssistantState } from "./store"

export type NativeAssistantState = {
  collect?: { intent: NativeIntent; slot: NativeSlot; replyId: string; quoteOnly: boolean }
  pending?: { plan: NativePlan; credits: number; replyId: string }
  taskReplyId?: string
  tasks?: NativeTask[]
}
const confirming = /^(?:开始|开始吧|确认执行|确认开始|确认(?:检测|对比|改写|生成)|按这个计划执行)[。！!]?$/u
function slotReply(intent: NativeIntent, slot: NativeSlot, raw: string): NativeIntent | undefined {
  const value = raw.trim().replace(/^问题[：:]\s*/u,"")
  if (!value || /^(?:你是谁|能做什么|你能|请问|取消|算了|开始|不用了|帮助|为什么|怎么|查一下|先别|不要)/u.test(value)) return
  if (intent.kind === "detect" && slot === "questions") return { ...intent, questions: value.split(/\n|[；;]/u).map(s => s.trim()).filter(Boolean) }
  if (/[？?]/u.test(value)) return
  if (intent.kind === "detect" && slot === "models" && namedModels(value).length) return { ...intent, models: namedModels(value) }
  if (intent.kind === "competitors" && slot === "competitors") return { ...intent, names: splitNativeList(value) }
  if (intent.kind === "competitors" && slot === "industry") return { ...intent, industry: value }
  if (intent.kind === "rewrite" && slot === "article") {
    const n = value.match(/^(?:第|选第?)?([零一二两三四五六七八九十\d]+)(?:篇|份)?$/u)
    return { ...intent, ordinal: n ? geoNumberValue(n[1]) : undefined, title: n ? undefined : value.replace(/^《|》$/gu,"") }
  }
}
function present(state: AssistantState, native: NativeAssistantState, plan: NativePlan, quoteOnly: boolean) {
  const credits = nativePrice(plan)
  answer(state, plan.label + "。预计 " + credits + " 积分。" + (quoteOnly ? "本次是询价。" : "回复“确认执行”可启动这项工作。"))
  if (!quoteOnly) {
    native.pending = { plan, credits, replyId: state.messages.at(-1)!.id }
    if (plan.kind === "rewrite" && plan.sourceId) state.selectedArticleId = plan.sourceId
  }
}
export function hasActiveNativeTasks(state: AssistantState) {
  return Boolean(state.native?.tasks?.some(task => !task.delivered))
}

async function showTaskResult(state: AssistantState, task: NativeTask, notifyOnly: boolean) {
  try {
    const result = await nativeTaskResult(state, task)
    if (notifyOnly && !result.done) return false
    answer(state, result.text)
    if (result.done) task.delivered = true
    state.native!.taskReplyId = state.messages.at(-1)!.id
    return true
  } catch (e) {
    if (notifyOnly && !isOperationAccessError(e)) return false
    answer(state, e instanceof Error ? e.message : "读取任务时遇到问题。")
    if (isOperationAccessError(e)) task.delivered = true
    return true
  }
}

export async function refreshNativeTasks(state: AssistantState): Promise<boolean> {
  let changed = false
  for (const task of state.native?.tasks || []) {
    if (!task.delivered && await showTaskResult(state, task, true)) changed = true
  }
  return changed
}

export async function handleNativeTurn(state: AssistantState, raw: string, replyTo?: string): Promise<boolean> {
  const text = raw.trim()
  const last = state.messages.findLast(m => m.role === "assistant")?.id
  const focused = !replyTo || replyTo === last
  const native = state.native || {}
  const pending = native.pending
  const quoteOnly = /^(?:请)?询价[：:，,\s]*|(?:多少(?:积分|钱)|几个积分|费用是多少)[？?。]*$/u.test(text)
  const candidate = quoteOnly ? text.replace(/^(?:请)?询价[：:，,\s]*|(?:需?要|需要|会花|大约)?多少(?:积分|钱)[？?。]*$|几个积分[？?。]*$|费用是多少[？?。]*$/gu, "") : text
  const parsed = parseNativeRequest(candidate)
  const ownQuestion = native.collect && native.collect.replyId === last
  const ownPreview = pending && pending.replyId === last
  const cancel = /^(?:算了|取消(?:计划|任务|吧)?|不用了|先不做)[。！!]?$/u.test(text)
  const genericProgress = /^(?:(?:这个任务|该任务|刚才的任务|单项任务)(?:的)?(?:结果|进度|状态|做完了吗)|查(?:看|一下)?(?:任务)?(?:进度|结果)|进度|任务进度|好了吗)[。？?]*$/u.test(text)
  const specificProgress = /(?:检测|关键词策略|竞品对比|改写)(?:任务)?(?:的)?(?:结果|进度|状态|做好了吗|完成了吗)[。？?]*$/u.exec(text)
  const explicitId = text.match(/(?:bgjob_|pjob_)[a-z\d_-]+/iu)?.[0]
  const latestTask = native.tasks?.at(-1)
  const task = explicitId ? native.tasks?.find(t => t.id === explicitId)
    : specificProgress && !/上周|本周|前一周|上轮|上一轮|上次|历史/u.test(text)
      ? native.tasks?.findLast(t => ({ detect: /检测/, keywords: /关键词/, competitors: /竞品/, rewrite: /改写/, report: /周报/ })[t.kind].test(specificProgress[0]))
      : genericProgress && (native.taskReplyId === last || (!state.work && !state.geo?.focus && !state.material)) ? latestTask : undefined
  if (task) {
    await showTaskResult(state, task, false)
    return true
  }
  if (cancel && (ownPreview || ownQuestion) && focused) {
    delete native.pending; delete native.collect
    answer(state, "已取消这项待办。")
    return true
  }
  if (pending && ownPreview && /^(?:确认检测|确认对比|确认改写|确认生成)[。！!]?$/u.test(text)) {
    const matching = { detect: "确认检测", competitors: "确认对比", rewrite: "确认改写", keywords: "确认生成", report: "确认生成" }
    if (!text.startsWith(matching[pending.plan.kind])) { answer(state, "刚才的预览与这项指令不同，请说明这次要执行的具体任务。"); return true }
  }
  if (pending && confirming.test(text) && (ownPreview || /确认(?:检测|对比|改写|生成)/u.test(text))) {
    if (!focused || !ownPreview || pending.credits !== nativePrice(pending.plan)) {
      present(state, native, pending.plan, false)
      return true
    }
    try {
      const outcome = await submitNativePlan(state.scope, pending.plan)
      if (outcome.task) native.tasks = [...(native.tasks || []).filter((t, i, all) => !t.delivered || i >= all.length - 29), outcome.task]
      delete native.pending
      answer(state, outcome.text)
      if (outcome.task) native.taskReplyId = state.messages.at(-1)!.id
    } catch (error) {
      answer(state, "任务未确认启动。" + (error instanceof Error ? error.message : "请稍后重试。") + " 核对后可重新提出该任务。")
      // Keep the original request ID for idempotent replay after an uncertain response.
      native.pending = { ...pending, replyId: state.messages.at(-1)!.id }
    }
    return true
  }
  if (parsed?.kind === "help") { answer(state, parsed.text); return true }
  if (parsed?.kind === "receipts") {
    try { answer(state, await nativeReceipts(state.scope, parsed.channel)) } catch (e) { answer(state, e instanceof Error ? e.message : "读取发布回执时遇到问题。") }
    return true
  }
  const continuing = !parsed && ownQuestion && focused ? slotReply(native.collect!.intent, native.collect!.slot, text) : undefined
  const matched = parsed || continuing || await interpretNativeRequest(candidate, state.scope.userId)
  if (!matched) return false
  if (matched.kind === "help") { answer(state, matched.text); return true }
  if (matched.kind === "receipts") return false
  const intent = matched
  if (pending && !quoteOnly && /(?:另一|另外一|剩下那)篇.{0,6}也|也.{0,6}(?:另一|另外一)篇/u.test(text)) {
    answer(state, "上一项仍在等待确认。" + pending.plan.label + "。预计 " + pending.credits + " 积分。回复“确认执行”后即可继续安排另一篇。")
    pending.replyId = state.messages.at(-1)!.id
    return true
  }
  state.native = native
  const priceOnly = continuing ? native.collect!.quoteOnly : quoteOnly
  if (state.status === "running" && !priceOnly) {
    answer(state, "当前创作正在执行。完成后可继续提交这个操作。")
    return true
  }
  delete native.collect
  delete native.pending
  try {
    const plan = await prepareNativePlan(state, intent, randomUUID())
    present(state, native, plan, priceOnly)
  } catch (e) {
    answer(state, e instanceof Error ? e.message : "读取工作台资料时遇到问题。")
    if (e instanceof MissingNativeInput) native.collect = { intent, slot: e.slot, replyId: state.messages.at(-1)!.id, quoteOnly: priceOnly }
  }
  return true
}
