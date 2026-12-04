import { NextRequest, NextResponse } from "next/server"
import {
  createQuestionJob,
  estimateQuestionJobCredits,
  getQuestionJobForRequest,
} from "@/lib/geo-strategy/question-jobs"
import {
  acquireJobRequest,
  jobIdFromRequest,
  jobPayloadHash,
  normalizeJobRequestId,
  releaseJobRequestClaim,
  type JobRequestClaim,
} from "@/lib/job-request-idempotency"
import { estimateFeatureCredits, getFeaturePrice } from "@/lib/pricing"
import { requireOperationAccess } from "@/lib/team-access"
import { getContentPremiumSubscription, reservePremiumContentJobs } from "@/lib/premium/content-billing"
import { PremiumStoreError, releasePremiumOperation, type PremiumOperationRef } from "@/lib/premium/store"
import {
  refundReservedCreditsQuietly,
  requireUserId,
  reserveCreditsForUser,
  type CreditReservation,
} from "@/lib/with-credits"

export const runtime = "nodejs"
export const maxDuration = 60
export const dynamic = "force-dynamic"

export async function POST(req: NextRequest) {
  let reservation: CreditReservation | null = null
  let premiumReservation: PremiumOperationRef | undefined
  let requestClaim: JobRequestClaim | null = null
  try {
    const userGuard = await requireUserId()
    if (!userGuard.ok) return userGuard.response

    const body = await req.json()
    const clientId = String(body.clientId || "").trim()
    if (!clientId) {
      return NextResponse.json({ error: "客户标识缺失，请刷新页面后重试" }, { status: 400 })
    }
    const access = await requireOperationAccess({
      userId: userGuard.userId,
      clientId,
      module: "keyword",
      action: "execute",
      teamId: String(body.teamId || "").trim() || undefined,
    })
    const requestId = normalizeJobRequestId(body.requestId)
    const jobId = jobIdFromRequest("qjob", userGuard.userId, requestId)
    const inputDigest = jobPayloadHash(body)
    const featureKey = "keywordQuestionUnit"
    const requestedCount = estimateQuestionJobCredits(body)
    const credits = estimateFeatureCredits(featureKey, requestedCount)

    const acquired = await acquireJobRequest({
      namespace: "keyword-questions",
      ownerUserId: userGuard.userId,
      requestId,
      existingJobId: jobId,
      loadExisting: id => getQuestionJobForRequest(id, access.actorUserId, clientId, access.teamId, inputDigest),
    })
    if (acquired.status === "existing") {
      return NextResponse.json(acquired.job, { status: 202 })
    }
    if (acquired.status === "pending") {
      return NextResponse.json({ error: "疑问句任务正在创建，系统会自动重试" }, { status: 409 })
    }
    requestClaim = acquired.claim

    const subscription = await getContentPremiumSubscription({ ownerUserId: access.actorUserId, clientId,
      teamId: access.teamId, workspaceOwnerUserId: access.dataOwnerUserId, billingUserId: access.billingUserId })
    if (subscription) {
      const [ref] = await reservePremiumContentJobs(subscription, [{ requestId, inputDigest,
        kind: "questions", featureKey, units: requestedCount }])
      premiumReservation = ref
    } else {
      const creditGuard = await reserveCreditsForUser(access.billingUserId, credits, {
        featureKey,
        source: "api:geo-strategy:question-jobs",
        sourceId: jobId,
        description: getFeaturePrice(featureKey).label,
        metadata: {
          requestedCount,
          clientId,
          actorUserId: access.actorUserId,
          billingUserId: access.billingUserId,
          workspaceOwnerUserId: access.dataOwnerUserId,
          teamId: access.teamId,
        },
      })
      if (!creditGuard.ok) {
        await releaseJobRequestClaim(requestClaim)
        return creditGuard.response
      }
      reservation = creditGuard.reservation
    }

    const job = await createQuestionJob(
      body,
      undefined,
      access.actorUserId,
      reservation?.amount ?? credits,
      jobId,
      access.billingUserId,
      access.dataOwnerUserId,
      access.teamId,
      { premiumReservation, walletReservation: reservation ?? undefined, inputDigest },
    )
    reservation = null
    premiumReservation = undefined
    await releaseJobRequestClaim(requestClaim)
    requestClaim = null
    return NextResponse.json(job, { status: 202 })
  } catch (error) {
    await releaseJobRequestClaim(requestClaim)
    await refundReservedCreditsQuietly(reservation)
    if (premiumReservation) await releasePremiumOperation(premiumReservation)
    if (error instanceof PremiumStoreError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
    const message = error instanceof Error ? error.message : "创建疑问句生成任务失败"
    const forbidden = error instanceof Error && (
      error.name.startsWith("TEAM_")
      || error.name.startsWith("CLIENT_")
      || /权限|无权|只读|VIP4/.test(message)
    )
    return NextResponse.json(
      { error: message, code: error instanceof Error ? error.name : undefined },
      { status: forbidden ? 403 : 400 },
    )
  }
}
