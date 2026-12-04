import "server-only"
import { belongsToKnowledgeSubject, normalizeClientKnowledgeBase, selectKnowledgeAssets } from "@/lib/client-knowledge-base"
import { getWorkspaceClientSections } from "@/lib/workspace-store"
import type { Client, ModelKey, PenetrationResult } from "@/types"
import type { ClientKnowledgeBase, GeoKnowledgeAsset } from "@/types/geo-methodology"
import type { GeoMandateDecision, GeoWorkflowRun, GeoWorkflowStep } from "./types"

const normalized = (value: string) => value.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ")
const sourceOf = (asset: GeoKnowledgeAsset) =>
  [asset.sourceFileName || asset.sourceUrls[0] || asset.title, asset.sourceLocator].filter(Boolean).join(" · ")

function measurements(step: GeoWorkflowStep | undefined, questions: Set<string>, models: Set<ModelKey>) {
  const stats = (step?.data.result as PenetrationResult | undefined)?.aggregated
  const job = step?.children.find(child => child.kind === "penetration")
  if (step?.status !== "succeeded" || !job?.id || !stats || !Array.isArray(stats.questionStats)) return
  const coverage = new Map<string, number>()
  const rows = []
  let total = 0
  let mentions = 0
  for (const row of stats.questionStats) {
    if (typeof row?.question !== "string" || !Array.isArray(row.perModel)) return
    const question = normalized(row.question)
    if (!questions.has(question) || row.perModel.length !== models.size) return
    let rowTotal = 0
    let rowMentions = 0
    for (const sample of row.perModel) {
      if (!sample || !models.has(sample.model) || !Number.isSafeInteger(sample.total) || sample.total < 1
        || !Number.isSafeInteger(sample.mentions) || sample.mentions < 0 || sample.mentions > sample.total) return
      const key = question + "\u0000" + sample.model
      if (coverage.has(key)) return
      coverage.set(key, sample.total)
      rowTotal += sample.total
      rowMentions += sample.mentions
    }
    if (row.answers !== rowTotal || row.ourMentions !== rowMentions) return
    total += rowTotal
    mentions += rowMentions
    rows.push({ topic: row.question, mentions: rowMentions, total: rowTotal })
  }
  if (!total || coverage.size !== questions.size * models.size || total !== stats.totalSlots || mentions !== stats.ourMentions) return
  return { id: job.id, total, mentions, rows, coverage }
}

function hasReceipt(step: GeoWorkflowStep | undefined) {
  const receipts = step?.data.receipts
  return step?.status === "succeeded" && Array.isArray(receipts) && receipts.some(receipt => {
    if (!receipt || typeof receipt.id !== "string" || !receipt.id.trim() || typeof receipt.url !== "string") return false
    try { return ["http:", "https:"].includes(new URL(receipt.url).protocol) } catch { return false }
  })
}

// Ignore the client's name and conversational scaffolding. A recommendation must
// have an excerpt covering the substantive terms together, beyond a retrieval hit.
function topicTerms(topic: string, names: string[]) {
  let query = normalized(topic)
  for (const name of names.filter(Boolean).sort((a, b) => b.length - a.length)) {
    query = query.split(normalized(name)).join(" ")
  }
  return query.replace(/请问|我想知道|告诉我|能否|是否|一般|是多少|有哪些|有什么|是什么|怎么样|怎么|如何|多少|多久|哪些|哪家|比较好|推荐|可以|有没有|企业|公司|品牌|产品|优势|的|是|吗|呢/gu, " ")
    .match(/[\p{Script=Han}]{2,}|[a-z0-9]+(?:[-_][a-z0-9]+)*/gu) || []
}

async function loadKnowledge(run: GeoWorkflowRun) {
  const snapshot = await getWorkspaceClientSections(run.ownerUserId, run.clientId, ["knowledgeBase"])
  if (!snapshot) return
  const core = snapshot.sections.core as Partial<Client>
  const kb = normalizeClientKnowledgeBase(snapshot.sections.knowledgeBase?.knowledgeBase, {
    subjectType: core.subjectType || "brand", subjectName: core.ourBrand || core.name, aliases: core.brandAliases,
  })
  const measuredNames = [run.clientSnapshot.ourBrand || run.clientName, ...(run.clientSnapshot.brandAliases || [])].map(normalized)
  if (!measuredNames.includes(normalized(kb.subjectName))) return
  return { ...kb, assets: kb.assets.filter(asset => asset.status === "verified" || asset.status === "reviewed") }
}

function findEvidence(kb: ClientKnowledgeBase | undefined, topic: string) {
  if (!kb) return
  const terms = topicTerms(topic, [kb.subjectName, ...kb.aliases])
  if (!terms.length) return
  const assets = selectKnowledgeAssets({ knowledgeBase: kb, query: topic })
  for (const asset of assets) {
    const sentences = asset.content.split(/(?<=[。！？!?；;])|\n/u).map(sentence => sentence.trim())
    for (const sentence of sentences) {
      if (!sentence || sentence.length > 560 || /[？?]$/u.test(sentence)) continue
      const content = normalized(sentence)
      const modelNames: string[] = content.match(/[a-z0-9]+(?:[-_][a-z0-9]+)*/gu) || []
      if (terms.every(term => /^[a-z0-9]/u.test(term) ? modelNames.includes(term) : content.includes(term))) {
        return { evidenceIds: [asset.id], evidenceQuote: sentence, evidenceSource: sourceOf(asset) }
      }
    }
  }
}

// Free-text records support an exact check only when the same named product,
// field, unit and customer appear in unqualified numeric statements.
function numericQuestion(topic: string) {
  const match = /(?:^|[^a-z0-9_-])([a-z][a-z0-9_-]*\d[a-z0-9_-]*)\s*(?:型(?:号)?)?\s*(?:的)?\s*([\p{Script=Han}]{2,12}?)(?:是|为)?(?:多少|多大|多长|多久)[?？。\s]*$/iu.exec(topic.normalize("NFKC"))
  if (!match) return
  const products = normalized(topic).match(/[a-z][a-z0-9_-]*\d[a-z0-9_-]*/gu) || []
  return { model: match[1], field: match[2], ambiguous: new Set(products).size > 1 }
}

function checkParameter(topic: string, param: { model: string; field: string; ambiguous: boolean }, kb: ClientKnowledgeBase | undefined,
  result: PenetrationResult, models: Set<ModelKey>): GeoMandateDecision | undefined {
  const names = kb && [kb.subjectName, ...kb.aliases].filter(Boolean)
  const unknown: GeoMandateDecision = { action: "handoff", topic, reason: `“${topic}”需要核对产品参数，现有回答或企业资料未能确认同一产品、字段、单位的数值。` }
  if (param.ambiguous || !kb || !names?.length) return unknown
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const subject = names.map(name => escape(name.normalize("NFKC").trim())).join("|")
  if (!new RegExp(`(?:${subject})\\s*${escape(param.model)}(?![a-z0-9_-])`, "iu").test(topic.normalize("NFKC"))) return unknown
  const statement = new RegExp(`^(?:${subject})\\s*${escape(param.model)}\\s*(?:型(?:号)?)?\\s*(?:的)?\\s*${param.field}\\s*(?:为|是|[:=])\\s*(-?\\d+(?:\\.\\d+)?)\\s*([a-zA-Z°%][a-zA-Z°%/·\\d]*|毫米|厘米|米|秒|分钟|小时|天|个月|年|千瓦|瓦|元|公斤|千克|克)$`, "u")
  function values(text: string) {
    return text.split(/(?<=[。！？!?；;])|\n/u).flatMap(sentence => {
      const hit = statement.exec(sentence.normalize("NFKC").trim().replace(/[。.;；]$/u, ""))
      return hit && Number.isFinite(Number(hit[1])) ? [{ value: Number(hit[1]), unit: hit[2], sentence: sentence.trim() }] : []
    })
  }
  // Read all primary records for this exact claim so a lower-ranked conflicting
  // source cannot be hidden by the normal top-k retrieval limit.
  const facts = kb.assets.filter(a => a.kind !== "competitor" && belongsToKnowledgeSubject(a, kb)
      && ["official", "primary"].includes(a.evidenceLevel) && (a.sourceUrls.length || a.sourceFileName))
    .filter(a => a.content.includes(param.field))
    .flatMap(a => values(a.content).map(v => ({ ...v, id: a.id, source: sourceOf(a) })))
  const truth = facts[0]
  if (!truth || !facts.every(f => f.unit === truth.unit && f.value === truth.value)) return unknown
  for (const model of models) {
    const replies = result.byModel?.[model]?.filter(reply => normalized(reply.question) === normalized(topic))
    if (!replies?.length) return unknown
    for (const reply of replies) {
      const assertions = values(reply.answer)
      if (!assertions.length || assertions.some(v => v.unit !== truth.unit) || new Set(assertions.map(v => v.value)).size !== 1) return unknown
      if (assertions[0].value !== truth.value) {
        return { action: "revise", topic, evidenceIds: [truth.id], evidenceQuote: truth.sentence, evidenceSource: truth.source,
          reason: `${model} 回答“${assertions[0].sentence}”，与企业资料“${truth.sentence}”数值不一致。` }
      }
    }
  }
}

function avoidRepeatedRevision(run: GeoWorkflowRun, decision: GeoMandateDecision): GeoMandateDecision {
  const used = decision.action === "revise" && run.mandate?.history.some(prior => prior.decision === "revise"
    && prior.topic === decision.topic && prior.evidenceQuote === decision.evidenceQuote)
  return used ? { ...decision, action: "observe", reason: decision.reason + "此选题已用同一证据补稿，本轮继续观察。" } : decision
}

export async function decideMandateRound(run: GeoWorkflowRun): Promise<GeoMandateDecision> {
  const target = run.input.mandate?.targetMentionPercent
  if (typeof target !== "number" || !Number.isFinite(target) || target <= 0 || target > 100) {
    return { action: "handoff", reason: "缺少有效的品牌提及率目标，请核对托管设置。" }
  }
  const step = (id: GeoWorkflowStep["id"]) => run.steps.find(item => item.id === id)
  if (!hasReceipt(step("publishing"))) return { action: "handoff", reason: "尚无带发布链接的成功回执，请核对本轮发布记录。" }
  const fixedQuestions = run.input.questions?.length ? run.input.questions : step("questions")?.data.questions
  const questions = new Set<string>(Array.isArray(fixedQuestions)
    ? fixedQuestions.filter((q): q is string => typeof q === "string" && !!q.trim()).map(normalized) : [])
  const models = new Set(run.input.models)
  const before = measurements(step("baseline"), questions, models)
  const after = measurements(step("retest"), questions, models)
  if (!before || !after || before.id === after.id || [...after.coverage].some(([key, total]) =>
    before.coverage.get(key)! * after.total !== total * before.total)) {
    return { action: "observe", reason: "基线与复测缺少独立、完整的同口径样本，请按原问题、模型和采样比例复测。" }
  }
  const measurement = `本轮复测共 ${after.total} 次有效回答，其中 ${after.mentions} 次提及品牌，目标为 ${target}%。`
  const reached = after.mentions * 100 >= target * after.total
  const parameters = after.rows.flatMap(({ topic }) => {
    const param = numericQuestion(topic)
    return param ? [{ topic, param }] : []
  })
  const kb = parameters.length || !reached ? await loadKnowledge(run) : undefined
  for (const { topic, param } of parameters) {
    const decision = checkParameter(topic, param, kb, step("retest")!.data.result as PenetrationResult, models)
    if (decision) return avoidRepeatedRevision(run, { ...decision, reason: measurement + decision.reason })
  }
  if (reached) return { action: "complete", reason: measurement + "已达到品牌提及率目标。" }
  const weak = after.rows.sort((a, b) => a.mentions / a.total - b.mentions / b.total || b.total - a.total)[0]
  const evidence = findEvidence(kb, weak.topic)
  const reason = measurement + `“${weak.topic}”提及 ${weak.mentions}/${weak.total} 次。`
  if (!evidence) return { action: "handoff", reason: reason + "未找到能支持该选题的已审核资料，请补充或审核后继续。", topic: weak.topic }
  return avoidRepeatedRevision(run, { action: "revise", reason: reason + "已有与该题匹配的企业资料。", topic: weak.topic, ...evidence })
}
