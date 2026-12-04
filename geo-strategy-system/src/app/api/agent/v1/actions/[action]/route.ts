import { prepareAgentAction } from "@/lib/agent/action-preparation"
import { NextRequest } from "next/server"
import { AGENT_ACTION_REGISTRY, estimateAgentAction, isAgentActionName, parseAgentActionInput } from "@/lib/agent/action-catalog"
import { dispatchAgentAction } from "@/lib/agent/action-dispatch"
import {
  acquireAgentActionRequest,
  commitAgentActionRequest,
  releaseAgentActionRequest,
  type AgentActionRequestClaim,
} from "@/lib/agent/action-idempotency"
import { checkAgentActionReadiness } from "@/lib/agent/readiness"
import {
  AgentApiError,
  agentError,
  agentSuccess,
  assertAgentClientGrant,
  readAgentJson,
  requireAgentAuth,
  reserveAgentCreditBudget,
} from "@/lib/agent/api"
import { hasAgentScope } from "@/lib/agent/scopes"
import { appendAgentAudit } from "@/lib/agent/store"
import { listAgentClientCatalog } from "@/lib/agent/client-catalog"
import { requireOperationAccess } from "@/lib/team-access"
import type { TeamModuleKey, TeamPermissionAction } from "@/lib/team-permissions"
import type { AgentAuthContext } from "@/types/agent"

export const runtime = "nodejs"
export const maxDuration = 300
export const dynamic = "force-dynamic"

async function audit(input: {
  auth: AgentAuthContext
  action: string
  path: string
  requestId?: string
  clientId?: string
  teamId?: string
  status: "accepted" | "succeeded" | "failed" | "denied"
  httpStatus: number
  estimatedCredits?: number
  metadata?: Record<string, unknown>
}): Promise<void> {
  await appendAgentAudit({
    tokenId: input.auth.token.id,
    ownerUserId: input.auth.userId,
    action: input.action,
    method: "POST",
    path: input.path,
    traceId: input.auth.traceId,
    requestId: input.requestId,
    clientId: input.clientId,
    teamId: input.teamId,
    status: input.status,
    httpStatus: input.httpStatus,
    estimatedCredits: input.estimatedCredits || 0,
    metadata: input.metadata,
  }).catch(error => {
    console.error("[agent-audit] write failed", error instanceof Error ? error.message : error)
  })
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ action: string }> },
) {
  let auth: AgentAuthContext | undefined
  let requestId: string | undefined
  let clientId: string | undefined
  let teamId: string | undefined
  let estimatedCredits = 0
  let releaseBudget: (() => Promise<void>) | undefined
  let actionClaim: AgentActionRequestClaim | undefined
  let actionPayloadHash = ""
  const path = request.nextUrl.pathname
  let actionName = "unknown"
  try {
    const params = await context.params
    actionName = params.action
    if (!isAgentActionName(actionName)) {
      throw new AgentApiError({ code: "NOT_FOUND", message: "Agent 动作不存在", status: 404 })
    }
    auth = await requireAgentAuth(request)
    const body = await readAgentJson(
      request,
      (actionName === "article.media.upload" || actionName === "publishing.local.asset.upload") ? 55 * 1024 * 1024 : undefined,
    )
    const parsed = parseAgentActionInput(actionName, body)
    const dryRun = parsed.dryRun === true
    const payload = await prepareAgentAction(actionName, parsed, auth)
    delete payload.dryRun
    const estimate = estimateAgentAction(actionName, payload)
    requestId = estimate.requestId
    clientId = estimate.clientId
    teamId = estimate.teamId
    estimatedCredits = estimate.credits

    if (!hasAgentScope(auth.token.scopes, estimate.scope)) {
      throw new AgentApiError({
        code: "AGENT_SCOPE_DENIED",
        message: `Agent 密钥缺少 ${estimate.scope} 权限`,
        status: 403,
        details: { requiredScope: estimate.scope },
      })
    }
    assertAgentClientGrant(auth, estimate.clientId, estimate.teamId)
    const clientExists = (await listAgentClientCatalog(auth.userId)).some(client => (
      client.id === estimate.clientId
      && (client.teamId || undefined) === (estimate.teamId || undefined)
    ))
    if (!clientExists) {
      throw new AgentApiError({
        code: "NOT_FOUND",
        message: "当前客户不存在、未共享或已被删除",
        status: 404,
      })
    }
    const definition = AGENT_ACTION_REGISTRY[actionName]
    const operationScope = "operationScope" in definition
      ? definition.operationScope
      : estimate.scope
    const [operationModule, operationAction] = operationScope.split(".") as [TeamModuleKey, TeamPermissionAction]
    await requireOperationAccess({
      userId: auth.userId,
      clientId: estimate.clientId,
      teamId: estimate.teamId,
      module: operationModule,
      action: operationAction,
    })
    const readiness = await checkAgentActionReadiness(actionName, payload)
    if (!readiness.ready) {
      throw new AgentApiError({
        code: "ACTION_NOT_READY",
        message: "当前动作所需的模型或账号池尚未准备好",
        status: 409,
        retryable: true,
        details: { readiness },
      })
    }

    if (dryRun) {
      await audit({
        auth,
        action: actionName,
        path,
        requestId,
        clientId,
        teamId,
        status: "succeeded",
        httpStatus: 200,
        estimatedCredits,
        metadata: { dryRun: true, units: estimate.units, label: estimate.label, resources: estimate.resources, billingSource: estimate.billingSource, readiness },
      })
      return agentSuccess({ action: actionName, dryRun: true, estimate, readiness }, auth.traceId, requestId)
    }

    if ("readOnly" in definition && definition.readOnly) {
      const dispatched = await dispatchAgentAction({ action: actionName, payload, auth, origin: request.url })
      await audit({ auth, action: actionName, path, requestId, clientId, teamId, status: "succeeded", httpStatus: dispatched.status, estimatedCredits })
      return agentSuccess({ action: actionName, estimate, result: dispatched.data }, auth.traceId, requestId, dispatched.status)
    }

    const acquired = await acquireAgentActionRequest({
      tokenId: auth.token.id,
      action: actionName,
      requestId: estimate.requestId,
      payload: { ...parsed, dryRun: undefined },
    })
    if (acquired.status === "conflict") {
      throw new AgentApiError({
        code: "IDEMPOTENCY_CONFLICT",
        message: "相同 requestId 已用于不同参数，请为新操作生成新的 requestId",
        status: 409,
      })
    }
    if (acquired.status === "pending") {
      throw new AgentApiError({
        code: "REQUEST_IN_PROGRESS",
        message: "相同 requestId 的操作仍在处理中，请稍后使用相同 requestId 重试",
        status: 409,
        retryable: true,
      })
    }
    if (acquired.status === "existing") {
      await audit({
        auth,
        action: actionName,
        path,
        requestId,
        clientId,
        teamId,
        status: "succeeded",
        httpStatus: acquired.result.status,
        estimatedCredits,
        metadata: { replayed: true, units: estimate.units, label: estimate.label, resources: estimate.resources, billingSource: estimate.billingSource },
      })
      return agentSuccess({
        action: actionName,
        estimate,
        task: acquired.result.task,
        result: acquired.result.data,
        replayed: true,
      }, auth.traceId, requestId, acquired.result.status)
    }
    actionClaim = acquired.claim
    actionPayloadHash = acquired.payloadHash

    const budget = await reserveAgentCreditBudget(
      auth,
      estimate.credits,
      actionName === "workflow.resume" && payload._workflowBudgetRequestId
        ? `workflow.create:${payload._workflowBudgetRequestId}`
        : `${actionName}:${estimate.requestId}`,
    )
    releaseBudget = budget.release
    await audit({
      auth,
      action: actionName,
      path,
      requestId,
      clientId,
      teamId,
      status: "accepted",
      httpStatus: 202,
      estimatedCredits,
      metadata: { units: estimate.units, label: estimate.label, resources: estimate.resources, billingSource: estimate.billingSource, budgetReused: budget.reused },
    })
    const dispatched = await dispatchAgentAction({
      action: actionName,
      payload,
      auth,
      origin: request.url,
    })
    await commitAgentActionRequest({
      tokenId: auth.token.id,
      action: actionName,
      requestId: estimate.requestId,
      payloadHash: actionPayloadHash,
      claim: actionClaim,
      result: dispatched,
    }).catch(async error => {
      console.error("[agent-idempotency] result write failed", error)
      await releaseAgentActionRequest(actionClaim).catch(() => undefined)
    })
    actionClaim = undefined
    await budget.commit()
    releaseBudget = undefined
    await audit({
      auth,
      action: actionName,
      path,
      requestId,
      clientId,
      teamId,
      status: "succeeded",
      httpStatus: dispatched.status,
      estimatedCredits,
      metadata: { units: estimate.units, label: estimate.label, resources: estimate.resources, billingSource: estimate.billingSource },
    })
    return agentSuccess({
      action: actionName,
      estimate,
      task: dispatched.task,
      result: dispatched.data,
    }, auth.traceId, requestId, dispatched.status)
  } catch (error) {
    if (actionClaim) await releaseAgentActionRequest(actionClaim).catch(() => undefined)
    if (releaseBudget) await releaseBudget().catch(() => undefined)
    const response = agentError(error, auth?.traceId, requestId)
    if (auth) {
      await audit({
        auth,
        action: actionName,
        path,
        requestId,
        clientId,
        teamId,
        status: response.status >= 500 ? "failed" : "denied",
        httpStatus: response.status,
        estimatedCredits,
      })
    }
    return response
  }
}
