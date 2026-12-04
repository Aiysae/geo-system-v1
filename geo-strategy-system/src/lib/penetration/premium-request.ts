import "server-only"
import { randomUUID } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { getContentPremiumSubscription } from "@/lib/premium/content-billing"
import type { OperationAccessContext } from "@/lib/team-access"
import { submitPenetrationJob } from "./job-creation"
import { getPenetrationJob } from "./jobs"

// Keep the legacy synchronous success body, backed by the same recoverable
// reservation/job as the workspace. A disconnected caller can retry its key.
export async function handlePremiumPenetrationRequest(request: Request, body: Record<string, unknown>, access: OperationAccessContext) {
  if (!await getContentPremiumSubscription({ ownerUserId: access.actorUserId, clientId: access.clientId,
    workspaceOwnerUserId: access.dataOwnerUserId, billingUserId: access.billingUserId, teamId: access.teamId })) return null
  const bodyKey = body.requestId ?? body.runId
  const headerKey = request.headers.get("Idempotency-Key")
  const key = headerKey ?? bodyKey ?? randomUUID()
  if (typeof key !== "string" || !/^[\w-]{16,160}$/.test(key) || (headerKey !== null && bodyKey !== undefined && headerKey !== bodyKey)) {
    return Response.json({ error: "请为同一次检测使用同一个 16–160 位请求编号。" }, { status: 400 })
  }
  const created = await submitPenetrationJob({ actorUserId: access.actorUserId, clientId: access.clientId,
    teamId: body.teamId as string | undefined, requestId: key, operation: body.operation as "append" | "replace" | "model_rerun" | "question_rerun" | undefined,
    rerunMode: body.rerunMode, questions: body.questions, questionIntents: body.questionIntents, models: body.models,
    slotSelection: body.slotSelection, subjectType: body.subjectType, personProfile: body.personProfile,
    ourBrand: body.ourBrand, brandAliases: body.brandAliases, industry: body.industry, competitors: body.competitors,
    userLocation: body.userLocation, samplesPerQuestion: body.samplesPerQuestion, origin: "manual" })
  let job = created.job
  const headers = { "Cache-Control": "private, no-store", "Idempotency-Key": key, Location: "/api/penetration/jobs/" + job.id }
  const pending = () => Response.json({ status: job.status, jobId: job.id }, { status: 202, headers: { ...headers, "Retry-After": "2" } })
  const deadline = Date.now() + 45_000
  while (job.status === "queued" || job.status === "running") {
    if (created.reused || request.signal.aborted || Date.now() >= deadline) return pending()
    try { await delay(500, undefined, { signal: request.signal }) }
    catch (error) { if (request.signal.aborted) return pending(); throw error }
    const current = await getPenetrationJob(job.id, access.actorUserId)
    if (!current) return Response.json({ error: "暂未查到检测任务，请使用原请求编号查询。" }, { status: 503, headers })
    job = current
  }
  if (job.result && (job.status === "succeeded" || job.status === "blocked")) {
    return Response.json({ ...job.result, skipped: job.skipped, modelErrors: job.modelErrors, requestId: key }, { headers })
  }
  return Response.json({ error: job.error || "检测未完成", jobId: job.id }, { status: job.status === "cancelled" ? 409 : 502, headers })
}
