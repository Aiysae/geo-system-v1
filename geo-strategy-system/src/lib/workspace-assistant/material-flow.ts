import "server-only"
import { randomUUID } from "node:crypto"
import { getUserById } from "@/lib/auth"
import type { AudiencePersona } from "@/lib/audience-personas"
import { requireKnowledgeImportAccess } from "@/lib/knowledge-import/access"
import { assistantScope } from "./access"
import { advanceAssistantIntake, commitAssistantIntake, getAssistantAttachment } from "./intake"
import { parseAssistantMessage, type AssistantPlan } from "./language"
import { matchPersonaName, parsePersonaTurn, resolvePersonaSelection, type PersonaSelection } from "./persona-language"
import { loadAssistantPersonaCandidates, saveAssistantPersonaSelection } from "./personas"
import { answer, budgetProblem, makeWork, preview, replyingToQuote, startWriting } from "./plans"
import { conversationId, loadConversation, saveConversation, withConversation, type AssistantState } from "./store"
import type { AssistantMaterial, AssistantPersonaCard } from "./types"

export type MaterialFlow = {
  phase: "source" | "quote" | "extract" | "facts" | "personas" | "failed"
  attemptId: string
  organize: boolean
  attachmentId?: string
  importId?: string
  importCost: number
  writing?: AssistantPlan
  writingCost?: number
  confirmationMessageId?: string
  authorizedWriting?: boolean
  ambiguousSelection?: boolean
  selection?: PersonaSelection
  facts?: AssistantMaterial[]
  candidates?: AudiencePersona[]
  saved?: AudiencePersona[]
}

const agree = /^(?:好|好的|开始(?:吧|执行|提取)?|确认(?:执行|开始|提取)?|同意|可以开始)[。！!]?$/u
const cancel = /^(?:(?:先|暂时)?(?:取消(?:吧|本次|导入|计划|整理|这次任务)?|算了|不用了|别做了|不做了|不要了|不导入)|先停一下)[。！!]?$/u
const reviewFacts = /^(?:确认资料|确认入库|确认这些资料|保存资料|全部入库|资料入库|确认全部资料|确认可入库资料)[。！!]?$/u
const importCommand = /^(?:(?:请|帮我|把|将|我想|我要|先)\s*)*(?:导入|上传|保存|粘贴|添加|录入|更新).{0,18}(?:资料|文档|材料|文件)|^(?:把|将).{0,18}(?:资料|文件|材料)(?:导入|入库|保存)/u
const refersToAttachment = /刚才(?:的|导入的|上传的)?资料|刚(?:上传|导入)(?:的)?资料|这(?:份|个|段|批|些)(?:企业|受众|客户|产品)?(?:资料|材料|文档|文件|文本|内容)|附件|上传的|粘贴的/u

export const isMaterialApproval = (text: string) => agree.test(text)
export const isMaterialCancellation = (text: string) => cancel.test(text)
export function isPastedSourceReply(text: string) {
  const question = /^[^\n]{0,300}(?:[？?]|是什么|有哪些|几[年天]|多久|多少|多少积分|吗|呢)[。！!]?$/u.test(text.trim())
  return !cancel.test(text) && !agree.test(text) && !question
    && !/^(?:途途|怎么|如何|帮我|请|整理|导入|从这|从已有|根据|查看|看看|查一下|查上周|进度|状态|你是谁|你能|你会)/u.test(text)
}

function finish(state: AssistantState) {
  state.status = "idle"
  delete state.progress
  delete state.material
}
async function finishIntake(state: AssistantState, flow: MaterialFlow, outcome: "committed" | "empty" | "cancelled") {
  finish(state)
  if (state.geo?.draft?.importing) {
    const { finishGeoMaterial } = await import("./geo-flow")
    await finishGeoMaterial(state, flow, outcome)
  }
}
function card(p: AudiencePersona, saved: boolean): AssistantPersonaCard {
  return { id: p.id, name: p.name, avatar: p.avatar, portraitDataUrl: p.portraitDataUrl, context: p.context, needs: p.needs, criteria: p.criteria, source: p.source, status: saved ? p.status : undefined }
}
async function writingPlan(state: AssistantState, text: string): Promise<AssistantPlan> {
  const parsed = await parseAssistantMessage(text, { articleCount: state.latestArticles.length, userId: state.scope.userId })
  if (parsed.kind !== "plan" || !parsed.plan.articleCount || parsed.plan.imageText || parsed.plan.shorten) {
    throw new Error("请说明画像确认后要给哪类读者写几篇文章。")
  }
  return parsed.plan
}

async function offerPersonas(state: AssistantState, flow: MaterialFlow) {
  const all = await loadAssistantPersonaCandidates(state.scope, flow.importId)
  if (!all.length) {
    finish(state)
    answer(state, "资料中还没有可整理的客群依据。可以补充主要读者、使用场景或采购时关心的问题，再让我整理。")
    return
  }
  let detail = ""
  let visible = all
  if (flow.selection) {
    const matched = resolvePersonaSelection(flow.selection, all)
    if (matched.ok) visible = all.filter(p => matched.ids.includes(p.id))
    else { detail = matched.text + "\n"; flow.ambiguousSelection = true }
  }
  flow.candidates = visible
  flow.phase = "personas"
  state.status = "waiting"
  delete state.progress
  const instruction = flow.selection?.status === "draft" ? "全部存草稿" : "确认画像"
  answer(state, detail + (flow.ambiguousSelection ? "请按下方名称或序号重新选择。" : `整理出了 ${visible.length} 张待核对画像。可以回复“${instruction}”，也可以按名称或序号单独确认、存草稿或跳过。`),
    { personas: visible.map(p => card(p, false)) })
}

// A writing reservation applies only to the original, quoted instruction and a matching confirmed card.
async function continueWithArticle(state: AssistantState, flow: MaterialFlow) {
  const plan = flow.writing
  const confirmed = (flow.saved || []).filter(p => p.status === "confirmed")
  finish(state)
  if (!plan) return
  if (!confirmed.length) {
    answer(state, "本次还没有确认可用于写作的画像。确认一张画像后，可以直接告诉我要给谁写文章。")
    return
  }
  const options = plan.audience ? matchPersonaName(plan.audience, confirmed) : confirmed
  if (!options.length) {
    answer(state, `已保留确认的画像。本次没有确认“${plan.audience}”，文章尚未开始。可以指定其他已确认的读者继续写。`)
    return
  }
  const work = makeWork({ ...plan }, state.latestArticles)
  work.sourceImportId = flow.importId
  state.work = work
  state.status = "waiting"
  if (options.length !== 1) {
    work.options = options.map(p => ({ id: p.id, name: p.name }))
    answer(state, "这篇文章要用哪张已确认画像？" + work.options.map((p, i) => `${i + 1}. ${p.name}`).join("、"))
    return
  }
  work.personaId = options[0].id
  work.plan.audience = options[0].name
  if (flow.authorizedWriting && work.estimate === flow.writingCost) await startWriting(state, work)
  else preview(state, work)
}

function quote(state: AssistantState, flow: MaterialFlow) {
  flow.phase = "quote"
  state.status = "waiting"
  delete state.progress
  if (state.geo?.draft?.importing) return // The combined GEO estimate includes this extraction.
  const writing = flow.writing
  const supplement = writing ? `；确认画像后，${writing.audience ? "给“" + writing.audience + "”" : ""}写 ${writing.articleCount} 篇文章预计 ${flow.writingCost} 积分` : ""
  answer(state, `提取本批资料预计 ${flow.importCost} 积分${supplement}。合计预计 ${flow.importCost + (flow.writingCost || 0)} 积分。回复“开始”提取，资料和画像会先发给你核对。`)
  flow.confirmationMessageId = state.messages.at(-1)!.id
}

export async function handleMaterialTurn(state: AssistantState, text: string, attachmentId: string | undefined, stale: boolean): Promise<boolean> {
  let flow = state.material
  if (flow && !attachmentId && stale) {
    answer(state, "本次资料或候选清单已更新，请查看最新消息后再回复。")
    return true
  }
  if (flow && cancel.test(text) && !attachmentId) {
    answer(state, "已结束本次整理，之前确认入库的资料和画像已保留。")
    await finishIntake(state, flow, "cancelled")
    return true
  }
  if (flow?.phase === "failed" && !attachmentId && /^(?:重新尝试|重试|再试一次)[。！!]?$/u.test(text)) {
    flow.attemptId = randomUUID()
    flow.authorizedWriting = false
    quote(state, flow)
    return true
  }
  if (flow?.phase === "quote" && !attachmentId && agree.test(text)) {
    if (!replyingToQuote(state, flow.confirmationMessageId)) {
      quote(state, flow)
      return true
    }
    const attachment = await getAssistantAttachment(state.scope, flow.attachmentId!)
    if (attachment.estimatedCredits !== flow.importCost) {
      flow.importCost = attachment.estimatedCredits
      quote(state, flow)
      return true
    }
    const problem = await budgetProblem(state.scope, flow.importCost, "knowledgeImport", flow.writingCost || 0)
    if (problem) { answer(state, problem); return true }
    flow.phase = "extract"
    flow.authorizedWriting = Boolean(flow.writing)
    state.status = "running"
    state.progress = "正在提取资料，等待可核对的条目"
    answer(state, state.progress)
    return true
  }
  if (flow?.phase === "facts" && !attachmentId) {
    const facts = flow.facts || []
    const usable = facts.filter(f => f.selectable)
    let ids: string[] = []
    if (reviewFacts.test(text) || (agree.test(text) && replyingToQuote(state, flow.confirmationMessageId))) ids = usable.map(f => f.id)
    else {
      const choice = /^(?:只)?(?:确认|保存|保留|入库)\s*(?:资料)?\s*(?:第)?([一二两三四五六七八九十百\d、，,和及与第条项\s]+?)(?:条|项)?(?:资料)?[。！!]?$/u.exec(text)
      if (choice) {
        const picked = resolvePersonaSelection({ all: false, only: true, status: "confirmed", terms: choice[1].split(/[、，,和及与]/u).map(t => t.trim().replace(/条$/u, "项")) }, facts.map(f => ({ id: f.id, name: f.title })))
        if (picked.ok && picked.ids.every(id => usable.some(f => f.id === id))) ids = picked.ids
      }
    }
    if (!ids.length) { answer(state, "请回复“确认资料”保存可入库的条目，或用“确认第1、3条”指定资料。也可以回复“取消”。"); return true }
    const committed = await commitAssistantIntake(state.scope, flow.attachmentId!, ids)
    flow.importId = committed.importId
    state.lastImport = { id: committed.importId, personaIds: [] }
    answer(state, `已核对并入库，本次新增 ${committed.approvedCount} 条企业资料。`)
    if (flow.organize) await offerPersonas(state, flow)
    else await finishIntake(state, flow, "committed")
    return true
  }
  const personaTurn = parsePersonaTurn(text, flow?.phase === "personas")
  if (flow?.phase === "personas" && !attachmentId && personaTurn?.kind !== "organize") {
    const candidates = flow.candidates || []
    if (personaTurn?.kind === "help") { answer(state, personaTurn.text); return true }
    if (!personaTurn?.selection) {
      const intent = await parseAssistantMessage(text, { articleCount: state.latestArticles.length })
      if (intent.kind === "plan" && intent.plan.articleCount && flow.saved?.some(p => p.status === "confirmed")) {
        flow.writing = intent.plan
        flow.authorizedWriting = false
        await continueWithArticle(state, flow)
      } else answer(state, "请先告诉我要保留哪些画像。例如“确认第一张”“全部存草稿”或“保留采购和老板，再给采购写一篇”。")
      return true
    }
    if (flow.ambiguousSelection && personaTurn.selection.all) {
      answer(state, "原指令里的读者还没有唯一匹配，请按具体名称或序号选出要保留的画像。")
      return true
    }
    const picked = resolvePersonaSelection(personaTurn.selection, candidates)
    if (!picked.ok) { answer(state, picked.text); return true }
    delete flow.ambiguousSelection
    if (personaTurn.writing) {
      const plan = await writingPlan(state, personaTurn.writing)
      if (JSON.stringify(plan) !== JSON.stringify(flow.writing)) flow.authorizedWriting = false
      flow.writing = plan
    }
    if (personaTurn.kind !== "discard") {
      const saved = await saveAssistantPersonaSelection(state.scope, candidates, picked.ids, personaTurn.selection.status)
      const merged = new Map((flow.saved || []).map(p => [p.id, p]))
      for (const item of saved) merged.set(item.id, item)
      flow.saved = [...merged.values()]
      if (flow.importId && state.lastImport?.id === flow.importId) state.lastImport.personaIds = flow.saved.filter(p => p.status === "confirmed").map(p => p.id)
      answer(state, "已保存：" + saved.map(p => p.name + (p.status === "draft" ? "（草稿）" : "（已确认）")).join("、") + "。", { personas: saved.map(p => card(p, true)) })
    } else answer(state, `已跳过 ${picked.ids.length} 张待选画像。`)
    flow.candidates = personaTurn.selection.only ? [] : candidates.filter(p => !picked.ids.includes(p.id))
    if (flow.candidates.length) answer(state, "以下画像仍待核对。", { personas: flow.candidates.map(p => card(p, false)) })
    else await continueWithArticle(state, flow)
    return true
  }
  if (personaTurn?.kind === "help" && !attachmentId) { answer(state, personaTurn.text); return true }
  const organize = personaTurn?.kind === "organize"
  if (!attachmentId && !organize && !importCommand.test(text)) {
    if (!flow) return false
    answer(state, flow.phase === "source" ? "可以直接粘贴资料正文，或在输入框附上文件。" : flow.phase === "failed" ? "回复“重试”可重新检查本次导入，或回复“取消”。" : "请回复“开始”提取本批资料，或回复“取消”。")
    return true
  }
  // Uploading a file after a request for the source continues that request, including its writing plan.
  if (!flow || flow.phase !== "source" || !attachmentId) {
    flow = { phase: "source", attemptId: randomUUID(), organize, importCost: 0 }
  }
  if (organize) {
    flow.organize = true
    flow.selection = personaTurn.selection
    if (personaTurn.writing) {
      flow.writing = await writingPlan(state, personaTurn.writing)
      flow.writingCost = makeWork(flow.writing, state.latestArticles).estimate
    }
  }
  delete state.work
  delete state.clarifyArticle
  delete state.progress
  state.material = flow
  state.status = "waiting"
  if (attachmentId) {
    const attachment = await getAssistantAttachment(state.scope, attachmentId)
    flow.attachmentId = attachmentId
    flow.importCost = attachment.estimatedCredits
    const userMessage = state.messages.at(-1)
    if (userMessage?.role === "user") userMessage.files = attachment.files.map(f => f.name)
    quote(state, flow)
  } else if (organize && state.lastImport && refersToAttachment.test(text) && !/新资料|新的|待上传|待导入|准备上传/u.test(text)) {
    flow.importId = state.lastImport.id
    await offerPersonas(state, flow)
  } else if (!organize || refersToAttachment.test(text)) {
    answer(state, "请把这份资料发过来。可以附上文件，也可以直接粘贴正文。")
  } else await offerPersonas(state, flow)
  return true
}

export async function advanceMaterialExtraction(id: string, state: AssistantState) {
  const flow = state.material!
  let result: Awaited<ReturnType<typeof advanceAssistantIntake>> | undefined
  let errorMessage: string | undefined
  try {
    if ((await getUserById(state.scope.userId))?.status !== "active") throw new Error("当前账号已停用")
    const scope = await assistantScope(state.scope.userId, state.scope.clientId, state.scope.teamId, false, state.scope.threadId)
    await requireKnowledgeImportAccess({ ...scope, action: "edit" })
    if (conversationId(scope) !== id || scope.billingUserId !== state.scope.billingUserId) throw new Error("企业权限已变更。")
    result = await advanceAssistantIntake(scope, flow.attachmentId!, flow.attemptId, flow.importCost)
  } catch (error) { errorMessage = error instanceof Error ? error.message : "资料提取失败" }
  return withConversation(id, async () => {
    const current = await loadConversation(id)
    const active = current?.material
    if (!current || active?.phase !== "extract" || active.attemptId !== flow.attemptId) return {}
    if (!result) {
      active.phase = "failed"
      current.status = "failed"
      current.progress = errorMessage
      answer(current, `资料提取未完成：${errorMessage}。可以回复“重试”。`)
    } else if (result.state === "running") {
      if (current.progress !== result.progress) {
        current.progress = result.progress
        await saveConversation(id, current)
      }
      return { requeue: true, delayMs: 1500 }
    } else {
      active.importId = result.importId
      delete current.progress
      const facts = result.candidates.map(c => ({ id: c.id, title: c.title, content: c.content,
        source: [c.sourceFileName, c.sourceLocator].filter(Boolean).join(" · "),
        selectable: c.selected && !c.duplicateOf && !c.conflictWith?.length && !c.issues?.length && Boolean(c.content.trim()) }))
      if (result.state === "completed") {
        current.lastImport = { id: result.importId, personaIds: [] }
        if (active.organize) await offerPersonas(current, active)
        else {
          answer(current, "本批资料已入库。")
          await finishIntake(current, active, "committed")
        }
      } else if (!facts.some(f => f.selectable)) {
        answer(current, "本批没有可直接入库的新资料。重复、冲突或需要核实的条目已列出。", { materials: facts })
        const canReuse = result.candidates.some(c => c.duplicateOf && !c.issues?.length && !c.conflictWith?.length)
        if (active.organize && canReuse) {
          current.lastImport = { id: result.importId, personaIds: [] }
          await offerPersonas(current, active)
        } else await finishIntake(current, active, "empty")
      } else {
        active.phase = "facts"
        active.facts = facts
        current.status = "waiting"
        answer(current, "资料已提取。回复“确认资料”保存可入库的条目，或按序号选择，例如“确认第1、3条”。", { materials: facts })
        active.confirmationMessageId = current.messages.at(-1)!.id
      }
    }
    await saveConversation(id, current)
    return {}
  })
}
