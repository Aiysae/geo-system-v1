import "server-only"

import type { BackgroundJobKind } from "@/types"
import { ARTICLE_PROMPT_PRICE_KEYS, type FeaturePriceKey } from "@/lib/pricing"
import { workspaceStoreBackend } from "@/lib/workspace-store"
import { requireOperationAccess } from "@/lib/team-access"
import {
  getPremiumSubscription, PremiumStoreError, reservePremiumOperationInTransaction,
  withPremiumBrandTransaction, type PremiumAction, type PremiumOperationRef, type PremiumSubscription,
} from "./store"

export type ContentJobAccount = {
  ownerUserId: string
  clientId: string
  kind?: BackgroundJobKind
  workspaceOwnerUserId?: string
  billingUserId?: string
  teamId?: string
}

// ownerUserId here is the authenticated actor, not an owner supplied in JSON.
export async function getContentPremiumSubscription(account: ContentJobAccount): Promise<PremiumSubscription | null> {
  if (account.clientId.length > 160 || !process.env.DATABASE_URL || workspaceStoreBackend() !== "postgres") return null
  if (account.teamId && account.kind === "knowledgeImport") {
    const access = await requireOperationAccess({ userId: account.ownerUserId, clientId: account.clientId,
      teamId: account.teamId, module: "client", action: "edit" })
    if (access.mode !== "team" || access.teamId !== account.teamId
      || access.dataOwnerUserId !== account.workspaceOwnerUserId || access.billingUserId !== account.billingUserId) {
      throw Object.assign(new Error("团队客户资料或积分权限已变化，请刷新后重试"), { name: "TEAM_ACCESS_DENIED" })
    }
    return getPremiumSubscription({ ownerUserId: access.dataOwnerUserId, clientId: access.clientId })
  }
  if (account.teamId || (account.workspaceOwnerUserId && account.workspaceOwnerUserId !== account.ownerUserId)
    || (account.billingUserId && account.billingUserId !== account.ownerUserId)
  ) return null
  return getPremiumSubscription({ ownerUserId: account.ownerUserId, clientId: account.clientId })
}

type ContentKind = BackgroundJobKind | "questions" | "penetration"
export const contentJobActors = {
  articleGeneration: "workspace:article", knowledgeImport: "workspace:import",
  keywordExtract: "workspace:keywordExtract", keywordAdvantages: "workspace:keywordAdvantages",
  keywordStrategy: "workspace:keywordStrategy", keywordWebsitePrompt: "workspace:keywordWebsitePrompt",
  keywordTitles: "workspace:keywordTitles", diagnosis: "workspace:diagnosis", questions: "workspace:questions",
  research: "workspace:research", penetration: "workspace:penetration",
  imageTextGeneration: "workspace:imageTextGeneration", imageTextImage: "workspace:imageTextImage",
} as const satisfies Partial<Record<ContentKind, string>>

function contentAction(kind: ContentKind, feature: FeaturePriceKey): PremiumAction | undefined {
  switch (kind) {
    case "articleGeneration": return Object.values(ARTICLE_PROMPT_PRICE_KEYS).find(key => key === feature)
    case "knowledgeImport": return "knowledge_import"
    case "keywordExtract": return "keywordExtract"
    case "keywordAdvantages": return "keywordAdvantages"
    case "keywordStrategy": return "keywordStrategyGenerate"
    case "keywordWebsitePrompt": return "keywordWebsitePrompt"
    case "keywordTitles": return "keyword_titles"
    case "diagnosis": return "diagnose"
    case "research": return feature === "researchHypothesis" ? feature : "researchAi"
    case "questions": return "keywordQuestionUnit"
    case "penetration": return "penetrationSlot"
    case "imageTextGeneration": return "imageTextGeneration"
    case "imageTextImage": return "imageTextImage"
  }
}

export async function reservePremiumContentJobs(subscription: PremiumSubscription, items: {
  requestId: string; kind: ContentKind; featureKey: FeaturePriceKey; inputDigest: string; units?: number
}[]): Promise<PremiumOperationRef[]> {
  if (subscription.status !== "active") throw new PremiumStoreError("INACTIVE", "该品牌高级版已到期")
  const scope = subscription.scope
  return withPremiumBrandTransaction(scope, async db => {
    const refs: PremiumOperationRef[] = []
    for (const item of items) {
      const action = contentAction(item.kind, item.featureKey)
      if (!action || !(item.kind in contentJobActors)) throw new PremiumStoreError("INVALID_INPUT", "此任务没有签约品牌计价")
      const actorKey = contentJobActors[item.kind as keyof typeof contentJobActors]
      const { operation } = await reservePremiumOperationInTransaction(db, {
        scope, actorKey, action, requestId: item.requestId, inputDigest: item.inputDigest, units: item.units,
      })
      if (operation.status !== "reserved") {
        throw new PremiumStoreError("CONFLICT", "该任务已结算或退回，请查看原任务记录")
      }
      refs.push({ scope, actorKey, operationId: operation.id })
    }
    return refs
  })
}
