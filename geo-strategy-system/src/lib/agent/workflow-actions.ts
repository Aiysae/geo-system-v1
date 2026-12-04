import "server-only"

import * as z from "zod/v4"
import type { NextRequest } from "next/server"
import type { AgentActionRegistryEntry, AgentActionEstimate } from "./action-catalog"
import { businessContextShape } from "./business-actions"
import { requireBusinessAgentScope } from "./business-action-preparation"
import { hasAgentScope } from "./scopes"
import { AgentApiError } from "./api"
import { runWithAgentActor } from "./actor-context"
import type { AgentActionContext, AgentScope } from "@/types/agent"
import type { GeoWorkflowInput, GeoWorkflowPreview } from "@/lib/geo-workflow/types"

const inputSchema = z.object({
  ...businessContextShape, goal: z.string().max(1000).optional(),
  questions: z.array(z.string().trim().min(1).max(500)).max(84).optional(), questionCount: z.number().int().min(1).max(84).optional(),
  writing: z.object({
    source: z.enum(["auto", "custom", "materials", "strategy"]),
    topics: z.array(z.string().trim().min(1).max(500)).max(1000).optional(),
    materialIds: z.array(z.string().trim().min(1).max(200)).max(1000).optional(),
    questionIds: z.array(z.string().trim().min(1).max(200)).max(1000).optional(),
  }).strict().optional(),
  models: z.array(z.enum(["doubao", "deepseek", "qwen", "kimi", "ernie", "hunyuan", "zhipu"])).min(1).max(7).optional(),
  modelProvider: z.string().max(120).optional(), model: z.string().max(200).optional(),
  platforms: z.array(z.string().trim().min(1).max(120)).max(10).optional(), articleCount: z.number().int().min(1).max(30).optional(),
  dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), publishMode: z.enum(["drafts", "owned", "news"]).optional(),
  accountIds: z.array(z.string().min(1).max(200)).max(20).optional(), mediaIds: z.array(z.string().uuid()).max(20).optional(),
  publishAuthorized: z.boolean().optional(), maxCredits: z.number().int().min(0).max(1_000_000),
  maxNewsPublishes: z.number().int().min(0).max(20).optional(), retestDelayHours: z.number().min(0).max(24 * 90).optional(),
  knowledge: z.object({ mode: z.enum(["reuse", "import"]), text: z.string().max(500_000).optional(), name: z.string().max(180).optional(), autoCommit: z.boolean().optional() }).optional(),
  extensions: z.object({ imageText: z.boolean().optional(), site: z.object({ enabled: z.literal(true), siteId: z.string().regex(/^[a-f0-9]{32}$/).optional() }).optional() }).optional(),
}).strict()
const runSchema = z.object({ ...businessContextShape, runId: z.string().regex(/^gw_[a-f0-9]{32}$/) }).strict()
function entry(title: string, scope: AgentScope, schema: z.ZodType, extra: Partial<AgentActionRegistryEntry> = {}): AgentActionRegistryEntry & { operationScope: AgentScope } {
  return { title, description: title, requiredScope: scope, module: "client", schema, idempotent: true, billable: false, ...extra, operationScope: "client.view" }
}
export const WORKFLOW_AGENT_ACTIONS = {
  "workflow.preview": entry("预览跨模块工作流、真实积分与新闻次数；逐模块校验权限", "client.view", inputSchema, { mcpTool: "shitu_workflow_preview", readOnly: true }),
  "workflow.create": entry("创建跨模块工作流；返回持续可查的步骤、子任务与真实产物", "client.view", inputSchema, { mcpTool: "shitu_workflow_create", billable: true, taskSource: "geoWorkflow" }),
  "workflow.list": entry("读取当前客户工作流", "client.view", z.object(businessContextShape), { mcpTool: "shitu_workflow_list", readOnly: true }),
  "workflow.get": entry("读取工作流进度、等待原因、子任务和产物", "client.view", runSchema, { mcpTool: "shitu_workflow_get", readOnly: true }),
  "workflow.pause": entry("暂停后续工作流步骤，保留当前子任务状态", "client.view", runSchema, { mcpTool: "shitu_workflow_pause", destructive: true }),
  "workflow.resume": entry("恢复工作流并重新校验各模块授权与剩余预算", "client.view", runSchema, { mcpTool: "shitu_workflow_resume", billable: true }),
  "workflow.cancel": entry("停止工作流，等待真实子任务取消和原计费路径结算", "client.view", runSchema, { mcpTool: "shitu_workflow_cancel", destructive: true }),
} as const
export type WorkflowAgentAction = keyof typeof WORKFLOW_AGENT_ACTIONS
export function isWorkflowAgentAction(action: string): action is WorkflowAgentAction { return Object.prototype.hasOwnProperty.call(WORKFLOW_AGENT_ACTIONS, action) }

function scopesForWorkflow(input: Pick<GeoWorkflowInput, "knowledge" | "publishMode" | "extensions">, write: boolean): AgentScope[] {
  return ["client.view", write ? "penetration.execute" : "penetration.view", write ? "keyword.execute" : "keyword.view",
    write ? "article.execute" : "article.view", write ? "report.execute" : "report.view",
    ...(write ? ["article.export" as const] : []),
    ...(input.knowledge?.mode === "import" && write ? ["knowledge.import" as const, "client.edit" as const] : []),
    ...(input.knowledge?.mode === "import" && !write ? ["knowledge.view" as const] : []),
    ...(input.publishMode === "owned" ? [write ? "feedback.manage" as const : "feedback.view" as const] : []),
    ...(input.extensions?.site?.enabled && write ? ["client.edit" as const] : []),
  ]
}

export async function prepareWorkflowAgentAction(action: WorkflowAgentAction, payload: Record<string, unknown>, auth: AgentActionContext) {
  delete payload._workflowPreview
  delete payload._workflowRemainingCredits
  delete payload._workflowBudgetRequestId
  const { getWorkflow, previewWorkflow } = await import("@/lib/geo-workflow/service")
  const execute = () => runWithAgentActor({ userId: auth.userId, tokenId: auth.token.id, traceId: auth.traceId }, async () => {
    if (action === "workflow.list") {
      for (const scope of scopesForWorkflow({}, false)) requireBusinessAgentScope(auth, scope)
      return
    }
    if (action === "workflow.preview" || action === "workflow.create") {
      for (const scope of scopesForWorkflow(payload as GeoWorkflowInput, true)) requireBusinessAgentScope(auth, scope)
      if (payload.publishMode === "owned" && auth.token.clientMode !== "all") throw new AgentApiError({
        code: "PERMISSION_DENIED", status: 403, message: "自有账号工作流使用用户级发布队列，需要全客户授权 Token" })
      payload._workflowPreview = await previewWorkflow(auth.userId, payload as GeoWorkflowInput)
      return
    }
    const run = await getWorkflow(auth.userId, String(payload.runId))
    if (!run || run.clientId !== payload.clientId || (run.teamId || undefined) !== (payload.teamId || undefined)) throw new AgentApiError({
      code: "PERMISSION_DENIED", status: 403, message: "工作流不属于指定客户或当前 Token 授权范围" })
    const write = action !== "workflow.get"
    for (const scope of scopesForWorkflow(run.input, write)) requireBusinessAgentScope(auth, scope)
    if (write && run.input.publishMode === "owned" && auth.token.clientMode !== "all") throw new AgentApiError({
      code: "PERMISSION_DENIED", status: 403, message: "操作自有账号工作流需要全客户授权 Token" })
    if (action === "workflow.resume") {
      payload._workflowPreview = await previewWorkflow(auth.userId, run.input, run.articleTasks)
      payload._workflowRemainingCredits = Math.max(0, run.estimatedCredits - run.admittedCredits)
      payload._workflowBudgetRequestId = run.requestId
    }
  })
  await execute()
  return payload
}

export async function authorizeAgentWorkflowTask(auth: AgentActionContext, target: {
  source: string; sourceJobId: string; clientId: string; teamId?: string
}, action: "view" | "cancel" = "view") {
  if (target.source !== "geoWorkflow") return
  await prepareWorkflowAgentAction(action === "cancel" ? "workflow.cancel" : "workflow.get", {
    clientId: target.clientId, teamId: target.teamId, requestId: auth.traceId, runId: target.sourceJobId,
  }, auth)
}

export function estimateWorkflowAgentAction(action: WorkflowAgentAction, payload: Record<string, unknown>): AgentActionEstimate {
  const preview = payload._workflowPreview as GeoWorkflowPreview | undefined
  const credits = action === "workflow.resume" ? Number(payload._workflowRemainingCredits || 0)
    : action === "workflow.create" || action === "workflow.preview" ? preview!.estimatedCredits : 0
  return { clientId: String(payload.clientId), teamId: payload.teamId ? String(payload.teamId) : undefined,
    requestId: String(payload.requestId), units: preview?.steps.length || 1, credits, scope: "client.view",
    resources: { credits, news: preview?.newsPublishes || 0, commercial: 0 }, label: WORKFLOW_AGENT_ACTIONS[action].title,
    ...(preview?.billing === "premium" ? { billingSource: "premium" as const } : {}) }
}

export async function workflowAgentRoute(action: WorkflowAgentAction, payload: Record<string, unknown>, auth: AgentActionContext) {
  const clean = Object.fromEntries(Object.entries(payload).filter(([key]) => !key.startsWith("_") && key !== "dryRun"))
  const query = new URLSearchParams({ clientId: String(payload.clientId), ...(payload.teamId ? { teamId: String(payload.teamId) } : {}) })
  if (action === "workflow.list" || action === "workflow.create" || action === "workflow.preview") {
    const route = await import("@/app/api/geo-workflows/route")
    if (action === "workflow.list") return { path: `/api/geo-workflows?${query}`, method: "GET" as const, handler: async (request: NextRequest) => {
      const response = await route.GET(request)
      if (!response.ok) return response
      const result = await response.json()
      return Response.json({ ...result, runs: result.runs.filter((run: { input: GeoWorkflowInput }) =>
        scopesForWorkflow(run.input, false).every(scope => hasAgentScope(auth.token.scopes, scope))) },
      { headers: { "Cache-Control": "private, no-store" } })
    } }
    return { path: "/api/geo-workflows", method: "POST" as const, handler: route.POST,
      payload: { ...clean, ...(action === "workflow.preview" ? { dryRun: true } : {}) } }
  }
  const route = await import("@/app/api/geo-workflows/[runId]/route")
  const runId = String(payload.runId), params = { params: Promise.resolve({ runId }) }
  return action === "workflow.get"
    ? { path: `/api/geo-workflows/${runId}`, method: "GET" as const, handler: (request: NextRequest) => route.GET(request, params) }
    : { path: `/api/geo-workflows/${runId}`, method: "PATCH" as const, handler: (request: NextRequest) => route.PATCH(request, params), payload: { action: action.split(".")[1] } }
}
