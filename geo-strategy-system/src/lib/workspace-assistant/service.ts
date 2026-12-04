import "server-only"
import { createHash, randomUUID } from "node:crypto"
import { stageAssistantText } from "./intake"
import { handleMaterialTurn, isPastedSourceReply } from "./material-flow"
import { handleGeoTurn } from "./geo-flow"
import { parseGeoTurn } from "./geo-language"
import { conversationWorkflow, summarizeWorkflow } from "./geo-summary"
import { normalizeAudiencePersonas } from "@/lib/audience-personas"
import { isOperationAccessError, requireOperationAccess } from "@/lib/team-access"
import { getWorkspaceClientSections } from "@/lib/workspace-store"
import type { Client } from "@/types"
import { assistantScope } from "./access"
import { loadConversationArticle } from "./article-source"
import { assistantInquiry, chooseAssistantPersona, parseAssistantMessage, resolveAssistantPersona } from "./language"
import { answer, makeWork, preview, remainingCost, replyingToQuote, startWriting } from "./plans"
import { scheduleAssistant } from "./runner"
import { handleWorkspaceRequest, readSavedModuleResult } from "./workspace-request"
import { handleCatalogTurn, refreshCatalogTasks } from "./catalog-flow"
import { isCatalogSpecific } from "./catalog-language"
import { directoryScope, handleDirectoryTurn } from "./client-directory"
import { readClientPortal, sendClientPortal } from "./client-portal"
import { handleKnowledgeRecords } from "./knowledge-records"
import { handleTaskCenterTurn } from "./task-center"
import { handleWorkspaceUtilities } from "./workspace-utilities"
import { describeCapabilities } from "./capabilities"
import { handleNativeTurn, hasActiveNativeTasks, refreshNativeTasks } from "./native-actions"
import {
  conversationId, emptyConversation, loadConversation, saveConversation, withConversation,
  type AssistantScope, type AssistantState,
} from "./store"
import type { AssistantConversation } from "./types"

async function view(state: AssistantState): Promise<AssistantConversation> {
  const { messages, outputs, status, progress } = state
  const conversation = { messages, outputs, status, progress, nativeRunning: hasActiveNativeTasks(state) || !!state.catalog?.tasks?.some(task => !task.delivered) }
  if (state.geo?.runId) {
    try {
      const workflow = summarizeWorkflow(await conversationWorkflow(state.scope, state.geo.runId))
      return { ...conversation, workflow }
    } catch (error) {
      // A revoked GEO module must not block the user's still-authorized article conversation.
      if (!isOperationAccessError(error)) throw error
    }
  }
  return conversation
}
export async function readAssistant(scope: AssistantScope) {
  if (scope.readScope?.startsWith("client-portal:")) return readClientPortal(scope)
  const id = conversationId(scope)
  let state = await loadConversation(id) || emptyConversation(scope)
  if (hasActiveNativeTasks(state) || state.catalog?.tasks?.some(task => !task.delivered)) {
    state = await withConversation(id, async () => {
      const current = await loadConversation(id) || emptyConversation(scope)
      const nativeUpdated = await refreshNativeTasks(current)
      const catalogUpdated = await refreshCatalogTasks(current)
      if (nativeUpdated || catalogUpdated) await saveConversation(id, current)
      return current
    })
  }
  if (state.status === "running" && Date.now() - (state.savedAt || 0) > 30000) await scheduleAssistant(id)
  return view(state)
}
async function currentPersonas(scope: AssistantScope) {
  const snapshot = await getWorkspaceClientSections(scope.ownerId, scope.clientId, ["knowledgeBase"])
  if (!snapshot) throw new Error("企业资料已不存在")
  const kb = snapshot.sections.knowledgeBase?.knowledgeBase as Client["knowledgeBase"]
  return normalizeAudiencePersonas(kb?.audiencePersonas)
}
function currentArticleContext(state: AssistantState) {
  const work = state.status === "waiting" && !state.focusedWorkflowArticles ? state.work : undefined
  const lastReference = work?.steps.findLast(step => step.kind !== "article" && step.ordinal > 0)
  const articles = work?.articleIds.length ? work.articleIds : state.latestArticles
  const existing = state.selectedArticleId ? articles.indexOf(state.selectedArticleId) + 1 : 0
  return { articleCount: work?.plan.articleCount || work?.articleIds.length || state.latestArticles.length,
    selectedArticle: lastReference?.ordinal || (!work?.plan.articleCount && existing) || undefined,
    userId: state.scope.userId }
}
function answerInquiry(state: AssistantState, inquiry: NonNullable<ReturnType<typeof assistantInquiry>>) {
  if (inquiry.kind === "help") return answer(state, inquiry.text)
  if (inquiry.plan) {
    const estimate = makeWork(inquiry.plan, state.latestArticles).estimate
    return answer(state, `按当前价格，预计需要 ${estimate} 积分。`)
  }
  const native = state.native?.pending
  if (native && replyingToQuote(state, native.replyId))
    return answer(state, `刚才这项工作预计 ${native.credits} 积分。`)
  const catalog = state.catalog?.pending
  if (catalog?.price && replyingToQuote(state, catalog.replyId)) return answer(state, catalog.price.summary + `。预计 ${catalog.price.credits} 积分。`)
  if (state.geo?.focus && state.geo.draft?.quote) {
    const last = state.messages.findLast(message => message.role === "assistant")
    const quoted = last?.text.split("\n").find(line => /预计\s*\d+\s*积分/u.test(line))
    if (quoted) return answer(state, quoted)
  }
  if (state.material?.phase === "quote") {
    const material = state.material
    return answer(state, `这批资料预计 ${material.importCost} 积分${material.writingCost ? "，后续写作预计 " + material.writingCost + " 积分" : ""}。`)
  }
  if (state.work) return answer(state, `当前创作计划的剩余步骤预计 ${remainingCost(state.work)} 积分。`)
  return answer(state, "你想查哪项工作的费用？可以说“写两篇文章要多少积分”。")
}
async function handleTurn(state: AssistantState, text: string, stale: boolean, topic?: string) {
  const work = state.work
  if (state.status === "running") {
    const cancel = /^(?:取消(?:本次|这次)?(?:计划|任务|创作)?|算了|别做了)[吧。！!]?$/u.test(text)
    const pause = /^(?:暂停(?:一下|任务|创作)?|停止(?:任务|创作)?|先停一下)[吧。！!]?$/u.test(text)
      || /(?:后面|后续|剩下|接下来).{0,15}(?:先停|先别|停下|停止|取消|不用做)|(?:先停|先别做|暂停|停止|取消).{0,8}(?:后面|后续|剩下)/u.test(text)
    if (work && (pause || cancel)) {
      if (stale) return answer(state, "任务进度已更新，请查看最新步骤后再决定是否暂停。")
      const submitted = work.activeRequestId === work.steps[work.cursor]?.requestId || Boolean(work.steps[work.cursor]?.jobId)
      if (cancel) {
        if (submitted) work.steps.splice(work.cursor + 1)
        else { delete state.work; delete state.progress; state.status = "idle" }
        return answer(state, "已取消未提交的创作步骤，已有的草稿保留。" + (submitted ? "当前步骤的结果会继续返回。" : ""))
      }
      work.pauseRequested = true
      if (submitted)
        return answer(state, "已暂停后续步骤。当前提交的步骤完成后会在这里返回，已完成的草稿会保留。")
      state.status = "waiting"
      delete state.progress
      return answer(state, "已暂停，完成的草稿都已保留。回复“继续”可以查看剩余步骤。")
    }
    answer(state, "当前正在" + (state.progress || "等待后台处理") + "。如果要追加创作，请在这次任务结束后告诉我。")
    return
  }
  if (work && state.status === "waiting" && !work.missingPersona && !work.options
      && (/^(?:查看|看看|重新查看|重看)(?:待办|创作|写作)?计划[。！!]?$/u.test(text)
        || work.pauseRequested && /^(?:继续|恢复)(?:吧|运行|执行|创作)?[。！!]?$/u.test(text))) {
    return preview(state, work)
  }
  if (state.status === "failed" && work && /^(?:请|帮我)?(?:重新尝试|再试一次|重试|继续)(?:失败的?(?:那)?(?:一)?步|执行|任务|一下)?[！!。]?$/u.test(text)) {
    if (work.retryWithNewRequest) {
      work.steps[work.cursor].requestId = randomUUID()
      delete work.steps[work.cursor].jobId
      delete work.retryWithNewRequest
    }
    work.estimate = remainingCost(work)
    state.status = "waiting"
    delete state.progress
    return preview(state, work)
  }
  if (state.status === "waiting" && work && (work.options || work.missingPersona)) {
    if (work.missingPersona && /^按(?:这|该)个?称呼写[。！!]?$/u.test(text)) return preview(state, work)
    const options = work.options || (await currentPersonas(state.scope)).filter(item => item.status === "confirmed")
    const chosen = work.options
      ? chooseAssistantPersona(text, options)
      : options.filter(item => item.name === text).length === 1 ? options.find(item => item.name === text) : undefined
    if (chosen) {
      work.personaId = chosen.id
      work.plan.audience = chosen.name
      return preview(state, work)
    }
  }
  const ordinalReply = text.match(/^(?:就|选|用)?(?:第)?([零一二两三四五六七八九十0-9]+)(?:篇|份|个)?(?:吧)?[！!。]?$/)
  const currentSources = state.status === "waiting" && !state.focusedWorkflowArticles && work?.articleIds.length ? work.articleIds : state.latestArticles
  let sources = currentSources
  let instruction = state.clarifyArticle && ordinalReply
    ? `把第${ordinalReply[1]}篇${state.clarifyArticle === "shorten" ? "改短" : "做成图文"}`
    : text
  const context = currentArticleContext(state)
  const action = /改短|精简|缩短|压缩/u.test(text) ? "shorten" : /(?:做成|转成|转为|变成)图文/u.test(text) ? "imageText" : undefined
  const named = /(?:把|将|缩短|改短|精简)\s*《([^》]+)》|《([^》]+)》(?:这篇|那篇|的?(?:开头|结尾|标题))?(?:做成|转成|改短|精简|缩短)/u.exec(text)
  const wantedTitle = named?.[1] || named?.[2]
  const history = /(?:上周|昨天|上个月|上一批|上次|之前).{0,30}(?:那篇|那一篇|稿件|稿子|文章)|(?:那篇|那一篇).{0,8}(?:上周|昨天|上个月|上一批)/u.test(text)
  if (action && (wantedTitle || history) && !/(?:要不要|可以吗|能否|会不会|假如|如果|[？?])/u.test(text)) {
    const articles = state.outputs.filter(output => output.kind === "article").slice().reverse()
    const matches = wantedTitle ? articles.filter(output => output.title === wantedTitle) : []
    if (matches.length !== 1) {
      const choices = (matches.length ? matches : articles).slice(0, 20)
      if (!choices.length) return answer(state, "当前对话里还没有可以核对的历史稿件。请提供文章原文。")
      state.articleChoices = choices.map(output => output.id)
      state.clarifyArticle = action
      delete state.appendClarifiedArticle
      const labels = choices.map((output, i) => `第 ${i + 1} 篇《${output.title}》`)
      return answer(state, "请按标题确认要处理的历史稿件，回复下面的序号即可。\n" + labels.join("、"))
    }
    sources = [matches[0].id]
    instruction = text.replace("《" + wantedTitle + "》", "第1篇")
  } else if (state.clarifyArticle && ordinalReply && state.articleChoices) {
    sources = state.articleChoices
  } else if (action && !work && state.selectedArticleId && !currentSources.includes(state.selectedArticleId)
      && /这篇|那篇|该篇|把它|将它/u.test(text) && state.outputs.some(output => output.id === state.selectedArticleId)) {
    sources = [state.selectedArticleId]
  }
  if (sources !== currentSources) {
    context.articleCount = sources.length
    context.selectedArticle = undefined
  }
  const append = !state.focusedWorkflowArticles && sources === currentSources && state.status === "waiting" && work && !work.missingPersona && !work.options && !work.cursor
    && (state.appendClarifiedArticle && ordinalReply || /也(?:给|做|转|改|缩|精简)|(?:再|还要|追加|加上)(?:把|将|给|做|转|改)|另(?:外)?一篇也/u.test(text)
      || work.plan.articleCount > 0 && /(?:第.{1,3}篇|首篇|末篇|后者|前者|那篇|这篇)/u.test(instruction))
  const intent = await parseAssistantMessage(instruction, context)
  if (intent.kind === "status") {
    answer(state, state.status === "waiting" ? "正在等你回复上一条消息。" : state.progress || (state.outputs.length ? "之前完成的草稿都在这段对话里。" : "当前还没有创作任务。"))
    return
  }
  if (intent.kind === "cancel") {
    delete state.work
    delete state.clarifyArticle
    delete state.articleChoices
    delete state.appendClarifiedArticle
    delete state.progress
    state.status = "idle"
    answer(state, "好的，已结束待办指令，已有草稿保留。")
    return
  }
  if (intent.kind === "confirm") {
    if (state.status !== "waiting" || !work) return answer(state, "当前没有待确认的创作计划。")
    if (work.options || work.missingPersona) return answer(state, "请先回复目标客群，再确认本次创作。")
    if (stale || !replyingToQuote(state, work.confirmationMessageId)) {
      if (!stale && /^(?:好[的啊]?|可以)[。！!]?$/u.test(text)) return answer(state, "好的。待办创作计划已保留，需要时可以说“查看创作计划”。")
      return preview(state, work)
    }
    await startWriting(state, work)
    return
  }
  if (intent.kind !== "plan") {
    if (intent.kind === "help" && /第几篇/.test(intent.text) && context.articleCount) {
      if (/精简|缩短|改短|压缩|太长/.test(instruction)) state.clarifyArticle = "shorten"
      else if (/图文|图卡/.test(instruction)) state.clarifyArticle = "imageText"
      state.articleChoices = sources === currentSources ? undefined : sources
      state.appendClarifiedArticle = Boolean(append)
      const titles = sources.map((id, i) => {
        const item = state.outputs.find(output => output.id === id)
        return item ? `第 ${i + 1} 篇《${item.title}》` : ""
      }).filter(Boolean)
      if (!work?.plan.articleCount && titles.length) return answer(state, intent.text + "\n" + titles.join("、"))
    }
    if (intent.kind === "price") return answerInquiry(state, intent)
    if (intent.kind === "help" && !state.clarifyArticle && !isCatalogSpecific(instruction)
      && await handleCatalogTurn(state, instruction, undefined)) return
    return answer(state, intent.kind === "help" ? intent.text : "请描述想做的内容。")
  }
  delete state.clarifyArticle
  delete state.articleChoices
  delete state.appendClarifiedArticle
  await assistantScope(state.scope.userId, state.scope.clientId, state.scope.teamId, true)
  if (topic && intent.plan.articleCount) intent.plan.topic = topic
  const next = makeWork(intent.plan, sources)
  const appendTo = append && work && !intent.plan.articleCount && !intent.plan.topic && !intent.plan.audience && next.steps.every(step => step.ordinal > 0) ? work : undefined
  const generatedCount = next.plan.articleCount || appendTo?.plan.articleCount
  for (const step of next.steps) {
    if (step.kind !== "article" && step.ordinal > (generatedCount || next.articleIds.length)) {
      return answer(state, `这组稿件里没有第 ${step.ordinal} 篇，请告诉我要处理哪一篇。`)
    }
    if (!generatedCount && step.kind !== "article" && step.ordinal > 0) {
      const sourceId = sources[step.ordinal - 1]
      if (sourceId?.startsWith("batch:") || sourceId?.startsWith("unavailable:")) {
        const access = await requireOperationAccess({ ...state.scope, module: "article", action: "view" })
        try {
          await loadConversationArticle(state, access, sourceId, step.ordinal)
        } catch (error) { return answer(state, error instanceof Error ? error.message : "读取运营原稿失败，请重新查看该稿件。") }
      }
    }
  }
  if (appendTo) {
    for (const step of next.steps) {
      if (!appendTo.steps.some(existing => existing.kind === step.kind && existing.ordinal === step.ordinal && existing.part === step.part))
        appendTo.steps.push(step)
    }
    return preview(state, appendTo)
  }
  if (!next.steps.length) return answer(state, "你想写文章、制作图文，还是缩短已有文章？")
  delete state.progress
  state.work = next
  delete state.focusedWorkflowArticles
  state.status = "waiting"
  const persona = resolveAssistantPersona(next.plan.audience, await currentPersonas(state.scope))
  if (persona.kind === "choose") { next.options = persona.options; return answer(state, persona.text) }
  if (persona.kind === "missing") { next.missingPersona = true; return answer(state, persona.text) }
  if (persona.kind === "resolved") { next.personaId = persona.id; next.plan.audience = persona.name }
  preview(state, next)
}

function splitMaterial(text: string) {
  const marker = /(?:^|[\n。；;]\s*)(?:资料如下|资料正文|材料正文|资料内容|粘贴资料)\s*[：:]\s*/u.exec(text)
  if (!marker) return { instruction: text, body: "" }
  return { instruction: text.slice(0, marker.index).trim(), body: text.slice(marker.index + marker[0].length).trim() }
}

async function dispatchTurn(state: AssistantState, instruction: string, batch: string | undefined, stale: boolean, replyTo?: string) {
  if (batch?.startsWith("asset_")) {
    const { handleBusinessAttachment } = await import("./business-attachments")
    await handleBusinessAttachment(state, batch, instruction)
    return
  }
  if (!batch) {
    if (state.scope.clientId && /GEO\s*托管|客户托管/iu.test(instruction)) {
      const intent = parseGeoTurn(instruction)
      if (intent?.kind === "configure" && intent.newRun && intent.patch.mandate && await handleGeoTurn(state, instruction, undefined, stale)) return
    }
    if (await handleDirectoryTurn(state, instruction, replyTo) || describeCapabilities(state, instruction)
      || await handleWorkspaceUtilities(state, instruction, replyTo)) return
    if (!state.scope.clientId) {
      answer(state, "先告诉我要操作哪家企业。可以说“查看客户列表”、“切换到某某企业”，也可以说“新建客户”并告诉我名称。")
      return
    }
    if (await handleKnowledgeRecords(state, instruction, replyTo) || await handleTaskCenterTurn(state, instruction, replyTo) || await handleCatalogTurn(state, instruction, replyTo, true)) return
    if (await readSavedModuleResult(state, instruction)) return
    if (isCatalogSpecific(instruction) && await handleCatalogTurn(state, instruction, replyTo)) return
    const handled = await handleWorkspaceRequest(state, instruction, (command, topic) => handleTurn(state, command, stale, topic))
      || await handleNativeTurn(state, instruction, replyTo)
    if (handled) return
  }
  if (await handleGeoTurn(state, instruction, batch, stale)) return
  if (state.status === "running" || !await handleMaterialTurn(state, instruction, batch, stale)) {
    await handleTurn(state, instruction, stale)
  }
  if (state.geo && !state.geo.draft?.importing && (state.work || state.material)) {
    state.geo.focus = false
    delete state.geo.draft
    delete state.geo.confirmCancel
  }
}

export async function sendAssistantMessage(scope: AssistantScope, text: string, requestId: string, replyTo?: string, attachmentId?: string) {
  if (scope.readScope?.startsWith("client-portal:")) return sendClientPortal(scope, text, requestId, replyTo, attachmentId)
  const id = conversationId(scope)
  const result = await withConversation(id, async () => {
    const state = await loadConversation(id) || emptyConversation(scope)
    state.scope = scope
    const previous = state.messages.find(message => message.role === "user" && message.id === requestId)
    const receipt = createHash("sha256").update(JSON.stringify([text, attachmentId || ""])).digest("hex")
    if (previous) {
      const prior = state.attachmentReceipts?.[requestId]
      if (prior ? prior !== receipt : previous.text !== text || Boolean(attachmentId)) throw new Error("这条消息编号已用于其他内容，请重新发送")
      return view(state)
    }
    const lastReply = state.messages.findLast(message => message.role === "assistant")
    let { instruction, body } = splitMaterial(text)
    const inquiry = !body && !attachmentId ? assistantInquiry(instruction, currentArticleContext(state)) : undefined
    if (!inquiry && state.material?.phase === "source" && !attachmentId && !body && isPastedSourceReply(text)) {
      const geoReply = state.geo?.draft?.importing ? parseGeoTurn(text, true) : null
      const bareBudget = state.geo?.draft?.importing && /^[零一二两三四五六七八九十百千万\d]+$/u.test(text)
      if ((!geoReply || geoReply.kind === "help") && !bareBudget) {
        body = text
        instruction = ""
      }
    }
    if (!scope.clientId && (body || attachmentId)) throw new Error("请先选择或创建接收这些资料的企业。")
    if (body && attachmentId) throw new Error("请把文件和粘贴的正文一并附到输入框，再发送指令。")
    if (instruction.length > 2000) throw new Error("指令限 2000 字。较长的原文可以用“粘贴资料”发送。")
    if (state.status === "running" && (attachmentId || body)) throw new Error("当前任务仍在运行，请等这一轮结束后再发送新资料。")
    const batch = body ? (await stageAssistantText(scope, requestId, body)).id : attachmentId
    if (body || batch) (state.attachmentReceipts ||= {})[requestId] = receipt
    instruction ||= "导入这份资料"
    state.messages.push({ id: requestId, role: "user", text: instruction })
    const stale = Boolean(replyTo && replyTo !== lastReply?.id)
    try {
      if (inquiry) {
        if (!describeCapabilities(state, instruction)) answerInquiry(state, inquiry)
      } else await dispatchTurn(state, instruction, batch, stale, replyTo)
    } catch (error) {
      if (!isOperationAccessError(error)) throw error
      // Discard any partial plan edits before recording a denied operation.
      if (scope.clientId) await assistantScope(scope.userId, scope.clientId, scope.teamId)
      const restored = await loadConversation(id) || emptyConversation(scope)
      restored.scope = scope
      restored.messages.push({ id: requestId, role: "user", text: instruction })
      if (body || batch) (restored.attachmentReceipts ||= {})[requestId] = receipt
      answer(restored, error instanceof Error ? error.message : "当前账号没有这项操作的权限。")
      await saveConversation(id, restored)
      return view(restored)
    }
    await saveConversation(id, state)
    const removed = state.messages.at(-1)
    if (removed?.deletedClientId === scope.clientId) {
      const directory = await directoryScope(scope.userId, scope.teamId)
      const target = conversationId(directory)
      await withConversation(target, async () => {
        const home = await loadConversation(target) || emptyConversation(directory)
        delete home.directory
        if (!home.messages.some(m => m.id === removed.id)) home.messages.push({ id: removed.id, role: "assistant", text: removed.text })
        await saveConversation(target, home)
      })
    }
    return view(state)
  })
  if (result.status === "running") await scheduleAssistant(id)
  return result
}
