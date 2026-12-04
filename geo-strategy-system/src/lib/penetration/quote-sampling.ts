import "server-only"
import { kv } from "@/lib/kv"
import type { PenetrationHistoryRequestSnapshot, PenetrationUserLocation } from "@/types"

export const penetrationJobKey = (id: string) => `geo:penetration-jobs:${id}`
type SamplingRequest = {
  samplesPerQuestion?: number
  userLocation?: PenetrationUserLocation
  excludedSubjects?: string[]
}

export function quoteSamplingOf(
  request: SamplingRequest,
): NonNullable<PenetrationHistoryRequestSnapshot["quoteSampling"]> {
  return {
    version: 1,
    userLocation: request.userLocation || null,
    samplesPerQuestion: request.samplesPerQuestion ?? 1,
    excludedSubjects: request.excludedSubjects ?? [],
  }
}

/** Read the original stored request only. Does not import workers, settle credits, or change the job. */
export async function recoverQuoteSampling(id: string, owner: string, clientId: string) {
  const job = await kv.get<{
    ownerUserId: string
    workspaceOwnerUserId?: string
    clientId: string
    status: string
    request: SamplingRequest & { operation: string; clientId: string }
  }>(penetrationJobKey(id))
  if (
    !job ||
    (job.workspaceOwnerUserId || job.ownerUserId) !== owner ||
    job.clientId !== clientId ||
    job.request.clientId !== clientId ||
    job.request.operation !== "replace" ||
    job.status !== "succeeded"
  )
    return undefined
  return quoteSamplingOf(job.request)
}
