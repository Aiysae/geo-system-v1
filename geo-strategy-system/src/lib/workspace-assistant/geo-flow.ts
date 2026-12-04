import "server-only"
import { randomUUID } from "node:crypto"
import { createWorkflow, previewWorkflow, updateWorkflow } from "@/lib/geo-workflow/service"
import type { GeoWorkflowInput, GeoWorkflowPreview } from "@/lib/geo-workflow/types"
import { jobPayloadHash } from "@/lib/job-request-idempotency"
import { MODEL_LABELS } from "@/lib/model-labels"
import { isOperationAccessError } from "@/lib/team-access"
import { articlePlatformLabel } from "@/lib/publishing-plan/platform-profiles"
import { geoNumberValue, parseGeoTurn, type GeoChatOptions } from "./geo-language"
import { readGeoHistory } from "./geo-history"
import { readAssistantHistory } from "./history"
import { listGeoPublishTargets, resolveGeoPublishTargets, type GeoPublishTarget } from "./geo-targets"
import { conversationWorkflow, selectWorkflowArticle, workflowStatusText } from "./geo-summary"
import { handleMaterialTurn, isMaterialApproval, isMaterialCancellation, type MaterialFlow } from "./material-flow"
import { getAssistantAttachment } from "./intake"
import { asksForGeoAttachment, hasReviewedGeoMaterials } from "./geo-intake"
import { answer, budgetProblem, replyingToQuote } from "./plans"
import type { AssistantState } from "./store"

type GeoDraft = {
  requestId: string
  options: GeoChatOptions
  shown?: GeoPublishTarget[]
  targets?: GeoPublishTarget[]
  quote?: string
  confirmationMessageId?: string
  importing?: boolean
  materialCredits?: number
  materialImportIds?: string[]
}
export type GeoAssistantState = { draft?: GeoDraft; runId?: string; focus?: boolean; confirmCancel?: string }
const finished = (status: string) => status === "succeeded" || status === "cancelled"

function workflowInput(state: AssistantState, draft: GeoDraft): GeoWorkflowInput {
  const { accountNames, mediaNames, imageText, site, mandate, ...options } = draft.options
  void accountNames; void mediaNames
  const ids = (draft.targets || []).map(t => t.id)
  return {
    clientId: state.scope.clientId, teamId: state.scope.teamId, requestId: draft.requestId, writing: { source: "auto" },
    ...options, maxCredits: options.maxCredits! - (draft.materialCredits || 0) - (draft.importing ? state.material?.importCost || 0 : 0),
    knowledge: { mode: "reuse" },
    ...(mandate?.deadline ? {mandate:{deadline:mandate.deadline, maxRounds:mandate.maxRounds ?? 2, targetMentionPercent:mandate.targetMentionPercent ?? 80},
      goal:options.goal || "提升固定检测问题中的品牌提及率"} : {}),
    ...(options.publishMode === "owned" ? {
      accountIds: ids, platforms: options.platforms || [...new Set(draft.targets?.flatMap(t => t.platform ? [t.platform] : []))],
    } : {}),
    ...(options.publishMode === "news" ? { mediaIds: ids, maxNewsPublishes: options.maxNewsPublishes ?? ids.length } : {}),
    extensions: { imageText, ...(site ? { site: { enabled: true } } : {}) },
    // Native preflight verifies the requested route. Creation consumes a separate, explicit chat approval.
    publishAuthorized: options.publishMode !== "drafts",
  }
}

function describePreview(preview: GeoWorkflowPreview, targets: GeoPublishTarget[], changed: boolean, draft: GeoDraft) {
  const { input } = preview
  const platforms = input.platforms || []
  const n = input.articleCount || 1
  const scope = input.publishMode === "drafts" ? "只存草稿，生成基线报告"
    : (input.publishMode === "owned" ? "自有账号" : "新闻媒体") + "：" + targets.map(t => t.name + (t.detail ? "（" + t.detail + "）" : "")).join("、")
  const items = [
    changed ? "运营计划有更新，请重新核对。" : "本轮 GEO 运营计划",
    ...(draft.materialImportIds?.length ? [`总预算 ${draft.options.maxCredits} 积分，已确认的资料提取占用 ${draft.materialCredits || 0} 积分。后续运营使用包含这批资料的企业知识库。`] : []),
    "预计 " + preview.estimatedCredits + " 积分，预算上限 " + preview.maxCredits + " 积分" + (preview.billing === "premium" && preview.questionWalletCredits ? `（生成检测题使用 ${preview.questionWalletCredits} 普通积分，其余使用 ${preview.estimatedCredits - preview.questionWalletCredits} 品牌高级积分）` : preview.billing === "premium" ? "（品牌高级积分）" : "（普通积分）") + "。",
    "检测 " + input.questionCount + " 个问题，模型 " + input.models?.map(key => MODEL_LABELS[key]).join("、") + "。写作平台为" + platforms.map(articlePlatformLabel).join("、") + "，每个平台 " + n + " 篇，共 " + n * platforms.length + " 篇。",
    "范围：" + scope + "。",
    preview.steps.map(s => s.label + (s.estimatedCredits ? "（" + s.estimatedCredits + "）" : "")).join(" → "),
  ]
  if (input.goal) items.push("运营目标：" + input.goal)
  if (input.mandate) items.push(`本次授权覆盖最多 ${input.mandate.maxRounds} 轮，以上费用为首轮估算，总预算 ${input.maxCredits} 积分。提及率目标 ${input.mandate.targetMentionPercent}%，截至 ${new Date(input.mandate.deadline).toLocaleString("zh-CN", {timeZone:"Asia/Shanghai"})}（北京时间）。后续可在相同账号上根据复测和资料补稿发布，也可继续观察或结束。`)
  if (input.writing?.topics?.length) items.push("写作选题：" + input.writing.topics.join("、"))
  if (preview.writingTasks?.length) items.push("已有选题将直接用于创作，跳过本轮关键词策略生成。")
  if (input.publishMode === "news") items.push("本次提交 " + preview.newsPublishes + " 个栏目，新闻次数上限 " + input.maxNewsPublishes + "。")
  if (input.publishMode !== "drafts") {
    items.push((input.dateFrom ? "自 " + input.dateFrom + "（北京时间）起发布，" : "") +
      (input.retestDelayHours ? "收到发布回执 " + input.retestDelayHours + " 小时后复测。" : "收到发布回执后立即复测。"))
  }
  items.push(preview.canStart
    ? input.publishMode === "drafts" ? "回复“开始”执行，或直接告诉我要调整的内容。" : "回复“确认发布”授权上述发布范围并启动。"
    : "暂未启动：" + preview.warnings.join("；") + "。调整后可以重新预检。")
  return items.join("\n")
}

async function preflight(state: AssistantState, draft: GeoDraft, confirm?: "confirm" | "confirmPublish") {
  const options = draft.options
  if (options.mandate && !options.mandate.deadline) return answer(state, "请告诉我托管截止日期，格式为“截止 YYYY-MM-DD”。也可以指定“最多 3 轮，提及率目标 80%”。")
  const material = draft.importing ? state.material : undefined
  if (draft.importing && material?.phase !== "quote") {
    return answer(state, material?.phase === "source" ? "请附上本轮要使用的文件，或在对话里粘贴资料正文。" : "请先完成本轮资料的提取和入库审核。")
  }
  if (!options.publishMode || options.maxCredits === undefined) {
    const missing = [options.maxCredits === undefined && (material ? "包含资料提取费用的积分上限" : "积分上限"), !options.publishMode && "发布范围（只存草稿、发布到自有账号或提交新闻媒体）"].filter(Boolean)
    return answer(state, (material ? `资料已收到，预计提取 ${material.importCost} 积分。` : "") + "请告诉我本轮的" + missing.join("和") + "。")
  }
  if (material?.attachmentId) material.importCost = (await getAssistantAttachment(state.scope, material.attachmentId)).estimatedCredits
  const pendingCredits = material?.importCost || 0
  const materialCredits = (draft.materialCredits || 0) + pendingCredits
  if (materialCredits > options.maxCredits) {
    delete draft.quote
    return answer(state, `本轮资料提取共需 ${materialCredits} 积分，超过总预算 ${options.maxCredits} 积分。请调整总预算或取消。`)
  }
  if (options.publishMode === "drafts" && options.retestDelayHours !== undefined) {
    return answer(state, "只存草稿会生成基线报告。要安排发布后复测，请告诉我使用自有账号还是新闻媒体，或回复“只存草稿”取消复测安排。")
  }
  if (options.publishMode !== "drafts") {
    let catalog: GeoPublishTarget[]
    try { catalog = await listGeoPublishTargets(state.scope, options.publishMode) }
    catch (error) {
      if (isOperationAccessError(error)) throw error
      delete draft.quote
      return answer(state, (error instanceof Error ? error.message : "发布目录暂未就绪。") + " 可以调整发布范围，或稍后回复“重新预检”。")
    }
    const terms = draft.targets?.map(t => t.id) || (options.publishMode === "owned" ? options.accountNames : options.mediaNames) || []
    const choice = resolveGeoPublishTargets(terms, catalog, draft.shown)
    if (!choice.ok) {
      delete draft.quote
      delete draft.targets
      draft.shown = choice.options
      return answer(state, choice.text)
    }
    draft.targets = choice.targets
    delete draft.shown
  }
  const input = workflowInput(state, draft)
  if (draft.materialImportIds?.length && !await hasReviewedGeoMaterials(state.scope, draft.materialImportIds)) {
    delete draft.quote
    return answer(state, "本轮确认的资料已无可用入库条目。请取消本轮，再用有效资料创建运营计划。")
  }
  let preview: GeoWorkflowPreview
  try { preview = await previewWorkflow(state.scope.userId, input) }
  catch (error) {
    if (isOperationAccessError(error)) throw error
    delete draft.quote
    return answer(state, "运营预检尚未通过：" + (error instanceof Error ? error.message : "请稍后重试") + "。可以调整设置，或回复“重新预检”。")
  }
  if (preview.canStart) {
    const contentCredits = preview.billing === "premium"
      ? preview.estimatedCredits - (preview.questionWalletCredits || 0)
      : preview.estimatedCredits
    const balance = material ? await budgetProblem(state.scope, material.importCost, "knowledgeImport", contentCredits)
      : await budgetProblem(state.scope, contentCredits)
    if (balance) preview = { ...preview, canStart: false, warnings: [...preview.warnings, balance] }
  }
  const quote = jobPayloadHash({ preview, targets: draft.targets, attachment: material?.attachmentId, materialCredits })
  const previous = draft.quote
  const confirmsPreview = replyingToQuote(state, draft.confirmationMessageId)
  draft.quote = preview.canStart ? quote : undefined
  if (material) {
    if (confirm === "confirm" && confirmsPreview && previous === quote && preview.canStart) {
      await handleMaterialTurn(state, "开始", undefined, false)
      // The native import can change its price between preflight and admission.
      if (state.material?.phase === "quote" && state.material.importCost !== pendingCredits) {
        delete draft.quote
        await preflight(state, draft)
      }
      return
    }
    const earlier = draft.materialCredits ? `，此前资料占用 ${draft.materialCredits} 积分` : ""
    answer(state, `本轮总预算 ${options.maxCredits} 积分${earlier}。本批资料提取预计 ${material.importCost} 积分，后续运营预计 ${preview.estimatedCredits} 积分，合计预计 ${materialCredits + preview.estimatedCredits} 积分。\n` +
      (preview.canStart ? "回复“开始提取”核对资料。入库后会再发运营计划供你确认。" : preview.warnings.join("；") + "。可调整计划后重新预检。"))
    draft.confirmationMessageId = state.messages.at(-1)!.id
    material.confirmationMessageId = draft.confirmationMessageId
    return
  }
  if (!confirmsPreview || previous !== quote || !preview.canStart || confirm !== (options.publishMode === "drafts" ? "confirm" : "confirmPublish")) {
    answer(state, describePreview(preview, draft.targets || [], Boolean(previous && previous !== quote), draft))
    draft.confirmationMessageId = state.messages.at(-1)!.id
    return
  }
  const { run } = await createWorkflow(state.scope.userId, input)
  state.geo = { runId: run.id, focus: true }
  state.status = "idle"
  answer(state, run.mandate ? "已接手这项客户委托。可以随时问进度，或打开托管记录接手稿件。" : "已启动本轮 GEO 运营。可以随时问进度、暂停或继续；成果会显示在下方。", { geoRunId: run.id })
}

function mergeOptions(draft: GeoDraft, patch: GeoChatOptions) {
  const routeChanged = patch.publishMode && patch.publishMode !== draft.options.publishMode
  if (routeChanged || patch.accountNames || patch.mediaNames) {
    delete draft.targets
    if (routeChanged) delete draft.shown
    delete draft.options.accountNames
    delete draft.options.mediaNames
  }
  if (patch.publishMode === "drafts" && patch.retestDelayHours === undefined) delete draft.options.retestDelayHours
  const mandate = patch.mandate && { ...draft.options.mandate, ...patch.mandate }
  Object.assign(draft.options, patch, mandate ? { mandate } : {})
  delete draft.quote
}

export async function finishGeoMaterial(state: AssistantState, flow: MaterialFlow, outcome: "committed" | "empty" | "cancelled") {
  const geo = state.geo
  const draft = geo?.draft
  if (!geo || !draft?.importing) return
  delete draft.importing
  delete draft.quote
  if (outcome !== "committed" || !flow.importId) {
    delete geo.draft
    answer(state, outcome === "cancelled" ? "本轮 GEO 运营计划已撤回。" : "本批没有已确认入库的新资料，本轮 GEO 运营已停止。")
    return
  }
  if (!draft.materialImportIds?.includes(flow.importId)) {
    (draft.materialImportIds ||= []).push(flow.importId)
    draft.materialCredits = (draft.materialCredits || 0) + flow.importCost
  }
  state.status = "waiting"
  try { await preflight(state, draft) }
  catch (error) {
    // The import is committed independently of this preview.
    answer(state, "资料已入库。运营预检遇到问题：" + (error instanceof Error ? error.message : "读取预检结果失败") + "。可以回复“重新预检”。")
  }
}

export async function handleGeoTurn(state: AssistantState, text: string, batch: string | undefined, stale: boolean): Promise<boolean> {
  const context = state.geo
  let draft = context?.draft
  const active = Boolean(context?.focus && (!state.material || draft?.importing) && (!state.work || state.status === "idle"))
  if (!batch) {
    const history = await readAssistantHistory(state.scope, text)
    if (history) {
      state.lastHistoryTopic = history.weakQuestion
      answer(state, history.text, history.links?.length ? { links: history.links } : undefined)
      return true
    }
    const referenced = await readGeoHistory(state, text, active)
    if (referenced !== null) {
      answer(state, referenced.text, referenced.links?.length ? { links: referenced.links } : undefined)
      return true
    }
    if (/(?:上(?:一)?轮|上次|前一轮)/u.test(text) && /(?:暂停|停止|取消|终止|继续|恢复|重试)/u.test(text) && /运营|GEO/iu.test(text)) {
      answer(state, "流程控制需要指定当前运营任务。可以先问上一轮的状态和结果。")
      return true
    }
  }
  const awaitingBudget = draft && draft.options.maxCredits === undefined && !draft.shown && /^[零一二两三四五六七八九十百千万\d]+$/u.test(text)
  const parsed = draft && /^(?:重新|再次)?预检[。！!]?$/u.test(text) ? { kind: "status" as const }
    : parseGeoTurn(awaitingBudget ? "预算 " + text + " 积分" : text, active, Boolean(draft))
  const replacingAttachment = batch && active && draft && parsed?.kind !== "configure" && parsed?.kind !== "help"
  const intent = replacingAttachment ? { kind: "configure" as const, patch: {}, newRun: false } : parsed
  if (draft?.importing) {
    const flow = state.material
    if (!flow) {
      delete context!.draft
      state.status = "idle"
      answer(state, "上次资料缺少本轮的入库结果。请重新发起，并附上要用于运营的资料。")
      return true
    }
    if (stale) { answer(state, "本轮资料或预算已更新，请查看最新消息后再回复。"); return true }
    if (!batch && intent?.kind === "pause") {
      answer(state, flow.phase === "extract" ? "GEO 运营尚未启动，已确认的资料提取仍会返回。入库后会再请你确认运营计划。" : "已保留本轮计划，等待你继续核对资料。")
      return true
    }
    const cancelMaterial = !batch && (intent?.kind === "cancel" || intent?.kind === "confirmCancel" || isMaterialCancellation(text))
    if (flow.phase === "extract") {
      if (cancelMaterial) {
        delete context!.draft
        answer(state, "本轮 GEO 运营计划已撤回，已确认的资料提取仍会在对话里返回。")
      } else answer(state, state.progress || "正在等待本轮资料提取结果。")
      return true
    }
    if (cancelMaterial) { await handleMaterialTurn(state, "取消", undefined, false); return true }
    if (flow.phase !== "quote" && flow.phase !== "source") {
      if (batch) answer(state, "请先核对或取消当前这批资料，再发送其他文件。")
      else {
        await handleMaterialTurn(state, text, undefined, false)
        if (state.material?.phase === "quote") await preflight(state, draft)
      }
      return true
    }
    if (!batch && isMaterialApproval(text)) { await preflight(state, draft, "confirm"); return true }
    if (!batch && !draft.shown && !intent) { await preflight(state, draft); return true }
  }
  if (context?.confirmCancel && active && /^(?:保留任务|继续保留|不要取消|先不取消|不取消)[。！!]?$/u.test(text)) {
    delete context.confirmCancel
    answer(state, "已保留原任务。")
    return true
  }
  const article = !batch && context?.runId && (active || /GEO|运营/iu.test(text)) &&
    /^(?:请|帮我)?(?:查看|看看|读一下|展开|显示|打开)(?:本轮|这轮)?(?:GEO|运营)?(?:第\s*([\d一二两三四五六七八九十]+)\s*篇)?(?:运营)?(?:文章|稿件|稿子|正文)[。！!]?$/iu.exec(text)
  if (!intent && !article && !(draft?.shown && active && !batch)) return false
  if (state.status === "running" || (state.material && !draft?.importing)) {
    if (intent?.kind === "configure" && intent.newRun) {
      answer(state, "请先完成或取消当前资料或创作任务，再启动 GEO 运营。")
      return true
    }
    // An explicitly addressed run can still be read or paused while a separate writing job finishes.
    if (!context?.runId || !/GEO|运营/iu.test(text) || batch) return false
  }
  if (stale && intent?.kind !== "status") {
    answer(state, "对话中的运营计划已更新，请按最新一条消息继续。")
    return true
  }
  if (article && context?.runId) {
    answer(state, await selectWorkflowArticle(state, await conversationWorkflow(state.scope, context.runId), geoNumberValue(article[1] || "1")))
    return true
  }
  if (draft?.shown && !batch && (intent?.kind === "help" || !intent)) {
    const terms = text.trim().replace(/^(?:请选择|选择|选用|选|就用|就选|使用)/u, "").split(/[、，,]/u).map(t => t.trim()).filter(Boolean)
    if (draft.options.publishMode === "owned") draft.options.accountNames = terms
    else draft.options.mediaNames = terms
    await preflight(state, draft)
    return true
  }
  if (intent?.kind === "help") { answer(state, intent.text); return true }
  if (intent?.kind === "configure") {
    if (intent.patch.mandate && !draft?.options.mandate && !/(?:GEO\s*托管|客户托管)/iu.test(text)) {
      answer(state, "跨轮设置适用于客户托管。可以说“开始 GEO 托管”，再指定截止日期、账号和预算。")
      return true
    }
    if (!draft) {
      if (!intent.newRun) return false
      if (context?.runId && !finished((await conversationWorkflow(state.scope, context.runId)).status)) {
        answer(state, "已有一轮 GEO 运营正在进行。可以查询进度、暂停或取消，再创建下一轮。")
        return true
      }
      if (state.work && state.status === "waiting") { answer(state, "当前还有待确认的创作计划。请先完成或取消该计划。"); return true }
      draft = { options: {}, requestId: randomUUID() }
    }
    state.geo = { ...context, focus: true, draft, confirmCancel: undefined }
    delete state.work
    delete state.clarifyArticle
    delete state.progress
    state.status = "waiting"
    mergeOptions(draft, intent.patch)
    if (batch || (!draft.importing && asksForGeoAttachment(text))) {
      draft.importing = true
      await handleMaterialTurn(state, "导入这份资料", batch, false)
      if (batch) await preflight(state, draft)
    } else await preflight(state, draft)
    return true
  }
  if (batch) return false
  if (!intent) return false
  if (draft) {
    if (intent.kind === "cancel" || intent.kind === "confirmCancel") {
      delete context!.draft
      state.status = "idle"
      answer(state, "已撤回待确认的 GEO 运营计划。")
    } else if (intent.kind === "status" || intent.kind === "confirm" || intent.kind === "confirmPublish" || intent.kind === "resume") {
      await preflight(state, draft, intent.kind === "confirm" || intent.kind === "confirmPublish" ? intent.kind : undefined)
    } else answer(state, "本轮仍在预览阶段。可以调整预算、发布范围或取消计划。")
    return true
  }
  if (!context?.runId) {
    if (intent.kind === "status" || intent.kind === "cancel" || intent.kind === "pause" || intent.kind === "resume") answer(state, "当前对话还没有关联的 GEO 运营任务。")
    else return false
    return true
  }
  const run = await conversationWorkflow(state.scope, context.runId)
  context.focus = true
  switch (intent.kind) {
    case "status":
      answer(state, workflowStatusText(run))
      break
    case "cancel":
      if (finished(run.status) || run.status === "cancelling") answer(state, run.stage)
      else {
        context.confirmCancel = run.id
        answer(state, "取消将停止后续步骤，已完成的步骤和发布回执保留。回复“确认取消”停止本轮运营，或回复“保留任务”。")
      }
      break
    case "confirmCancel":
      if (context.confirmCancel !== run.id) answer(state, "请先说明要取消本轮 GEO 运营，再确认。")
      else {
        const changed = await updateWorkflow(state.scope.userId, run.id, "cancel")
        delete context.confirmCancel
        answer(state, changed.stage)
      }
      break
    case "pause":
    case "resume": {
      delete context.confirmCancel
      if (finished(run.status) || run.status === "cancelling" || (intent.kind === "pause" ? run.status === "paused" : !["paused", "blocked", "failed", "waiting"].includes(run.status))) answer(state, run.stage)
      else answer(state, (await updateWorkflow(state.scope.userId, run.id, intent.kind)).stage)
      break
    }
    default:
      answer(state, "本轮已启动，可以问“运营进度”或“查看第一篇稿件”。")
  }
  return true
}
