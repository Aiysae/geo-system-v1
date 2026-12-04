import { z } from "zod"
import { estimateFeatureCredits } from "@/lib/pricing"
import { estimateWorkflowArticleCredits } from "./article-settings"
import type { GeoMandateDecision, GeoWorkflowRun, GeoWorkflowStepKind } from "./types"

export const mandateTermsSchema = z.object({
  deadline: z.string().datetime({ offset: true }),
  maxRounds: z.number().int().min(2).max(8),
  targetMentionPercent: z.number().positive().max(100),
}).strict()

/** Called under the run's existing storage lock, after the last step of a round. */
export function applyMandateDecision(run: GeoWorkflowRun, decision: GeoMandateDecision, at: string) {
  const mandate = run.mandate!
  const terms = run.input.mandate!
  const { action, ...details } = decision
  const previous = mandate.history.at(-1)
  if (previous?.round !== mandate.round || previous.decision !== action || previous.reason !== decision.reason) {
    mandate.history.push({
      ...details, decision: action, round: mandate.round, at, admittedCredits: run.admittedCredits,
      refs: run.steps.flatMap(step => step.outputRefs),
    })
  }
  delete run.nextRunAt
  delete run.error
  delete mandate.handoffRequested
  const conclude = (reason: NonNullable<typeof mandate.stopReason>, message: string) => {
    mandate.stopReason = reason
    run.status = "succeeded"
    run.stage = message
    run.finishedAt = at
    run.progressPercent = 100
    run.completedScope = "closed_loop"
  }
  if (Date.parse(at) >= Date.parse(terms.deadline)) return conclude("deadline", "托管截止时间已到，已保存本轮结果")
  if (action === "complete") return conclude("target", decision.reason)
  if (mandate.round >= terms.maxRounds) return conclude("round_limit", "已达到约定轮数，托管结束。" + decision.reason)
  if (action === "handoff") {
    run.status = "blocked"
    run.stage = decision.reason
    run.error = decision.reason
    return
  }

  const revise = action === "revise"
  const restart = new Set<GeoWorkflowStepKind>(["delay", "retest", "report"])
  const nextTasks = revise ? [{ question: decision.topic!, matchedAdvantage: decision.evidenceQuote, knowledgeAssetIds: decision.evidenceIds }] : []
  if (revise) {
    if (!decision.topic || !decision.evidenceQuote || !decision.evidenceIds?.length) throw new Error("缺少可追溯的补稿依据")
    for (const id of ["planning", "content", "transfer", "publishing"] as const) restart.add(id)
  }
  const frozenQuestions = run.steps.find(step => step.id === "questions")!.data.questions
  if (!Array.isArray(frozenQuestions) || !frozenQuestions.length) throw new Error("未找到本次委托的固定检测问题")
  const detectionCredits = estimateFeatureCredits("penetrationSlot", frozenQuestions.length * run.input.models!.length)
  const writingCredits = revise ? estimateWorkflowArticleCredits(run.clientSnapshot, run.input, nextTasks) : 0
  const nextCost = detectionCredits + writingCredits
  if (nextCost > run.maxCredits - run.admittedCredits) {
    return conclude("budget", `下一轮预计需要 ${nextCost} 积分，剩余授权预算 ${run.maxCredits - run.admittedCredits} 积分，托管已结束。`)
  }
  // For a new article, compare against the measurement that prompted that revision.
  // An observation can be caused by incomplete samples, so it keeps its last usable baseline.
  if (revise) {
    const baseline = run.steps.find(step => step.id === "baseline")!
    const latest = run.steps.find(step => step.id === "retest")!
    baseline.data = latest.data
    baseline.children = latest.children
    baseline.outputRefs = latest.outputRefs.map(ref => ({ ...ref, label: "本轮基线检测" }))
    baseline.message = "沿用上一轮复测作为本轮基线"
    run.articleTasks = nextTasks
  }
  mandate.round++
  run.steps = run.steps.map(step => {
    if (!restart.has(step.id)) return step
    const estimatedCredits = step.id === "content" ? writingCredits : step.id === "retest" ? detectionCredits : 0
    return {
      id: step.id, label: step.label, estimatedCredits, status: "pending",
      requestId: `${run.id}_r${mandate.round}_${step.id}`, admittedCredits: 0,
      children: [], outputRefs: [], data: step.id === "delay" && !revise ? { observeFrom: at } : {},
    }
  })
  run.estimatedCredits = run.admittedCredits + nextCost
  run.progressPercent = Math.round(100 * run.steps.filter(step => ["succeeded", "skipped"].includes(step.status)).length / run.steps.length)
  run.status = "queued"
  run.stage = `第 ${mandate.round} 轮 · ${decision.reason}`
}
