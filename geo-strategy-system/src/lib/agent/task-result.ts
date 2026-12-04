import "server-only"

import { getArticleBatch } from "@/lib/article-batches/manager"
import { getOwnedArticleMediaJob } from "@/lib/article-media/jobs"
import { getBackgroundJob } from "@/lib/background-jobs"
import { getDifficultyJob } from "@/lib/difficulty/jobs"
import { getQuestionJob } from "@/lib/geo-strategy/question-jobs"
import { getPenetrationJob } from "@/lib/penetration/jobs"
import { getCommercialReportJob } from "@/lib/reports/report-jobs"
import type { TaskCenterCancellationTarget } from "@/lib/task-center/store"

export async function loadAgentTaskResult(target: TaskCenterCancellationTarget, viewerUserId = target.actorUserId): Promise<unknown> {
  if (target.source === "geoWorkflow") {
    const { getWorkflow, publicWorkflowRun } = await import("@/lib/geo-workflow/service")
    const run = await getWorkflow(viewerUserId, target.sourceJobId)
    if (!run) return null
    return publicWorkflowRun(run)
  }
  if (target.source === "background") {
    return getBackgroundJob(target.sourceJobId, target.actorUserId)
  }
  if (target.source === "penetration") {
    return getPenetrationJob(target.sourceJobId, target.actorUserId)
  }
  if (target.source === "difficulty") {
    return getDifficultyJob(target.sourceJobId, target.actorUserId)
  }
  if (target.source === "question") {
    return getQuestionJob(target.sourceJobId, target.actorUserId)
  }
  if (target.source === "articleBatch") {
    return getArticleBatch(target.sourceJobId, target.actorUserId)
  }
  if (target.source === "articleMedia") {
    return getOwnedArticleMediaJob(target.sourceJobId, target.actorUserId)
  }
  if (target.source === "contentProduction") {
    const { getContentProductionRun } = await import("@/lib/content-production/store")
    const { syncContentProductionRun } = await import("@/lib/content-production/service")
    const run = await getContentProductionRun(target.workspaceOwnerUserId, target.sourceJobId)
    return run ? syncContentProductionRun(run) : null
  }
  return getCommercialReportJob(target.sourceJobId, target.workspaceOwnerUserId)
}
