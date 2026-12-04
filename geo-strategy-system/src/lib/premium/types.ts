import type { ARTICLE_PROMPT_PRICE_KEYS } from "@/lib/pricing"

export type PremiumScope = { ownerUserId: string; clientId: string }
export type PremiumTermsVersion = "signed-9300" | "signed-supplement" | "internal"
export type PremiumActivationKind = "paid-contract" | "internal"
export type PremiumResource = "credits" | "news" | "commercial"
export type PremiumArticleAction = typeof ARTICLE_PROMPT_PRICE_KEYS[keyof typeof ARTICLE_PROMPT_PRICE_KEYS]
export type PremiumAction = "public_text_answer" | "employee_voice_answer" | "employee_presentation" | "employee_meeting"
  | "standard_article" | "site_build" | "site_section" | "knowledge_import" | "keyword_titles" | PremiumArticleAction
  | "keywordExtract" | "keywordAdvantages" | "keywordStrategyGenerate" | "keywordWebsitePrompt" | "keywordQuestionUnit"
  | "diagnose" | "researchHypothesis" | "researchAi" | "penetrationSlot"
  | "imageTextGeneration" | "imageTextImage"
export type PremiumOperationStatus = "reserved" | "settled" | "released"

export type PremiumBalance = {
  granted: number
  available: number
  held: number
  spent: number
  expired: number
}

export type PremiumSubscription = {
  id: string
  scope: PremiumScope
  status: "active" | "expired"
  contractRef: string | null
  paymentReference: string | null
  activationKind: PremiumActivationKind
  activationNote: string | null
  termsVersion: PremiumTermsVersion
  pricingVersion: string
  verifiedByUserId: string
  paidCents: number
  startedAt: string
  expiresAt: string | null
  balances: Record<PremiumResource, PremiumBalance>
}

export type ActivatePremiumInput = {
  scope: PremiumScope
  verifiedByUserId: string
  expiresAt?: string | null
} & ({
  activationKind?: "paid-contract"
  contractRef: string
  paymentReference: string
  termsVersion: "signed-9300" | "signed-supplement"
  paidCents: number
} | {
  activationKind: "internal"
  activationNote: string
  requestId: string
  termsVersion: "internal"
  paidCents: 0
  contractRef?: never
  paymentReference?: never
})

export type PremiumOperation = {
  id: string
  subscriptionId: string
  requestId: string
  action: PremiumAction
  status: PremiumOperationStatus
  credits: number
  pricingVersion: string
  inputDigest: string
  result: Record<string, unknown> | null
  createdAt: string
  finishedAt: string | null
}

export type PremiumOperationRef = {
  scope: PremiumScope
  actorKey: string
  operationId: string
}

const ERROR_STATUS = {
  INVALID_INPUT: 400, CONFLICT: 409, NOT_FOUND: 404, INACTIVE: 403,
  INSUFFICIENT: 402, PUBLIC_DAILY_LIMIT: 429, PUBLIC_CONCURRENCY_LIMIT: 429,
} as const

export class PremiumStoreError extends Error {
  readonly status: number
  constructor(readonly code: keyof typeof ERROR_STATUS, message: string) {
    super(message)
    this.name = "PremiumStoreError"
    this.status = ERROR_STATUS[code]
  }
}
