import "server-only"
import { createHash, randomUUID } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { getInternalApiUserId } from "@/lib/internal-api"
import { workspaceStoreBackend } from "@/lib/workspace-store"
import { resolveOperationAccess } from "@/lib/team-access"
import { moduleForBackgroundJob } from "@/lib/team-job-modules"
import { requireUserId } from "@/lib/with-credits"
import { getContentPremiumSubscription } from "./content-billing"

// The workspace and synchronous API share a durable job. Its worker calls the
// original generator with a signed prepaid request, including on crash recovery.
type SynchronousJob = "articleGeneration" | "keywordExtract" | "keywordAdvantages" | "keywordStrategy" | "keywordWebsitePrompt" | "diagnosis" | "research"

export async function handlePremiumContentRequest(request: Request, body: Record<string, unknown>, kind: SynchronousJob) {
  if (typeof body.clientId !== "string" || !body.clientId.trim()
    || getInternalApiUserId(request, "background-job") || workspaceStoreBackend() !== "postgres") return null

  const user = await requireUserId()
  if (!user.ok) return user.response
  const access = await resolveOperationAccess({
    userId: user.userId, clientId: body.clientId, module: moduleForBackgroundJob(kind), action: "execute",
    teamId: typeof body.teamId === "string" ? body.teamId : undefined,
  })
  if (!access.ok) return Response.json({ error: access.message }, { status: 403 })
  const { actorUserId: ownerUserId, dataOwnerUserId: workspaceOwnerUserId, billingUserId, clientId, teamId } = access.access
  const scope = { ownerUserId, workspaceOwnerUserId, billingUserId, clientId, teamId }
  if (!await getContentPremiumSubscription(scope)) return null

  const { requestId: bodyKey, ...payload } = body
  const headerKey = request.headers.get("Idempotency-Key")
  const key = headerKey ?? bodyKey ?? randomUUID()
  if (typeof key !== "string" || !/^[\w-]{16,160}$/.test(key) || (headerKey !== null && bodyKey !== undefined && headerKey !== bodyKey)) {
    return Response.json({ error: "请为同一次生成使用同一个 16–160 位请求编号。" }, { status: 400 })
  }
  const requestId = "sync_" + createHash("sha256").update(JSON.stringify([clientId, key])).digest("hex")
  const { createBackgroundJob, getBackgroundJob } = await import("@/lib/background-jobs")
  const created = await createBackgroundJob({ ...scope, kind, requestId, payload })
  if (!created.ok) return created.response
  let job = created.job
  const headers = { "Cache-Control": "private, no-store", "Idempotency-Key": key, Location: "/api/background-jobs/" + job.id }
  const pending = () => Response.json({ status: job.status, jobId: job.id }, { status: 202, headers: { ...headers, "Retry-After": "2" } })

  // Preserve the synchronous success body. If the caller disconnects or the
  // response budget runs out, the job and its original reservation survive.
  const deadline = Date.now() + (kind === "articleGeneration" ? 14 * 60_000 : 45_000)
  while (job.status === "queued" || job.status === "running") {
    if (created.reused || request.signal.aborted || Date.now() >= deadline) return pending()
    try {
      await delay(1000, undefined, { signal: request.signal })
    } catch (error) {
      if (request.signal.aborted) return pending()
      throw error
    }
    const current = await getBackgroundJob(job.id, ownerUserId)
    if (!current) return Response.json({ error: "暂未查到任务，请使用原请求编号查询。" }, { status: 503, headers })
    job = current
  }
  if (job.status === "succeeded") return Response.json(job.result, { headers })
  return Response.json({ error: job.error || job.stage, jobId: job.id }, { status: job.status === "cancelled" ? 409 : 502, headers })
}
