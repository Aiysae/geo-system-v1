import type { ArticleBatchQuestionTask, ArticleModelProviderKey, Client, ModelKey } from "@/types"

export type GeoWorkflowPublishMode = "drafts" | "owned" | "news"
export type GeoMandateTerms = {
  deadline: string
  maxRounds: number
  targetMentionPercent: number
}
export type GeoMandateDecision = {
  action: "complete" | "observe" | "revise" | "handoff"
  reason: string
  topic?: string
  evidenceIds?: string[]
  evidenceQuote?: string
  evidenceSource?: string
}
export type GeoMandateRecord = Omit<GeoMandateDecision, "action"> & {
  decision: GeoMandateDecision["action"]
  round: number
  at: string
  refs: GeoWorkflowOutputRef[]
  /** Cumulative budget admitted at this checkpoint, not a second billing ledger. */
  admittedCredits: number
}
export type GeoWorkflowWritingInput = {
  source: "auto" | "custom" | "materials" | "strategy"
  topics?: string[]
  materialIds?: string[]
  questionIds?: string[]
}
export type GeoWorkflowInput = {
  clientId: string
  teamId?: string
  requestId?: string
  goal?: string
  questions?: string[]
  questionCount?: number
  writing?: GeoWorkflowWritingInput
  models?: ModelKey[]
  modelProvider?: ArticleModelProviderKey
  model?: string
  platforms?: string[]
  articleCount?: number
  dateFrom?: string
  publishMode?: GeoWorkflowPublishMode
  accountIds?: string[]
  mediaIds?: string[]
  publishAuthorized?: boolean
  maxCredits: number
  mandate?: GeoMandateTerms
  maxNewsPublishes?: number
  retestDelayHours?: number
  knowledge?: { mode: "reuse" | "import"; text?: string; name?: string; autoCommit?: boolean }
  extensions?: { imageText?: boolean; site?: { enabled: true; siteId?: string } }
  dryRun?: boolean
}

export type GeoWorkflowStatus = "queued" | "running" | "waiting" | "blocked" | "paused" | "cancelling" | "cancelled" | "succeeded" | "failed"
export type GeoWorkflowStepKind = "knowledge" | "questions" | "baseline" | "strategy" | "planning" | "content" | "imageText" | "site" | "transfer" | "publishing" | "delay" | "retest" | "report"
export type GeoWorkflowOutputRef = {
  kind: string
  id: string
  label: string
  url: string
  status?: string
}
export type GeoWorkflowChild = {
  kind: "background" | "penetration" | "articleBatch" | "report" | "knowledgeImport" | "publishingBatch" | "mediaOrder" | "siteBuild"
  id: string
  requestId: string
  status?: string
}
export type GeoWorkflowStep = {
  id: GeoWorkflowStepKind
  label: string
  status: "pending" | "running" | "waiting" | "blocked" | "succeeded" | "skipped" | "cancelled" | "failed"
  requestId: string
  estimatedCredits: number
  admittedCredits: number
  children: GeoWorkflowChild[]
  outputRefs: GeoWorkflowOutputRef[]
  data: Record<string, unknown>
  message?: string
  startedAt?: string
  finishedAt?: string
}
export type GeoWorkflowRun = {
  id: string
  requestId: string
  inputHash: string
  ownerUserId: string
  actorUserId: string
  billingUserId: string
  clientId: string
  clientName: string
  teamId?: string
  input: GeoWorkflowInput
  mandate?: {
    round: number
    history: GeoMandateRecord[]
    handoffRequested?: boolean
    stopReason?: "deadline" | "budget" | "round_limit" | "target"
  }
  clientSnapshot: Client
  /** Resolved by the server when creating a run; later edits never change this pairing. */
  articleTasks?: ArticleBatchQuestionTask[]
  status: GeoWorkflowStatus
  stage: string
  progressPercent: number
  steps: GeoWorkflowStep[]
  outputRefs: GeoWorkflowOutputRef[]
  estimatedCredits: number
  admittedCredits: number
  maxCredits: number
  newsPublishes: number
  nextRunAt?: string
  completedScope?: "prepared" | "closed_loop"
  createdAt: string
  updatedAt: string
  startedAt?: string
  finishedAt?: string
  error?: string
  lease?: { token: string; until: number }
}
export type GeoWorkflowPreview = {
  input: GeoWorkflowInput
  writingTasks?: ArticleBatchQuestionTask[]
  steps: Array<Pick<GeoWorkflowStep, "id" | "label" | "estimatedCredits">>
  estimatedCredits: number
  maxCredits: number
  withinBudget: boolean
  newsPublishes: number
  billing: "wallet" | "premium"
  /** Legacy detection-question generation always charges the ordinary wallet. */
  questionWalletCredits?: number
  warnings: string[]
  canStart: boolean
}
export type GeoWorkflowStepResult = {
  status: "running" | "waiting" | "blocked" | "succeeded" | "failed"
  message?: string
  delayMs?: number
  children?: GeoWorkflowChild[]
  outputRefs?: GeoWorkflowOutputRef[]
  data?: Record<string, unknown>
}
export type GeoWorkflowCheckpoint = (patch: Partial<Pick<GeoWorkflowStep, "data" | "children" | "outputRefs" | "message">>) => Promise<void>
export type GeoWorkflowDependencies = {
  execute(run: GeoWorkflowRun, step: GeoWorkflowStep, checkpoint: GeoWorkflowCheckpoint): Promise<GeoWorkflowStepResult>
  /** true only after child work has reached a terminal state and original settlement paths ran. */
  cancel(run: GeoWorkflowRun, step: GeoWorkflowStep): Promise<boolean>
}
