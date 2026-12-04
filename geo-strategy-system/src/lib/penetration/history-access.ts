import "server-only"

import {
  getPenetrationHistoryOverviewRecord,
  getPenetrationHistoryRecord,
  getPenetrationHistoryRecordScope,
  listPenetrationHistoryRecords,
} from "@/lib/penetration/history-store"
import { getClientAccountLink, type ClientAccountLink } from "@/lib/client-accounts"
import {
  getClientExecutionPublicationPolicy,
  penetrationHistoryPublication,
} from "@/lib/client-feedback/publication"
import {
  requireOperationAccess,
  type OperationAccessContext,
} from "@/lib/team-access"
import { hasTeamPermission, type TeamPermissionAction } from "@/lib/team-permissions"
import { penetrationOverviewResult } from "@/lib/penetration/recommendation-summary"
import { historyRecordWithCurrentFigures } from "@/lib/penetration/history-view"
import type { PenetrationHistoryListItem, PenetrationResult } from "@/types"

export async function requirePenetrationHistoryAccess(input: {
  historyId: string
  userId: string
  action: TeamPermissionAction
}): Promise<{
  scope: NonNullable<Awaited<ReturnType<typeof getPenetrationHistoryRecordScope>>>
  access: OperationAccessContext
} | null> {
  const scope = await getPenetrationHistoryRecordScope(input.historyId)
  if (!scope) return null
  const access = await requireOperationAccess({
    userId: input.userId,
    clientId: scope.clientId,
    module: "penetration",
    action: input.action,
  })
  if (access.dataOwnerUserId !== scope.ownerUserId) return null
  return { scope, access }
}

export async function getPenetrationHistoryViewerPolicy(input: {
  userId: string
  access: OperationAccessContext
  record: Pick<PenetrationHistoryListItem, "id" | "actorUserId" | "clientId">
}): Promise<{
  visible: boolean
  canViewRawAnswers: boolean
}> {
  if (input.access.mode !== "client") {
    return { visible: true, canViewRawAnswers: true }
  }
  const [link, publicationPolicy] = await Promise.all([
    getClientAccountLink(input.userId),
    getClientExecutionPublicationPolicy(
      input.access.dataOwnerUserId,
      input.record.clientId,
    ),
  ])
  if (!link || link.clientId !== input.record.clientId) {
    return { visible: false, canViewRawAnswers: false }
  }
  const publication = penetrationHistoryPublication(publicationPolicy, {
    historyId: input.record.id,
    actorUserId: input.record.actorUserId,
    viewerUserId: input.userId,
  })
  return {
    visible: publication === "full",
    canViewRawAnswers: publication === "full"
      && link.penetrationResultDetail === "full",
  }
}

export async function filterClientWorkspacePenetration(
  link: ClientAccountLink,
  result: PenetrationResult | undefined,
): Promise<PenetrationResult | undefined> {
  if (!result?.generatedAt || !hasTeamPermission(link.permissionKeys, "penetration", "view")) {
    return undefined
  }
  const policy = await getClientExecutionPublicationPolicy(link.dataOwnerUserId, link.clientId)
  if (
    policy.defaultPenetration !== "full"
    && !Object.values(policy.overrides).some(entry => entry.publication === "full")
  ) return undefined

  // Live results can contain a newer partial run. Only return a saved report
  // with this exact result timestamp and an explicit permission to view it.
  for (let page = 1; ; page += 1) {
    const history = await listPenetrationHistoryRecords(link.dataOwnerUserId, {
      clientId: link.clientId,
      page,
      pageSize: 50,
    })
    for (const item of history.items) {
      if (penetrationHistoryPublication(policy, { historyId: item.id }) !== "full") continue
      const overview = await getPenetrationHistoryOverviewRecord(link.dataOwnerUserId, item.id)
      if (overview?.result?.generatedAt !== result.generatedAt) continue
      if (link.penetrationResultDetail === "summary") {
        if (overview.result.aggregated.recommendation || overview.request.subjectType === "person") {
          return penetrationOverviewResult(overview.result, false)
        }
        const saved = await getPenetrationHistoryRecord(link.dataOwnerUserId, item.id)
        if (!saved?.result || saved.result.generatedAt !== result.generatedAt) return undefined
        const refreshed = await historyRecordWithCurrentFigures(overview, saved.result.byModel, link.dataOwnerUserId)
        return refreshed.result ? penetrationOverviewResult(refreshed.result, false) : undefined
      }
      const visibleResult = (await getPenetrationHistoryRecord(link.dataOwnerUserId, item.id))?.result
      return visibleResult?.generatedAt === result.generatedAt ? visibleResult : undefined
    }
    if (!history.hasMore) return undefined
  }
}

export function isPenetrationHistoryAccessError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return error.name.startsWith("TEAM_")
    || error.name.startsWith("CLIENT_")
    || /权限|无权|只读|VIP4/.test(error.message)
}
