import "server-only"
import { randomUUID } from "node:crypto"
import { getContentPremiumSubscription } from "@/lib/premium/content-billing"
import { requireCredits } from "@/lib/with-credits"
import { assistantScope } from "./access"
import type { AssistantPlan } from "./language"
import { estimateAssistantOperationCredits } from "./operations"
import type { AssistantScope, AssistantState, AssistantStep, AssistantWork } from "./store"
import type { AssistantConversation } from "./types"

export function answer(state: AssistantState, text: string, detail?: Partial<Pick<AssistantConversation["messages"][number], "materials" | "personas" | "files" | "geoRunId" | "links">>) {
  state.messages.push({ id: randomUUID(), role: "assistant", text, ...detail })
}
export function replyingToQuote(state: AssistantState, messageId?: string) {
  return Boolean(messageId && state.messages.findLast(message => message.role === "assistant")?.id === messageId)
}
export function describeStep(step: { kind: string; ordinal: number; part?: "opening" | "ending" | "title" }) {
  if (step.kind === "article") return `撰写第 ${step.ordinal} 篇文章`
  if (step.kind === "shorten") return `缩短第 ${step.ordinal} 篇文章${step.part ? "的" + { opening: "开头", ending: "结尾", title: "标题" }[step.part] : ""}`
  return step.ordinal ? `把第 ${step.ordinal} 篇文章做成图文` : "制作图文"
}

export function makeWork(plan: AssistantPlan, latestArticles: string[]): AssistantWork {
  const steps: AssistantStep[] = []
  function add(kind: AssistantStep["kind"], ordinal: number, part?: AssistantStep["part"]) {
    steps.push({ kind, ordinal, part, requestId: randomUUID(), maxCredits: estimateAssistantOperationCredits(kind) })
  }
  for (let ordinal = 1; ordinal <= plan.articleCount; ordinal++) add("article", ordinal)
  if (plan.imageText) add("imageText", plan.imageText.article || 0)
  if (plan.shorten) add("shorten", plan.shorten.article, plan.shorten.part)
  return { plan, steps, cursor: 0, articleIds: plan.articleCount ? [] : [...latestArticles],
    estimate: steps.reduce((sum, step) => sum + estimateAssistantOperationCredits(step.kind), 0) }
}
export function remainingCost(work: AssistantWork) {
  return work.steps.slice(work.cursor).reduce((sum, step) => sum + estimateAssistantOperationCredits(step.kind), 0)
}
export function writingQuote(state: AssistantState, work: AssistantWork, text: string) {
  answer(state, text)
  work.confirmationMessageId = state.messages.at(-1)!.id
}
export function preview(state: AssistantState, work: AssistantWork) {
  delete work.missingPersona
  delete work.options
  const { audience, topic } = work.plan
  const remaining = work.steps.slice(work.cursor)
  const articleCount = remaining.filter(step => step.kind === "article").length
  const parts = [
    articleCount && `写 ${articleCount} 篇文章`,
    ...remaining.filter(step => step.kind !== "article").map(step => {
      const source = state.outputs.find(output => output.id === work.articleIds[step.ordinal - 1])
      return describeStep(step) + (source ? `（《${source.title}》）` : "")
    }),
  ].filter(Boolean)
  work.estimate = remainingCost(work)
  state.status = "waiting"
  writingQuote(state, work, `${audience ? "面向“" + audience + "”，" : ""}${topic ? "围绕“" + topic + "”，" : ""}${parts.join("，再")}。作品保存在草稿中。预计共用 ${work.estimate} 积分，回复“开始”即可执行。`)
}

export async function budgetProblem(scope: AssistantScope, currentCost: number, kind?: "knowledgeImport", subsequentWriting = 0): Promise<string | undefined> {
  if (currentCost === 0 && subsequentWriting === 0) return
  if (kind === "knowledgeImport" && currentCost === 0) return budgetProblem(scope, subsequentWriting)
  const subscription = await getContentPremiumSubscription({
    kind,
    ownerUserId: scope.userId, workspaceOwnerUserId: scope.ownerId, clientId: scope.clientId,
    billingUserId: scope.billingUserId, teamId: scope.teamId,
  })
  if (subscription && subscription.status !== "active") return "当前企业的高级版已到期，本次任务尚未开始。"
  // Team knowledge imports may use the brand subscription while writing uses the team's regular balance.
  const separateWritingWallet = Boolean(scope.teamId && kind === "knowledgeImport" && subscription && subsequentWriting)
  if (!separateWritingWallet) currentCost += subsequentWriting
  const affordable = subscription ? subscription.balances.credits.available >= currentCost : (await requireCredits(scope.billingUserId, currentCost)).ok
  if (!affordable) return `余额不足以完成预计 ${currentCost} 积分的步骤。计划已保留，补足后可以回复“开始”。`
  return separateWritingWallet ? budgetProblem(scope, subsequentWriting) : undefined
}

export async function startWriting(state: AssistantState, work: AssistantWork) {
  const scope = await assistantScope(state.scope.userId, state.scope.clientId, state.scope.teamId, true, state.scope.threadId)
  state.scope = scope
  const currentCost = remainingCost(work)
  for (const step of work.steps.slice(work.cursor)) step.maxCredits = estimateAssistantOperationCredits(step.kind)
  if (currentCost !== work.estimate) {
    work.estimate = currentCost
    return preview(state, work)
  }
  const problem = await budgetProblem(scope, currentCost)
  if (problem) return writingQuote(state, work, problem)
  if (!work.sourceImportId && work.personaId && state.lastImport?.personaIds.includes(work.personaId)) {
    work.sourceImportId = state.lastImport.id
  }
  if (state.lastImport) state.lastImport.personaIds = []
  state.status = "running"
  delete work.pauseRequested
  delete work.confirmationMessageId
  state.progress = describeStep(work.steps[work.cursor])
  answer(state, "已开始，" + state.progress + "。作品会陆续出现在这里。")
}
