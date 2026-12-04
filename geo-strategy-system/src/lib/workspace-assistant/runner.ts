import "server-only"
import { randomUUID } from "node:crypto"
import { getUserById } from "@/lib/auth"
import { dispatchDurableTaskOrFallback, type TaskWorkerOutcome } from "@/lib/task-queue"
import { assistantScope } from "./access"
import { advanceAssistantOperation, estimateAssistantOperationCredits } from "./operations"
import { conversationId, loadConversation, runningConversations, saveConversation, withConversation } from "./store"

import { advanceMaterialExtraction } from "./material-flow"
import { pruneAssistantUploads } from "./intake"
import { describeStep } from "./plans"

const timers = new Map<string, ReturnType<typeof setTimeout>>()

export async function scheduleAssistant(id: string, delayMs = 0) {
  await dispatchDurableTaskOrFallback("workspaceAssistant", id, () => {
    if (timers.has(id)) return
    const timer = setTimeout(() => {
      timers.delete(id)
      void advanceConversation(id).then(outcome => {
        if (outcome.requeue) return scheduleAssistant(id, outcome.delayMs)
      }).catch(error => {
        console.error("[workspace-assistant] 调度暂时失败", error instanceof Error ? error.name : "Error")
        void scheduleAssistant(id, 5000)
      })
    }, delayMs)
    timer.unref()
    timers.set(id, timer)
  }, { delayMs })
}
export async function resumeAssistantConversations() {
  for (const id of await runningConversations()) await scheduleAssistant(id)
  await pruneAssistantUploads()
}

export async function advanceConversation(id: string): Promise<TaskWorkerOutcome> {
  // Claim the step under the same lock as chat messages, before submitting it to a worker.
  // A pause can then distinguish queued work from a step already admitted for execution.
  const state = await withConversation(id, async () => {
    const current = await loadConversation(id)
    if (!current || current.status !== "running") return
    const work = current.work
    const step = work?.steps[work.cursor]
    if (work && step && !work.activeRequestId) {
      work.activeRequestId = step.requestId
      await saveConversation(id, current)
    }
    return current
  })
  if (state?.material?.phase === "extract") return advanceMaterialExtraction(id, state)
  const work = state?.work
  if (!state || state.status !== "running" || !work) return {}
  const step = work.steps[work.cursor]
  if (!step) return {}
  let result: Awaited<ReturnType<typeof advanceAssistantOperation>> | undefined
  let failure: string | undefined
  let retryWithNewRequest = false
  let audience = work.plan.audience
  let audiencePersonaId = work.personaId
  try {
    const actor = await getUserById(state.scope.userId)
    if (actor?.status !== "active") throw new Error("当前账号已停用")
    const scope = await assistantScope(state.scope.userId, state.scope.clientId, state.scope.teamId, true, state.scope.threadId)
    if (conversationId(scope) !== id || scope.billingUserId !== state.scope.billingUserId) throw new Error("当前企业访问权限已变更")
    if (!step.jobId && estimateAssistantOperationCredits(step.kind) > step.maxCredits) {
      throw new Error("这一步的积分价格已超过原先确认的预算")
    }
    const sourceId = work.articleIds[step.ordinal - 1]
    const source = step.kind === "article" ? undefined : state.outputs.find(output => output.id === sourceId)
    if (step.kind !== "article" && step.ordinal > 0 && !source?.markdown) throw new Error("找不到选定文章的正文")
    if (!audience && source) {
      audience = source.audience
      audiencePersonaId = source.audiencePersonaId
    }
    result = await advanceAssistantOperation(scope, {
      ...step, topic: work.plan.topic, audience, audiencePersonaId, source, sourceImportId: work.sourceImportId,
    })
    if (result.state === "done" && !result.output) throw new Error("后台任务已结束，但尚未取到作品")
  } catch (error) {
    retryWithNewRequest = error instanceof Error && "retryWithNewRequest" in error && error.retryWithNewRequest === true
    failure = error instanceof Error ? error.message : "后台任务发生错误"
  }
  return withConversation(id, async () => {
    const current = await loadConversation(id)
    const active = current?.work
    if (!current || current.status !== "running" || active?.steps[active.cursor]?.requestId !== step.requestId) return {}
    if (failure || !result) {
      delete active.activeRequestId
      delete active.pauseRequested
      active.retryWithNewRequest = retryWithNewRequest
      current.status = "failed"
      current.progress = failure || "执行失败"
      current.messages.push({ id: randomUUID(), role: "assistant", text: "这一步未能完成：" + current.progress + "。已完成的作品仍可查看。回复“重试”可以从这一步继续。" })
    } else if (result.state === "running") {
      if (active.steps[active.cursor].jobId === result.jobId && current.progress === result.progress) return { requeue: true, delayMs: 1500 }
      active.steps[active.cursor].jobId = result.jobId || step.jobId
      current.progress = result.progress
    } else {
      const output = { ...result.output!, ordinal: step.ordinal || undefined, audience, audiencePersonaId }
      if (step.kind === "shorten") {
        const prior = current.outputs.findIndex(item => item.id === active.articleIds[step.ordinal - 1])
        if (prior < 0) throw new Error("原稿已缺失")
        output.id = current.outputs[prior].id
        output.version = (current.outputs[prior].version || 1) + 1
        current.outputs[prior] = output
      } else {
        output.version ||= 1
        current.outputs.push(output)
        if (step.kind === "article") {
          active.articleIds[step.ordinal - 1] = output.id
          current.latestArticles = [...active.articleIds]
          delete current.selectedArticleId
        }
      }
      if (step.kind !== "article" && step.ordinal > 0) current.selectedArticleId = active.articleIds[step.ordinal - 1]
      current.messages.push({ id: randomUUID(), role: "assistant", text: result.progress, outputIds: [output.id] })
      active.cursor++
      delete active.activeRequestId
      const next = active.steps[active.cursor]
      if (next && active.pauseRequested) {
        current.status = "waiting"
        delete current.progress
        current.messages.push({ id: randomUUID(), role: "assistant", text: "已暂停，后续步骤尚未执行。回复“继续”可以查看剩余步骤，或说“取消计划”结束本次创作。" })
      } else if (next) {
        current.progress = describeStep(next)
      } else {
        current.status = "idle"
        delete current.progress
        delete current.work
      }
    }
    await saveConversation(id, current)
    return current.status === "running" ? { requeue: true, delayMs: result?.state === "running" ? 1500 : 0 } : {}
  })
}
