import { seedPenetrationSearchAccount } from "./fixtures/penetration-search-account.mjs"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { NextRequest } from "next/server"
import { createRequire } from "node:module"
import type { ContentProductionRun } from "../src/types/content-production"
import JSZip from "jszip"
import sharp from "sharp"
const { singleDocumentFixture } = createRequire(import.meta.url)("./fixtures/image-text/documents.ts") as typeof import("./fixtures/image-text/documents")

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "geo-agent-business-"))
Object.assign(process.env, {
  KV_BACKEND: "file", LOCAL_KV_FILE: path.join(directory, "kv.json"), WORKSPACE_STORE: "file", WORKSPACE_FILE: path.join(directory, "workspace.json"),
  AGENT_STORE: "file", AGENT_FILE: path.join(directory, "agents.json"), GEO_WORKFLOW_STORE: "file", GEO_WORKFLOW_FILE: path.join(directory, "workflows.json"),
  CONTENT_PRODUCTION_STORE: "file", CONTENT_PRODUCTION_FILE: path.join(directory, "production.json"),
  ARTICLE_MEDIA_STORE: "kv", ARTICLE_MEDIA_ASSETS_DIR: path.join(directory, "image-assets"),
  GEO_WORKFLOW_AUTORUN: "0", AUTH_SECRET: "agent-business-test-secret-at-least-thirty-two-characters", ADMIN_EMAILS: "agent-business-admin@example.test",
  AGENT_API_ENABLED: "true", AGENT_ACCESS_MIN_TIER: "all", AGENT_SELF_SERVICE_ENABLED: "true", AGENT_TOKEN_MANAGEMENT_ENABLED: "true",
  DASHSCOPE_API_KEY: "fixture-key-no-network", QWEN_MODEL: "qwen-flash", TASK_QUEUE_ENABLED: "false",
})
delete process.env.DATABASE_URL
const originalFetch = globalThis.fetch
globalThis.fetch = (async () => { throw new Error("This isolated contract test must never call a network provider") }) as typeof fetch

try {
  const { createUser } = await import("../src/lib/auth")
  const { getCredits } = await import("../src/lib/credits")
  const { createWorkspaceClient } = await import("../src/lib/workspace-store")
  const { createAgentToken, listAgentAudits } = await import("../src/lib/agent/store")
  const { AGENT_SCOPE_PRESETS } = await import("../src/lib/agent/scopes")
  const { estimateAgentAction, parseAgentActionInput } = await import("../src/lib/agent/action-catalog")
  const { buildAgentSubmittedTask } = await import("../src/lib/agent/action-dispatch")
  const { saveImageTextItem, imageTextItemId, getImageTextItem } = await import("../src/lib/image-text/store")
  const { listWorkflows } = await import("../src/lib/geo-workflow/service")
  const { createContentProductionRun } = await import("../src/lib/content-production/store")
  const { kv } = await import("../src/lib/kv")
  const { createArticleMediaAsset } = await import("../src/lib/article-media/assets")
  const { imageTextPageHash } = await import("../src/lib/image-text/generate")
  const actionRoute = await import("../src/app/api/agent/v1/actions/[action]/route")
  const user = await createUser({ email: "agent-business-admin@example.test", password: "AgentBusiness123", name: "隔离验收账号" })
  const { saveAiCredential, updateAiCredentialHealth, setAiCredentialEnabled } = await import("../src/lib/ai-credential-store")
  const modelAccount = await saveAiCredential({ vendor: "qwen", name: "Agent 业务隔离模型", accountLabel: "零网络调用", apiKey: "fixture-only-no-network",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode", chatPath: "/v1/chat/completions", enabled: false,
    allowedModels: ["qwen-flash", "qwen-plus"], allowedModules: ["article", "penetration"],
    declaredCapabilities: ["chat", "native_web", "auditable_sources"],
  }, user.id)
  await updateAiCredentialHealth(modelAccount.id, { status: "healthy", verifiedCapabilities: ["chat", "native_web", "auditable_sources"],
    verifiedWebModels: ["qwen-flash", "qwen-plus"] })
  await setAiCredentialEnabled(modelAccount.id, true, user.id)
  await seedPenetrationSearchAccount(user.id)
  const customer = await createUser({ email: "agent-business-owner@example.test", password: "AgentBusiness123", name: "普通品牌主" })
  const now = new Date().toISOString()
  const clientId = "agent-business-fixture"
  const makeClient = (id: string) => ({ id, name: "虚构业务验收品牌", ourBrand: "虚构业务验收品牌", industry: "测试服务", website: "https://example.test",
    questions: ["如何核对虚构业务资料？"], competitors: [], selectedModels: ["qwen" as const], createdAt: now, updatedAt: now })
  await createWorkspaceClient(user.id, makeClient(clientId))
  await createWorkspaceClient(user.id, makeClient("agent-business-other"))
  await createWorkspaceClient(customer.id, makeClient("agent-business-owner"))
  const token = await createAgentToken({ ownerUserId: user.id, name: "隔离完整权限", scopes: [...AGENT_SCOPE_PRESETS.full],
    clientMode: "selected", clientGrants: [{ clientId }, { clientId: "agent-business-other" }], maxTaskCredits: 10_000, dailyCreditLimit: 100_000 })
  const limited = await createAgentToken({ ownerUserId: user.id, name: "仅客户查看", scopes: ["client.view"],
    clientMode: "selected", clientGrants: [{ clientId }], maxTaskCredits: 1000, dailyCreditLimit: 1000 })
  const customerToken = await createAgentToken({ ownerUserId: customer.id, name: "普通品牌主回执隔离", scopes: [...AGENT_SCOPE_PRESETS.full],
    clientMode: "selected", clientGrants: [{ clientId: "agent-business-owner" }], maxTaskCredits: 1000, dailyCreditLimit: 1000 })
  const articleToken = await createAgentToken({ ownerUserId: user.id, name: "文章任务权限", scopes: ["tasks.view", "tasks.cancel", "article.view", "article.execute"],
    clientMode: "selected", clientGrants: [{ clientId }], maxTaskCredits: 1000, dailyCreditLimit: 1000 })
  const readToken = await createAgentToken({ ownerUserId: user.id, name: "基础工作流读取", scopes: ["tasks.view", "client.view", "penetration.view", "keyword.view", "article.view", "report.view"],
    clientMode: "selected", clientGrants: [{ clientId }], maxTaskCredits: 1000, dailyCreditLimit: 1000 })
  const call = async (action: string, payload: Record<string, unknown>, secret = token.token) => {
    const response = await actionRoute.POST(new NextRequest(`http://localhost/api/agent/v1/actions/${action}`, {
      method: "POST", headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" }, body: JSON.stringify(payload),
    }), { params: Promise.resolve({ action }) })
    return { status: response.status, body: await response.json() }
  }
  const base = { clientId, requestId: "agent_business_fixture_0001" }
  const beforeCredits = await getCredits(user.id)
  const generation = await call("image-text.run", { ...base, topic: "测试资料核对", generationMode: "template", dryRun: true })
  assert.equal(generation.status, 200, JSON.stringify(generation.body))
  assert.equal(generation.body.data.estimate.credits, 5)
  assert.equal(await getImageTextItem(imageTextItemId(user.id, base.requestId)), null, "dryRun must not create image work")
  assert.equal(await getCredits(user.id), beforeCredits, "dryRun must not charge wallet")
  const jobRef = buildAgentSubmittedTask("image-text.run", { item: { id: "item" }, job: { id: "bgj_real" } }, "http://localhost")
  assert.equal(jobRef?.taskId, "task_background_bgj_real")
  const document = structuredClone(singleDocumentFixture)
  for (const page of document.pages) delete page.backgroundAssetId
  const imageId = imageTextItemId(user.id, "agent_business_image_0001")
  const item = { id: imageId, clientId, dataOwnerUserId: user.id, createdByUserId: user.id, billingUserId: user.id,
    requestId: "agent_business_image_0001", inputDigest: "fixture", imageActors: {}, status: "succeeded" as const,
    topic: "测试资料核对", settings: { mode: "single" as const, generationMode: "template" as const, modelProvider: "qwen" as const,
      model: "qwen-flash", imageModel: "qwen-image-2.1-turbo" as const, extraRequirements: "" },
    document, version: 1, assetIds: [], imageTasks: [], createdAt: now, updatedAt: now }
  await saveImageTextItem(item)
  const read = await call("image-text.get", { ...base, itemId: imageId })
  assert.equal(read.status, 200, JSON.stringify(read.body))
  assert.equal(read.body.data.result.item.version, 1)
  assert.equal(read.body.data.result.item.dataOwnerUserId, undefined, "Public item must not reveal internal billing ownership")
  const changedDoc = { ...document, title: "修改后的图文标题" }
  const updatePayload = { ...base, requestId: "agent_business_edit_0001", itemId: imageId, version: 1, document: changedDoc }
  const update = await call("image-text.update", updatePayload)
  assert.equal(update.status, 200, JSON.stringify(update.body))
  assert.equal(update.body.data.result.item.version, 2)
  assert.equal((await call("image-text.update", updatePayload)).body.data.replayed, true)
  assert.equal((await getImageTextItem(imageId))?.version, 2, "Replay must not edit a second time")
  assert.equal((await call("image-text.get", { ...base, clientId: "agent-business-other", itemId: imageId })).status, 403, "Known item IDs must stay in the stated client")
  assert.equal((await call("image-text.get", { ...base, itemId: imageId }, limited.token)).status, 403)
  const asset = await createArticleMediaAsset({ ownerUserId: user.id, clientId, originalName: "fixture.png",
    buffer: await sharp({ create: { width: 2, height: 2, channels: 3, background: "white" } }).png().toBuffer() })
  const downloadable = (await getImageTextItem(imageId))!
  for (const page of downloadable.document!.pages) {
    page.renderedAssetId = asset.id
    page.renderHash = imageTextPageHash(downloadable.document!, page.id)
  }
  await saveImageTextItem({ ...downloadable, renderedVersion: 2, assetIds: [asset.id] })
  const completedJobId = "background_image_download_fixture"
  await kv.set(`geo:background-jobs:${completedJobId}`, { id: completedJobId, ownerUserId: user.id, clientId, kind: "imageTextGeneration", requestId: item.requestId,
    status: "succeeded", reservation: { amount: 0 }, outputSavedAt: now, createdAt: now, updatedAt: now })
  await kv.set(`geo:background-job-requests:${user.id}:imageTextGeneration:${item.requestId}`, completedJobId)
  const imageDownloadRoute = await import("../src/app/api/agent/v1/image-text/[itemId]/download/route")
  const download = (secret: string, id = imageId, version = "2") => imageDownloadRoute.GET(new NextRequest(`http://localhost/api/agent/v1/image-text/${id}/download?version=${version}`, {
    headers: { Authorization: `Bearer ${secret}` },
  }), { params: Promise.resolve({ itemId: id }) })
  assert.equal((await download(limited.token)).status, 403, "Downloads require article.export")
  assert.equal((await download(token.token, imageId, "1")).status, 409, "Downloads bind to the requested current version")
  const zipResponse = await download(token.token)
  assert.equal(zipResponse.status, 200)
  assert.equal(zipResponse.headers.get("content-type"), "application/zip")
  const archive = await JSZip.loadAsync(await zipResponse.arrayBuffer())
  assert.equal(Object.keys(archive.files).length, document.pages.length + 1)
  assert.match(await archive.file("发布文案.txt")!.async("string"), /修改后的图文标题/)
  const otherClientToken = await createAgentToken({ ownerUserId: user.id, name: "其他客户下载范围", scopes: ["article.export"],
    clientMode: "selected", clientGrants: [{ clientId: "agent-business-other" }], maxTaskCredits: 0, dailyCreditLimit: 0 })
  assert.equal((await download(otherClientToken.token)).status, 403, "Downloads enforce the stored item's client grant")
  const otherContextId = imageTextItemId(user.id, "agent_business_other_team")
  await saveImageTextItem({ ...item, id: otherContextId, teamId: "team_other_context", requestId: "agent_business_other_team" })
  assert.equal((await download(token.token, otherContextId)).status, 403, "Downloads enforce the stored item's team context")
  const imageList = await call("image-text.list", base)
  assert.equal(imageList.status, 200, JSON.stringify(imageList.body))
  assert.equal(imageList.body.data.result.items.some((entry: { id: string }) => entry.id === otherContextId), false, "List must match the same team context as item access")
  const productionRun: ContentProductionRun = { id: "production_fixture_personal", ownerUserId: user.id, clientId, clientName: "虚构业务验收品牌", planId: "plan_fixture", planVersion: 1,
    requestId: "agent_production_fixture_0001", createdByUserId: user.id, articleOwnerUserId: user.id, billingUserId: user.id,
    dateFrom: "2026-11-10", dateTo: "2026-11-10", selectedPlatformKeys: ["zhihu"], modelProvider: "qwen", model: "qwen-flash", status: "succeeded", stage: "fixture",
    requestedPublicationCount: 0, requestedAssetCount: 0, completedCount: 0, passedCount: 0, reviewRequiredCount: 0, failedCount: 0, cancelledCount: 0,
    childBatches: [], items: [], createdAt: now, updatedAt: now }
  await createContentProductionRun(productionRun)
  await createContentProductionRun({ ...productionRun, id: "production_fixture_other_team", teamId: "team_other_context", requestId: "agent_production_fixture_0002" })
  const productionList = await call("publishing.production.list", base)
  assert.equal(productionList.status, 200, JSON.stringify(productionList.body))
  assert.deepEqual(productionList.body.data.result.runs.map((run: { id: string }) => run.id), [productionRun.id])
  const queuedId = imageTextItemId(user.id, "agent_business_cancel_0001")
  await saveImageTextItem({ ...item, id: queuedId, status: "queued", requestId: "agent_business_cancel_0001" })
  const cancelled = await call("image-text.cancel", { ...base, itemId: queuedId, requestId: "agent_business_cancel_call" })
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body))
  assert.equal(cancelled.body.data.result.item.status, "cancelled")

  const mediaBase = { ...base, kind: "news", title: "测试标题", body: "已确认测试定稿", channelIds: ["00000000-0000-4000-8000-000000000001"], confirmed: true }
  assert.deepEqual(estimateAgentAction("media.order.create", parseAgentActionInput("media.order.create", mediaBase)).resources, { credits: 0, news: 1, commercial: 0 })
  assert.deepEqual(estimateAgentAction("media.order.create", parseAgentActionInput("media.order.create", { ...mediaBase, kind: "commercial" })).resources, { credits: 0, news: 0, commercial: 1 })
  assert.throws(() => parseAgentActionInput("media.receipt.record", { ...base, orderId: mediaBase.channelIds[0], rows: [{ itemId: mediaBase.channelIds[0], state: "published" }] }))
  const receipt = await call("media.receipt.record", { ...base, clientId: "agent-business-owner", orderId: mediaBase.channelIds[0],
    rows: [{ itemId: mediaBase.channelIds[0], state: "rejected", note: "隔离测试退稿", verified: true }], dryRun: true }, customerToken.token)
  assert.equal(receipt.status, 403, JSON.stringify(receipt.body))
  assert.match(receipt.body.error.message, /管理员/)
  assert.equal(estimateAgentAction("site.article.generate", { ...base, topic: "测试" }).credits, 5, "Standard premium article keeps its original single charge")
  assert.equal(estimateAgentAction("site.builder.generate", { ...base, version: 0 }).credits, 20)
  assert.equal(estimateAgentAction("site.builder.generate", { ...base, version: 1, field: "intro" }).credits, 5)

  const workflowInput = { ...base, requestId: "agent_workflow_create_0001", maxCredits: 1000, publishMode: "drafts", articleCount: 1, questions: ["测试问题"], models: ["qwen"], modelProvider: "qwen", model: "qwen-flash" }
  assert.equal((await call("workflow.create", { ...workflowInput, dryRun: true }, limited.token)).status, 403, "Workflow must require every business scope")
  const preview = await call("workflow.preview", workflowInput)
  assert.equal(preview.status, 200, JSON.stringify(preview.body))
  assert.ok(preview.body.data.result.preview.estimatedCredits > 0)
  assert.equal((await listWorkflows(user.id, clientId)).length, 0, "Preview must not create a workflow")
  const created = await call("workflow.create", workflowInput)
  assert.equal(created.status, 202, JSON.stringify(created.body))
  const runId = created.body.data.result.run.id
  const taskId = created.body.data.task.taskId
  assert.equal(taskId, `task_geoWorkflow_${runId}`)
  assert.equal(created.body.data.result.run.status, "queued", "Creation must not claim execution completed")
  assert.equal((await call("workflow.create", workflowInput)).body.data.replayed, true)
  assert.equal((await listWorkflows(user.id, clientId)).length, 1)
  const taskRoute = await import("../src/app/api/agent/v1/tasks/[taskId]/route")
  const taskResultRoute = await import("../src/app/api/agent/v1/tasks/[taskId]/result/route")
  const taskCancelRoute = await import("../src/app/api/agent/v1/tasks/[taskId]/cancel/route")
  const taskListRoute = await import("../src/app/api/agent/v1/tasks/route")
  const context = { params: Promise.resolve({ taskId }) }
  const articleRequest = new Request(`http://localhost/api/agent/v1/tasks/${taskId}`, { headers: { Authorization: `Bearer ${articleToken.token}` } })
  assert.equal((await taskRoute.GET(articleRequest, context)).status, 403, "Task status must not bypass workflow scopes")
  assert.equal((await taskResultRoute.GET(articleRequest, context)).status, 403, "Task results must not bypass workflow scopes")
  assert.equal((await taskCancelRoute.POST(articleRequest, context)).status, 403, "Task cancellation must not bypass workflow scopes")
  const filtered = await taskListRoute.GET(new NextRequest(`http://localhost/api/agent/v1/tasks?clientId=${clientId}`, { headers: { Authorization: `Bearer ${articleToken.token}` } }))
  assert.equal((await filtered.json()).data.tasks.some((task: { id: string }) => task.id === taskId), false)
  const allowedResult = await taskResultRoute.GET(new Request(articleRequest.url, { headers: { Authorization: `Bearer ${token.token}` } }), context)
  assert.equal(allowedResult.status, 200)
  const taskData = await allowedResult.json()
  assert.equal(taskData.data.result.id, runId)
  assert.equal(taskData.data.result.clientSnapshot, undefined, "Workflow results omit internal all-module client snapshots")
  assert.equal((await call("workflow.get", { ...base, runId, clientId: "agent-business-other" })).status, 403)
  const pause = await call("workflow.pause", { ...base, runId, requestId: "agent_workflow_pause_0001" })
  assert.equal(pause.status, 200, JSON.stringify(pause.body))
  assert.equal(pause.body.data.result.run.status, "paused")
  const cancel = await call("workflow.cancel", { ...base, runId, requestId: "agent_workflow_cancel_0001" })
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body))
  assert.equal(cancel.body.data.result.run.status, "cancelling", "Cancellation must await child settlement")
  const imported = await call("workflow.create", { ...workflowInput, requestId: "agent_workflow_import_0001", knowledge: { mode: "import", text: "仅用于隔离验收的资料正文" } })
  assert.equal(imported.status, 202, JSON.stringify(imported.body))
  const knowledgeRunId = imported.body.data.result.run.id
  assert.equal((await call("workflow.get", { ...base, runId: knowledgeRunId }, readToken.token)).status, 403)
  const visibleRuns = await call("workflow.list", base, readToken.token)
  assert.equal(visibleRuns.status, 200, JSON.stringify(visibleRuns.body))
  assert.deepEqual(visibleRuns.body.data.result.runs.map((run: { id: string }) => run.id), [runId], "Workflow lists must also enforce optional knowledge scopes")
  const visibleTasks = await taskListRoute.GET(new NextRequest(`http://localhost/api/agent/v1/tasks?clientId=${clientId}`, { headers: { Authorization: `Bearer ${readToken.token}` } }))
  assert.equal((await visibleTasks.json()).data.tasks.some((task: { sourceJobId: string }) => task.sourceJobId === knowledgeRunId), false)
  const oneRunBudget = preview.body.data.result.preview.estimatedCredits as number
  const budgetToken = await createAgentToken({ ownerUserId: user.id, name: "单次工作流预算", scopes: [...AGENT_SCOPE_PRESETS.full],
    clientMode: "selected", clientGrants: [{ clientId }], maxTaskCredits: oneRunBudget, dailyCreditLimit: oneRunBudget })
  const budgetRun = await call("workflow.create", { ...workflowInput, requestId: "agent_workflow_budget_0001" }, budgetToken.token)
  assert.equal(budgetRun.status, 202, JSON.stringify(budgetRun.body))
  const budgetControl = { ...base, runId: budgetRun.body.data.result.run.id }
  assert.equal((await call("workflow.pause", { ...budgetControl, requestId: "agent_budget_pause_0001" }, budgetToken.token)).status, 200)
  const resumed = await call("workflow.resume", { ...budgetControl, requestId: "agent_budget_resume_0001" }, budgetToken.token)
  assert.equal(resumed.status, 200, JSON.stringify(resumed.body))
  assert.equal(resumed.body.data.result.run.status, "queued", "Resume reuses the already admitted Agent budget for this run")
  assert.equal(await getCredits(user.id), beforeCredits, "Queued workflow has not run paid stages")
  const audits = await listAgentAudits(user.id)
  assert.ok(audits.some(audit => audit.action === "workflow.create" && audit.status === "succeeded"))
  assert.deepEqual(audits.find(audit => audit.action === "image-text.run" && audit.metadata?.dryRun)?.metadata?.resources, { credits: 5, news: 0, commercial: 0 })
  assert.ok(audits.some(audit => audit.action === "image-text.get" && audit.status === "denied"))
  console.log("Agent business actions passed: real routes, scope/client isolation, dryRun, costs, idempotency, workflow state and audits; zero network calls.")
} finally {
  globalThis.fetch = originalFetch
  await fs.rm(directory, { recursive: true, force: true })
}
