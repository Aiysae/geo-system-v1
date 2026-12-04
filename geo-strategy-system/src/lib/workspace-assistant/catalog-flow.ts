import "server-only"

import { randomUUID } from "node:crypto"
import { AGENT_ACTIONS } from "@/lib/agent/action-catalog"
import { isOperationAccessError } from "@/lib/team-access"
import type { AgentActionName } from "@/types/agent"
import { catalogExecute, catalogPreview, catalogTask } from "./catalog-executor"
import { parseCatalogRequest } from "./catalog-language"
import { answer, replyingToQuote } from "./plans"
import type { AssistantState } from "./store"

type Plan = {
  action: AgentActionName
  input: Record<string, unknown>
  requestId: string
  replyId: string
  price?: Awaited<ReturnType<typeof catalogPreview>>
  field?: string
  estimateOnly?: boolean
}
type Choice = { id: string; label: string; field?: string }
export type AssistantCatalogState = {
  pending?: Plan
  choices?: Choice[]
  tasks?: { id: string; title: string; delivered?: boolean }[]
}

const definition = (action: AgentActionName) => AGENT_ACTIONS.find(item => item.name === action && !item.deprecated)
const confirm = /^(?:确认(?:执行|提交|发布|删除|操作|取消任务)?|按这个计划执行|开始执行|执行吧|开始)[吧。！!]?$/u
const cancel = /^(?:取消(?:本次|待办|计划|操作)?|算了|先不做了|不用了)[。！!]?$/u
const recheck = /^(?:再看(?:一下)?|重看|查看|重新查看)(?:上个|刚才的|待确认的|待办|工作台)?(?:计划|操作|预览)[。！!]?$/u

function failure(error: unknown) {
  return error instanceof Error ? error.message : "工作台暂未返回结果，请稍后重试。"
}
function present(state: AssistantState, plan: Plan, price: NonNullable<Plan["price"]>) {
  const resources = price.resources
  const extra = [resources?.news && `新闻媒体额度 ${resources.news}`, resources?.commercial && `商业媒体额度 ${resources.commercial}`].filter(Boolean)
  answer(state, [price.summary, `预计使用 ${price.credits} ${price.billingSource === "premium" ? "品牌高级积分" : "积分"}` + (extra.length ? "，另用" + extra.join("、") : "") + "。", "回复“确认执行”提交这项操作。"].join("\n"))
  state.catalog!.pending = { ...plan, field: undefined, price, replyId: state.messages.at(-1)!.id }
}
function selectionField(pending: Plan) {
  return pending.field === "input.id" && pending.input.operation === "account.group" ? "accountId" : pending.field?.split(".").at(-1)
}
function candidateList(plan: Plan): {action: AgentActionName; input?: Record<string, unknown>} | undefined {
  const field = selectionField(plan)
  if (plan.action.startsWith("publishing.local.")) return { action: "publishing.local.read", input: { operation: "state" } }
  if (plan.action.startsWith("office.")) return { action: "office.list" }
  if (field === "itemId" && plan.action.startsWith("video.")) return { action: "video.list" }
  if (field === "itemId" && plan.action.startsWith("image-text.")) return { action: "image-text.list" }
  const lists: Record<string, AgentActionName> = { orderId:"media.order.list", channelIds:"media.catalog.list", historyId:"penetration.history.list",
    leadId:"site.get", bindingId:"site.get", taskId:"publishing.tasks.list", materialIds:"article.materials.list", planId:"publishing.plan.get" }
  const action = field && lists[field]
  if (action) return { action }
}
async function execute(state: AssistantState, plan: Plan, resume?: Plan) {
  const result = await catalogExecute(state.scope, plan.action, plan.input, plan.requestId)
  const catalog = state.catalog!
  delete catalog.pending
  catalog.choices = result.choices
  if (result.taskId && !catalog.tasks?.some(task => task.id === result.taskId)) {
    const tasks = catalog.tasks || []
    catalog.tasks = [...tasks.filter((task, index) => !task.delivered || index >= tasks.length - 20), { id: result.taskId, title: definition(plan.action)!.title }]
  }
  if (resume?.field) {
    const wanted = selectionField(resume)?.replace(/s$/u, "")
    const choices = result.choices?.filter(item => item.field?.replace(/s$/u, "") === wanted) || []
    catalog.choices = choices
    const options = choices.map((item, i) => (i + 1) + ". " + item.label)
    answer(state, choices.length ? "请从下面选择，回复序号继续“" + definition(resume.action)!.title.split("；")[0] + "”。\n" + options.join("\n")
      : "当前企业没有可供这一步选用的记录。", { links: result.links })
    catalog.pending = { ...resume, replyId: state.messages.at(-1)!.id }
  } else answer(state, result.text, { links: result.links })
}

export async function refreshCatalogTasks(state: AssistantState) {
  let changed = false
  for (const task of state.catalog?.tasks || []) {
    if (task.delivered) continue
    try {
      const result = await catalogTask(state.scope, task.id)
      if (!result.done) continue
      answer(state, task.title + "\n" + result.text, { links: result.links })
    } catch (error) {
      if (!isOperationAccessError(error)) continue
      answer(state, "该任务的查看权限已变化。")
    }
    task.delivered = true
    changed = true
  }
  return changed
}

export async function handleCatalogTurn(state: AssistantState, text: string, replyTo: string | undefined, continuation = false) {
  const catalog = state.catalog
  const pending = catalog?.pending
  const latest = state.messages.findLast(message => message.role === "assistant")?.id
  const own = Boolean(pending && replyingToQuote(state, pending.replyId))
  const message = text.trim()
  try {
    if (continuation) {
      if (!pending) return false
      if (cancel.test(message) && own) {
        delete catalog!.pending
        answer(state, "已取消这项待办操作。")
        return true
      }
      if (pending.price && (own || recheck.test(message) || replyTo === pending.replyId) && (confirm.test(message) || recheck.test(message))) {
        const price = await catalogPreview(state.scope, pending.action, pending.input, pending.requestId)
        if (own && replyTo === pending.replyId && confirm.test(message) && JSON.stringify(price) === JSON.stringify(pending.price)) {
          await execute(state, pending)
        } else present(state, pending, price)
        return true
      }
      if (!own || !pending.field || (replyTo && replyTo !== latest)) return false
      if (/^(?:请|帮我|先|你)*(?:列出|列一下|查看|看看|查一下|显示)(?:当前|可用的|所有的?|可选的?|一下|有哪些|现有的?)*(?:候选项?|选项|可选记录)[吧。？?]?$/u.test(message)) {
        const list = candidateList(pending)
        if (list) await execute(state, { action: list.action, input: list.input || {}, requestId: randomUUID(), replyId: "" }, pending)
        else {
          answer(state, "请告诉我要查哪类记录，例如查看检测历史或查看发布任务。")
          pending.replyId = state.messages.at(-1)!.id
        }
        return true
      }
    }
    const request = await parseCatalogRequest(state.scope, text, {
      pending: continuation && pending?.field ? pending : undefined, choices: catalog?.choices,
    })
    if (!request) return false
    const current = state.catalog ||= {}
    const requestId = continuation && pending && "action" in request && request.action === pending.action ? pending.requestId : randomUUID()
    if ("question" in request && request.question) {
      answer(state, request.question)
      if (request.action && request.field) {
        current.pending = { action: request.action, input: request.input || {}, requestId, replyId: state.messages.at(-1)!.id,
          field: request.field, estimateOnly: request.estimateOnly }
      }
      return true
    }
    if (!request.action || !request.input) return false
    const info = definition(request.action)
    if (!info) return false
    const plan: Plan = { action: info.name, input: request.input, requestId, replyId: "" }
    if (!request.estimateOnly && info.readOnly && !info.destructive && !info.billable) {
      const waiting = continuation && pending?.field && candidateList(pending)?.action === plan.action ? pending : undefined
      await execute(state, plan, waiting)
    } else {
      const price = await catalogPreview(state.scope, info.name, plan.input, requestId)
      if (request.estimateOnly) {
        answer(state, [price.summary, `预计 ${price.credits} ${price.billingSource === "premium" ? "品牌高级积分" : "积分"}。`].join("\n"))
        delete current.pending
      } else present(state, plan, price)
    }
    return true
  } catch (error) {
    answer(state, failure(error))
    return true
  }
}
