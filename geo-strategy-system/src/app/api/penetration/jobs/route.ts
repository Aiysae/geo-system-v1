import { NextRequest, NextResponse } from "next/server"
import { normalizeJobRequestId } from "@/lib/job-request-idempotency"
import { PremiumStoreError } from "@/lib/premium/store"
import {
  PenetrationJobSubmissionError,
  submitPenetrationJob,
} from "@/lib/penetration/job-creation"
import { isOperationAccessError } from "@/lib/team-access"
import { requireUserId } from "@/lib/with-credits"

export const runtime = "nodejs"
export const maxDuration = 60
export const dynamic = "force-dynamic"

export async function POST(req: NextRequest) {
  try {
    const userGuard = await requireUserId()
    if (!userGuard.ok) return userGuard.response

    const body = await req.json()
    const requestId = normalizeJobRequestId(body.requestId)
    const result = await submitPenetrationJob({
      actorUserId: userGuard.userId,
      clientId: body.clientId,
      teamId: body.teamId,
      requestId,
      operation: body.operation,
      rerunMode: body.rerunMode,
      questions: body.questions,
      questionIntents: body.questionIntents,
      models: body.models,
      slotSelection: body.slotSelection,
      subjectType: body.subjectType,
      personProfile: body.personProfile,
      ourBrand: body.ourBrand,
      brandAliases: body.brandAliases,
      industry: body.industry,
      competitors: body.competitors,
      userLocation: body.userLocation,
      samplesPerQuestion: body.samplesPerQuestion,
      origin: "manual",
    })
    return NextResponse.json(result.job, { status: 202 })
  } catch (error) {
    if (error instanceof PremiumStoreError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
    const status = error instanceof PenetrationJobSubmissionError
      ? error.status
      : isOperationAccessError(error)
        ? 403
        : 400
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "创建疑问句检测任务失败",
        code: error instanceof Error ? error.name : undefined,
        ...(error instanceof PenetrationJobSubmissionError && error.details
          ? error.details
          : {}),
      },
      { status },
    )
  }
}
