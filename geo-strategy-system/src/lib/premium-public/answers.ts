import "server-only"

import { createHash } from "node:crypto"
import { getPremiumOperationByRequest, PremiumStoreError, releasePremiumOperation, reservePremiumOperation,
  settlePremiumOperation, type PremiumOperation, type PremiumOperationRef } from "@/lib/premium/store"
import { hitRateLimit } from "@/lib/rate-limit"
import { generatePublicReply, preparePublicModelInput, verifiedQuotes, type AnswerQuote, type GeneratePublicReply } from "./model"
import { loadOpenSite, PublicSiteError } from "./sites"
import type { VisitorReply } from "./types"

type OpenSite = NonNullable<Awaited<ReturnType<typeof loadOpenSite>>>
const validRequestId = /^[A-Za-z0-9_-]{8,128}$/

function handoff(current: OpenSite): VisitorReply {
  return { status: "handoff", message: "这个问题请联系企业工作人员。", contact: current.site.contact }
}

function currentAnswer(current: OpenSite, quotes: unknown): VisitorReply {
  if (!Array.isArray(quotes) || !quotes.length) return handoff(current)
  const lines: string[] = []
  const sources = new Map<string, { title: string }>()
  for (const quote of quotes) {
    const option = current.allowed.get(quote?.assetId)
    if (!option || option.version !== quote.version || typeof quote.text !== "string"
      || !quote.text || !option.text.includes(quote.text)) return handoff(current)
    lines.push(quote.text)
    sources.set(option.assetId, { title: option.title })
  }
  return { status: "answered", answer: lines.join("\n\n"), sources: [...sources.values()] }
}

function notPublished(): never {
  throw new PublicSiteError(404, "此咨询入口暂未开放。")
}

async function existingReply(siteId: string, operation: PremiumOperation): Promise<VisitorReply> {
  if (operation.status === "reserved") {
    return { status: "pending", message: "这次提问尚未确认完成。请稍后查看原问题的答复，或联系工作人员。" }
  }
  const latest = await loadOpenSite(siteId) ?? notPublished()
  return operation.status === "released" ? handoff(latest) : currentAnswer(latest, operation.result?.quotes)
}

export async function readPublicReceipt(siteId: string, actorKey: string, requestId: string): Promise<VisitorReply> {
  const current = await loadOpenSite(siteId) ?? notPublished()
  const operation = validRequestId.test(requestId)
    ? await getPremiumOperationByRequest({ scope: current.site.scope, actorKey, requestId }) : null
  if (operation?.action !== "public_text_answer") {
    throw new PublicSiteError(404, "当前咨询会话尚未找到这条提问记录。请稍后再查看，或联系工作人员。")
  }
  return existingReply(siteId, operation)
}

async function prepareAnswer(siteId: string, ref: PremiumOperationRef, question: string, generate: GeneratePublicReply) {
  const limit = await hitRateLimit("premium-public-visitor", ref.actorKey, 5, 60)
  if (!limit.ok) throw new PublicSiteError(429, "提问较频繁，请稍后再试。")
  // An approval may have been withdrawn while the reservation waited for the brand lock.
  const atDispatch = await loadOpenSite(siteId) ?? notPublished()
  const options = /^(?:(?:我想|我要|请)?(?:转接?|联系|找)?)人工(?:客服|服务)?[。！!？?\s]*$/.test(question)
    ? [] : atDispatch.retrieve(question)
  const modelInput = preparePublicModelInput(question, options)
  let quotes: AnswerQuote[] = []
  if (modelInput.sources.length) {
    try {
      const raw = await generate(modelInput, { ownerUserId: ref.scope.ownerUserId, operationId: ref.operationId })
      quotes = verifiedQuotes(raw, modelInput, options)
    } catch {
      // A failed synchronous text call has no independently deliverable product upstream.
    }
  }
  const latest = await loadOpenSite(siteId) ?? notPublished()
  return { site: latest, quotes: currentAnswer(latest, quotes).status === "answered" ? quotes : [] }
}

export async function askPublicQuestion(
  siteId: string, actorKey: string, body: Record<string, unknown>, generate: GeneratePublicReply = generatePublicReply,
): Promise<VisitorReply> {
  const { requestId, question: raw } = body
  if (Object.keys(body).some(key => key !== "requestId" && key !== "question")
    || typeof requestId !== "string" || !validRequestId.test(requestId)
    || typeof raw !== "string" || !raw.trim() || raw.length > 500 || raw.includes("\0")) {
    throw new PublicSiteError(400, "请输入 1–500 字的问题，并使用有效的请求编号。")
  }
  const question = raw.trim()
  const current = await loadOpenSite(siteId) ?? notPublished()
  const scope = current.site.scope
  let reservation
  try {
    reservation = await reservePremiumOperation({ scope, requestId, actorKey,
      action: "public_text_answer", inputDigest: createHash("sha256").update(question).digest("hex") })
  } catch (error) {
    if (!(error instanceof PremiumStoreError)) throw error
    if (error.code === "CONFLICT") throw new PublicSiteError(409, "该请求属于另一个问题，请重新提问。")
    if (error.code === "INACTIVE") notPublished()
    if (["INSUFFICIENT", "PUBLIC_DAILY_LIMIT", "PUBLIC_CONCURRENCY_LIMIT"].includes(error.code)) return handoff(current)
    throw error
  }
  const { operation, created } = reservation
  if (!created) return existingReply(siteId, operation)
  const ref = { scope, operationId: operation.id, actorKey }
  let prepared
  try {
    prepared = await prepareAnswer(siteId, ref, question, generate)
  } catch (error) {
    // The only generating request has not started settlement or delivered text.
    await releasePremiumOperation(ref)
    throw error
  }
  if (!prepared.quotes.length) {
    await releasePremiumOperation(ref)
    return handoff(prepared.site)
  }
  // Settlement durably writes the deliverable in the same transaction. On a DB
  // error its commit outcome may be unknown; never blindly refund or regenerate.
  const saved = await settlePremiumOperation({ ...ref, result: { quotes: prepared.quotes } })
  return currentAnswer(await loadOpenSite(siteId) ?? notPublished(), saved.result?.quotes)
}
