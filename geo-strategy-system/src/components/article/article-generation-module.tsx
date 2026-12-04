"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import dynamic from "next/dynamic"
import NextLink from "next/link"
import { useSearchParams } from "next/navigation"
import {
  AlertTriangle,
  Check,
  ExternalLink,
  Globe2,
  Link,
  Loader2,
  RefreshCw,
  Square,
  WandSparkles,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { withoutAudiencePersonas } from "@/lib/audience-personas"
import { AudiencePersonaPicker } from "@/components/knowledge/audience-persona-picker"
import { Select } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { ModelIdentity, ProviderIdentity } from "@/components/model-identity"
import { ModuleBadge } from "@/components/ui/module-icon"
import ArticleRewriteBrandMapper from "@/components/article/article-rewrite-brand-mapper"
import ArticleComparisonBrandPanel from "@/components/article/article-comparison-brand-panel"
import ArticleMethodologyPanel, { ARTICLE_METHOD_OPTIONS } from "@/components/article/article-methodology-panel"
import ArticleQuestionMaterialPanel from "@/components/article/article-question-material-panel"
import ArticleReadiness from "@/components/article/article-readiness"
import { CreationChoiceGroup } from "@/components/creation-choice-group"
import ArticleVideoScriptSettings from "@/components/article/article-video-script-settings"
import { apiFetch, readApiJson } from "@/lib/api-fetch"
import {
  fingerprintRewriteSource,
  normalizeBrandKey,
  normalizeRewriteMappings,
  validateRewriteMappings,
} from "@/lib/article-rewrite"
import { ARTICLE_PROMPT_OPTIONS, type ArticlePromptOption } from "@/lib/article-prompt-meta"
import { supportsArticleComparisonBrands } from "@/lib/article-comparison-brands"
import { extractQuestionAdvantages, resolveQuestionAdvantage } from "@/lib/geo-strategy/question-advantages"
import { activeArticleQuestionTask, articleQuestionFields, changeArticleQuestion } from "@/lib/article-batch-question-tasks"
import { classifyQuestionMethodology } from "@/lib/geo-strategy/question-methodology"
import { articlePromptForMethodology, resolveArticlePromptKey } from "@/lib/geo-methodology/registry"
import { BrandContentCost } from "@/components/credits/brand-content-cost"
import { useCredits } from "@/components/credits/credits-provider"
import { ARTICLE_PROMPT_PRICE_KEYS, estimateFeatureCredits } from "@/lib/pricing"
import { buildArticleSourceModelGroups } from "@/lib/article-source-options"
import {
  DEFAULT_ARTICLE_MODEL,
  DEFAULT_ARTICLE_MODEL_PROVIDER,
  hasExplicitArticleModelSelection,
  isQwenFlashArticleModel,
} from "@/lib/article-model-default"
import {
  formatPersonSubjectContext,
  getClientSubjectType,
} from "@/lib/analysis-subject"
import { cancelBackgroundJob, createBackgroundRequestId, createIdempotentApiJob } from "@/lib/background-job-client"
import { useResumableBackgroundJob } from "@/hooks/use-resumable-background-job"
import { toUserFacingError } from "@/lib/user-facing-errors"
import { WORKSPACE_NAVIGATION_EVENT } from "@/lib/workspace-navigation"
import { buildPublishingWorkspaceUrl } from "@/lib/premium/workspace-navigation"
import {
  DEFAULT_ARTICLE_VIDEO_SCRIPT_CONFIG,
  isBrandVideoScriptPrompt,
  ARTICLE_VIDEO_PLATFORM_OPTIONS,
  normalizeArticleVideoScriptConfig,
} from "@/lib/article-video-script"
import type { AiProviderPublicSetting } from "@/types/ai-settings"
import type { AiGatewayArticleOption, AiGatewayModelFamily } from "@/types/ai-gateway"
import type {
  ArticleGenerationConnectivity,
  ArticleGenerationQualityAudit,
  ArticleGenerationState,
  ArticleGenerationLineage,
  ArticleBatchQuestionTask,
  ArticleMethodologyTrace,
  ArticleMethodologySelection,
  ArticleModelProviderKey,
  ArticlePromptKey,
  ArticleRewriteAnalysis,
  ArticleRewriteAudit,
  ArticleRewriteBrandMapping,
  ArticleQuestionMaterial,
  BackgroundJobRef,
  Client,
  ModelKey,
} from "@/types"
import type { QuestionItem } from "@/types/geo-strategy"

interface Props {
  client: Client
  personalWorkspace: boolean
  onChangeClient: (patch: Partial<Client>) => void
}

interface ArticleSettingsResponse {
  prompts?: ArticlePromptOption[]
  providers?: AiProviderPublicSetting[]
  gateways?: AiGatewayArticleOption[]
  defaultModel?: {
    providerKey: ArticleModelProviderKey
    model: string
    preferredProviderAvailable: boolean
  }
  error?: string
}

interface ArticleGenerationResponse {
  article?: string
  promptKey?: ArticlePromptKey
  modelProvider?: ArticleModelProviderKey
  model?: string
  generatedAt?: string
  rewriteAudit?: ArticleRewriteAudit
  methodologyTrace?: ArticleMethodologyTrace
  lineage?: ArticleGenerationLineage
  connectivity?: ArticleGenerationConnectivity
  qualityAudit?: ArticleGenerationQualityAudit
  generationDisposition?: "passed" | "review_required"
  error?: string
}

interface ArticleExtractResponse {
  finalUrl?: string
  title?: string
  markdown?: string
  contentLength?: number
  error?: string
}

interface ArticleBrandAnalysisResponse {
  analysis?: ArticleRewriteAnalysis
  error?: string
}

interface ArticleQuestionMaterialsResponse {
  materials?: ArticleQuestionMaterial[]
  error?: string
}

const ArticleMarkdownWorkspace = dynamic(
  () => import("@/components/article/article-markdown-workspace"),
  {
    ssr: false,
    loading: () => (
      <section className="flex min-h-[620px] flex-col rounded-xl border border-slate-200/80 bg-white/90 p-4 text-sm text-slate-500 shadow-sm">
        Markdown 工作台加载中...
      </section>
    ),
  }
)

const ArticleBatchWorkspace = dynamic(
  () => import("@/components/article/article-batch-workspace"),
  {
    ssr: false,
    loading: () => (
      <section className="flex min-h-[680px] items-center justify-center rounded-lg border border-slate-200 bg-white text-sm text-slate-400">
        批量文章队列加载中...
      </section>
    ),
  },
)

const ArticleStrategyWorkspace = dynamic(
  () => import("@/components/article/article-strategy-workspace"),
  {
    ssr: false,
    loading: () => (
      <section className="flex min-h-[680px] items-center justify-center rounded-lg border border-slate-200 bg-white text-sm text-slate-400">
        自动成文工作台加载中...
      </section>
    ),
  },
)

const ArticleProductionWorkspace = dynamic(
  () => import("@/components/article/article-production-workspace"),
  {
    ssr: false,
    loading: () => (
      <section className="flex min-h-[680px] items-center justify-center rounded-lg border border-slate-200 bg-white text-sm text-slate-400">
        发布计划生产工作台加载中...
      </section>
    ),
  },
)

type ArticleWorkspaceMode = "single" | "batch" | "strategy" | "production" | "rewrite"

function promptForWorkspaceMode(mode: ArticleWorkspaceMode, article: ArticleGenerationState): ArticlePromptKey {
  return mode === "rewrite"
    ? "rewrite"
    : article.promptKey === "rewrite" || (mode === "strategy" && article.promptKey === "shortVideoScript")
      ? article.methodology?.mode === "manual" && article.methodology.methodKey
        ? articlePromptForMethodology(article.methodology.methodKey)
        : "thirdPartyObservation"
      : article.promptKey
}

function requestedArticleWorkspaceMode(
  clientId: string,
  urlValue?: string,
): ArticleWorkspaceMode | undefined {
  if (typeof window === "undefined" && !urlValue) return undefined
  try {
    const url = new URL(urlValue || window.location.href, "https://workspace.local")
    if (url.searchParams.get("module") !== "article") return undefined
    const requestedClientId = String(url.searchParams.get("clientId") || "").trim()
    if (requestedClientId && requestedClientId !== clientId) return undefined
    const view = String(url.searchParams.get("view") || "") as ArticleWorkspaceMode
    return ["single", "batch", "strategy", "production", "rewrite"].includes(view)
      ? view
      : undefined
  } catch {
    return undefined
  }
}
const EMPTY_QUESTION_ITEMS: QuestionItem[] = []

function articleStrategySourceFingerprint(
  questions: QuestionItem[],
  advantages: string[],
  materials: ArticleQuestionMaterial[],
): string {
  const source = JSON.stringify({
    questions: questions.map(item => ({
      id: item.id,
      question: item.question,
      intent: item.intent,
      category: item.category,
      keyword: item.keyword,
      contentAngle: item.content_angle,
      matchedAdvantage: item.matched_advantage,
      subIntent: item.subIntent,
      queryStyle: item.queryStyle,
      methodologyCandidates: item.methodologyCandidates,
      articleFormatCandidates: item.articleFormatCandidates,
      titleStrategyCandidates: item.titleStrategyCandidates,
      platformCandidates: item.platformCandidates,
    })),
    advantages,
    materials: materials.map(item => ({
      id: item.id,
      question: item.question,
      matchedAdvantage: item.matchedAdvantage,
      keyword: item.keyword,
      category: item.category,
      intent: item.intent,
      contentAngle: item.contentAngle,
    })),
  })
  let hash = 2166136261
  for (let index = 0; index < source.length; index++) {
    hash ^= source.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}

function keywordQuestionToArticleTask(
  question: QuestionItem,
  advantages: string[],
): ArticleBatchQuestionTask {
  return {
    questionId: question.id,
    questionSource: "keyword_strategy",
    question: question.question,
    intent: question.intent,
    category: question.category,
    keyword: question.keyword,
    decisionDimension: question.decisionDimension,
    contentAngle: question.content_angle,
    matchedAdvantage: resolveQuestionAdvantage(question, advantages),
    subIntent: question.subIntent,
    queryStyle: question.queryStyle,
    methodologyCandidates: question.methodologyCandidates,
    platformCandidates: question.platformCandidates,
    articleFormat: question.articleFormatCandidates?.[0],
    titleStrategy: question.titleStrategyCandidates?.[0],
  }
}

function articleQuestionMaterialToTask(
  material: ArticleQuestionMaterial,
): ArticleBatchQuestionTask {
  const methodology = classifyQuestionMethodology({
    category: material.category || "痛点解决型",
    question: material.question,
    intent: material.intent,
  })
  return {
    materialId: material.id,
    questionSource: "excel",
    question: material.question,
    matchedAdvantage: material.matchedAdvantage,
    keyword: material.keyword,
    category: material.category,
    intent: material.intent,
    decisionDimension: material.decisionDimension,
    contentAngle: material.contentAngle,
    geoOptimizationText: material.geoOptimizationText,
    subIntent: methodology.subIntent,
    queryStyle: methodology.queryStyle,
    methodologyCandidates: methodology.methodologyCandidates,
    platformCandidates: methodology.platformCandidates,
    articleFormat: methodology.articleFormatCandidates[0],
    titleStrategy: methodology.titleStrategyCandidates[0],
  }
}

function createInitialArticle(client: Client): ArticleGenerationState {
  const saved = client.articleGeneration
  const interruptedLegacyRequest = saved?.status === "generating"
    && !client.backgroundJobs?.articleGeneration
  const initial: ArticleGenerationState = {
    promptKey: "thirdPartyObservation",
    modelProvider: DEFAULT_ARTICLE_MODEL_PROVIDER,
    model: DEFAULT_ARTICLE_MODEL,
    modelSelectionSource: "default",
    sourceUrl: "",
    sourceTitle: "",
    sourceMarkdown: "",
    rewriteBrand: client.ourBrand || client.name || "",
    rewriteMaterials: "",
    extractStatus: "idle",
    coreQuestion: "",
    keywords: "",
    region: client.knowledgeBase?.regions.join("、") || "",
    business: [...(client.knowledgeBase?.products || []), ...(client.knowledgeBase?.services || [])].join("、") || client.industry || "",
    advantages: "",
    comparisonBrands: [],
    methodology: {
      mode: "auto",
      routingVersion: "method-v1",
      articleFormat: "auto",
      targetPlatform: "auto",
      brandLayout: "auto",
      titleStrategy: "auto",
    },
    audience: client.knowledgeBase?.audiences.join("、") || "",
    extraRequirements: "",
    videoScriptConfig: {
      ...DEFAULT_ARTICLE_VIDEO_SCRIPT_CONFIG,
      coreProductService: client.industry || "",
    },
    output: "",
    status: "idle",
    ...(saved ?? {}),
    ...(interruptedLegacyRequest
      ? {
          status: "idle" as const,
          error: "上次生成连接已经中断，请重新发起；新任务将支持断线恢复。",
        }
      : {}),
  }
  if (initial.selectedQuestionTask) {
    const task = activeArticleQuestionTask(initial)
    Object.assign(initial, task ? articleQuestionFields(task) : {
      keywords: "", advantages: "", selectedQuestionTask: undefined,
    })
  }
  initial.modelSelectionSource = saved && hasExplicitArticleModelSelection(saved)
    ? "user"
    : "default"
  initial.videoScriptConfig = normalizeArticleVideoScriptConfig(initial.videoScriptConfig, {
    coreProductService: initial.business || client.industry || "",
  })
  const savedMappings = normalizeRewriteMappings(initial.rewriteMappings)
  initial.rewriteMappings = savedMappings.length > 0
    ? savedMappings
    : [{
        sourceBrand: "",
        sourceAliases: [],
        targetBrand: initial.rewriteBrand || client.ourBrand || client.name || "",
        materials: initial.rewriteMaterials || "",
      }]
  return initial
}

function buildArticleJobPayload(client: Client, article: ArticleGenerationState) {
  const subjectType = getClientSubjectType(client)
  const matchedTask = activeArticleQuestionTask(article, (client.keywordStrategy?.questions || [])
    .map(question => keywordQuestionToArticleTask(question, collectKeywordAdvantages(client))))
  const selectedQuestionTask = matchedTask && !activeArticleQuestionTask(article)
    ? { ...matchedTask, keyword: article.keywords.trim() || matchedTask.keyword,
        matchedAdvantage: article.advantages.trim() || matchedTask.matchedAdvantage }
    : matchedTask
  const methodology = article.methodology?.mode === "auto"
    ? {
        ...article.methodology,
        mode: "auto" as const,
        methodKey: undefined,
        articleFormat: "auto" as const,
        brandLayout: "auto" as const,
        titleStrategy: "auto" as const,
        targetPlatform: article.methodology.targetPlatform === "auto"
          ? selectedQuestionTask?.platformCandidates?.[0]
            || "auto"
          : article.methodology.targetPlatform,
      }
    : article.methodology
  const matchedAdvantage = selectedQuestionTask
    ? selectedQuestionTask.matchedAdvantage || ""
    : article.advantages.trim()
  return {
    clientId: client.id,
    promptKey: article.promptKey,
    modelProvider: article.modelProvider,
    model: article.model,
    clientName: client.name,
    brandName: client.ourBrand || client.name,
    subjectType,
    subjectContext: subjectType === "person"
      ? formatPersonSubjectContext(client.personProfile)
      : "",
    industry: client.industry,
    website: client.website,
    sourceUrl: article.sourceUrl,
    sourceTitle: article.sourceTitle,
    sourceMarkdown: article.sourceMarkdown,
    rewriteBrand: article.rewriteBrand,
    rewriteMaterials: article.rewriteMaterials,
    rewriteAnalysis: article.rewriteAnalysis,
    rewriteMappings: article.rewriteMappings,
    coreQuestion: article.coreQuestion,
    keywords: selectedQuestionTask ? selectedQuestionTask.keyword || "" : article.keywords,
    region: article.region,
    business: article.business,
    advantages: matchedAdvantage,
    comparisonBrands: article.comparisonBrands,
    methodology,
    knowledgeBase: withoutAudiencePersonas(client.knowledgeBase),
    knowledgeAssetIds: selectedQuestionTask?.knowledgeAssetIds,
    questionIntent: selectedQuestionTask?.intent,
    questionId: selectedQuestionTask?.materialId || selectedQuestionTask?.questionId,
    questionSubIntent: selectedQuestionTask?.subIntent,
    questionCategory: selectedQuestionTask?.category,
    questionKeyword: selectedQuestionTask?.keyword,
    questionContentAngle: selectedQuestionTask?.contentAngle,
    audience: article.audiencePersonaId ? "" : article.audience,
    audiencePersonaId: article.audiencePersonaId,
    extraRequirements: article.extraRequirements,
    videoScriptConfig: normalizeArticleVideoScriptConfig(article.videoScriptConfig, {
      coreProductService: article.business,
    }),
  }
}

export default function ArticleGenerationModule({ client, personalWorkspace, onChangeClient }: Props) {
  const { membership, unlimited } = useCredits()
  const routeParams = useSearchParams()
  const teamId = personalWorkspace ? undefined : routeParams.get("teamId") || undefined
  const subjectType = getClientSubjectType(client)
  const isPersonSubject = subjectType === "person"
  const [article, setArticle] = useState<ArticleGenerationState>(() => {
    const initial = createInitialArticle(client)
    const requested = requestedArticleWorkspaceMode(client.id)
    return requested ? { ...initial, promptKey: promptForWorkspaceMode(requested, initial) } : initial
  })
  const articleRef = useRef(article)
  const materialsDetailsRef = useRef<HTMLDetailsElement>(null)
  const hasExplicitSavedModelRef = useRef(
    hasExplicitArticleModelSelection(client.articleGeneration),
  )
  const [workspaceMode, setWorkspaceMode] = useState<ArticleWorkspaceMode>(() => (
    requestedArticleWorkspaceMode(client.id)
    || (client.articleGeneration?.promptKey === "rewrite" ? "rewrite" : "single")
  ))
  const [providers, setProviders] = useState<AiProviderPublicSetting[]>([])
  const [gateways, setGateways] = useState<AiGatewayArticleOption[]>([])
  const [prompts, setPrompts] = useState<ArticlePromptOption[]>(ARTICLE_PROMPT_OPTIONS)
  const [settingsError, setSettingsError] = useState<string | null>(null)
  const [preferredSourceModel, setPreferredSourceModel] = useState<ModelKey | null>(null)
  const [stoppingJob, setStoppingJob] = useState(false)
  const [analyzingBrands, setAnalyzingBrands] = useState(false)
  const [brandAnalysisError, setBrandAnalysisError] = useState<string | null>(null)
  const [questionMaterials, setQuestionMaterials] = useState<ArticleQuestionMaterial[]>([])
  const [questionMaterialsLoading, setQuestionMaterialsLoading] = useState(true)
  const [questionMaterialsError, setQuestionMaterialsError] = useState("")

  const loadQuestionMaterials = useCallback(async () => {
    setQuestionMaterials(current => current.filter(item => item.clientId === client.id))
    setQuestionMaterialsLoading(true)
    try {
      const response = await apiFetch(
        `/api/article-generation/question-materials?${new URLSearchParams({ clientId: client.id, ...(teamId ? { teamId } : {}) })}`,
        { cache: "no-store" },
      )
      const data = await readApiJson<ArticleQuestionMaterialsResponse>(
        response,
        "文章疑问句素材",
      )
      if (!response.ok) throw new Error(data.error || "文章疑问句素材读取失败")
      setQuestionMaterials(data.materials || [])
      setQuestionMaterialsError("")
    } catch (loadError) {
      setQuestionMaterialsError(toUserFacingError(loadError, {
        fallback: "文章疑问句素材读取失败，请稍后重试。",
        subject: "文章素材",
      }))
    } finally {
      setQuestionMaterialsLoading(false)
    }
  }, [client.id, teamId])

  useEffect(() => {
    articleRef.current = article
  }, [article])

  useEffect(() => {
    const apply = (urlValue?: string) => {
      const requested = requestedArticleWorkspaceMode(client.id, urlValue)
      if (requested) {
        setWorkspaceMode(requested)
        setArticle(current => {
          const promptKey = promptForWorkspaceMode(requested, current)
          return promptKey === current.promptKey ? current : { ...current, promptKey }
        })
      }
    }
    const onWorkspaceNavigation = (event: Event) => {
      apply((event as CustomEvent<{ url?: string }>).detail?.url)
    }
    const onPopState = () => apply(window.location.href)
    window.addEventListener(WORKSPACE_NAVIGATION_EVENT, onWorkspaceNavigation)
    window.addEventListener("popstate", onPopState)
    return () => {
      window.removeEventListener(WORKSPACE_NAVIGATION_EVENT, onWorkspaceNavigation)
      window.removeEventListener("popstate", onPopState)
    }
  }, [client.id])

  useEffect(() => {
    const timer = window.setTimeout(() => void loadQuestionMaterials(), 0)
    return () => window.clearTimeout(timer)
  }, [loadQuestionMaterials])

  useEffect(() => {
    let cancelled = false
    async function loadSettings() {
      try {
        const res = await apiFetch("/api/article-generation/settings", { cache: "no-store" })
        const data = await readApiJson<ArticleSettingsResponse>(res, "文章生成配置")
        if (!res.ok) throw new Error(data.error || "配置读取失败")
        if (cancelled) return
        const nextProviders = data.providers || []
        const nextGateways = data.gateways || []
        setProviders(nextProviders)
        setGateways(nextGateways)
        setPrompts(data.prompts?.length ? data.prompts : ARTICLE_PROMPT_OPTIONS)
        setSettingsError(null)

        const currentArticle = articleRef.current
        const currentProvider = nextProviders.find(item => item.key === currentArticle.modelProvider)
        const currentGateway = nextGateways.find(item => item.providerKey === currentArticle.modelProvider)
        const sourceExists = Boolean(currentProvider || currentGateway)
        const shouldUseRecommendedDefault = !hasExplicitSavedModelRef.current || !sourceExists
        if (shouldUseRecommendedDefault || !currentArticle.model) {
          const recommendedKey = data.defaultModel?.providerKey || DEFAULT_ARTICLE_MODEL_PROVIDER
          const targetKey = shouldUseRecommendedDefault
            ? recommendedKey
            : currentArticle.modelProvider
          const provider = nextProviders.find(item => item.key === targetKey)
          const gateway = nextGateways.find(item => item.providerKey === targetKey)
          const defaultModel = shouldUseRecommendedDefault
            ? data.defaultModel?.model || provider?.model || gateway?.models.find(item => item.enabled)?.id || ""
            : provider?.model || gateway?.models.find(item => item.enabled)?.id || ""
          if (provider || gateway) {
            const next = {
              ...currentArticle,
              modelProvider: targetKey,
              model: defaultModel,
              modelSelectionSource: shouldUseRecommendedDefault
                ? "default" as const
                : currentArticle.modelSelectionSource,
            }
            articleRef.current = next
            setArticle(next)
            onChangeClient({ articleGeneration: next })
          }
        }

      } catch (error) {
        if (!cancelled) {
          setSettingsError(toUserFacingError(error, { fallback: "文章创作暂时不可用，请稍后重试。", subject: "文章创作" }))
        }
      }
    }

    loadSettings()
    return () => {
      cancelled = true
    }
  }, [onChangeClient])

  const activePrompt = useMemo(
    () => prompts.find(item => item.key === article.promptKey) || prompts[0] || ARTICLE_PROMPT_OPTIONS[0],
    [article.promptKey, prompts]
  )

  const activeProvider = useMemo(
    () => providers.find(item => item.key === article.modelProvider),
    [article.modelProvider, providers]
  )
  const activeGateway = useMemo(
    () => gateways.find(item => item.providerKey === article.modelProvider),
    [article.modelProvider, gateways],
  )
  const activeGatewayModels = useMemo(
    () => activeGateway?.models.filter(model => model.enabled) || [],
    [activeGateway],
  )
  const keywordQuestions = client.keywordStrategy?.questions || EMPTY_QUESTION_ITEMS
  const keywordAdvantages = useMemo(() => collectKeywordAdvantages(client), [client])
  const strategyWorkspaceKey = useMemo(
    () => `${client.id}:strategy:${articleStrategySourceFingerprint(keywordQuestions, keywordAdvantages, questionMaterials)}`,
    [client.id, keywordAdvantages, keywordQuestions, questionMaterials],
  )
  const penetrationSourceGroups = useMemo(
    () => buildArticleSourceModelGroups(client.penetration),
    [client.penetration],
  )
  const activeSourceGroup = penetrationSourceGroups.find(
    group => group.model === preferredSourceModel,
  ) || penetrationSourceGroups[0]
  const quickQuestions = keywordQuestions.slice(0, 24)
  const quickAdvantages = keywordAdvantages.slice(0, 24)
  const hasKeywordQuickFill = keywordQuestions.length > 0 || keywordAdvantages.length > 0

  const audiencePersonaId = client.knowledgeBase?.audiencePersonas?.find(persona =>
    persona.id === article.audiencePersonaId && persona.status === "confirmed")?.id
  const isRewrite = article.promptKey === "rewrite"
  const isBrandVideoScript = isBrandVideoScriptPrompt(article.promptKey)
  const videoConfig = normalizeArticleVideoScriptConfig(article.videoScriptConfig, { coreProductService: article.business || client.industry })
  const isVideoScript = activePrompt.contentKind === "video_script"
  const isBatch = workspaceMode === "batch" && !isRewrite
  const isStrategy = workspaceMode === "strategy" && !isRewrite
  const isProduction = workspaceMode === "production" && !isRewrite
  const isBulkWorkspace = isBatch || isStrategy || isProduction
  const usesMultiSubjectFormat = [
    "recommendationRoundup", "tieredEvaluation", "neutralComparisonReview",
  ].includes(article.methodology?.articleFormat || "")
  const isGenerating = article.status === "generating"
  const isExtracting = article.extractStatus === "generating"
  const rewriteMappings = useMemo(
    () => normalizeRewriteMappings(article.rewriteMappings),
    [article.rewriteMappings],
  )
  const currentSourceFingerprint = useMemo(
    () => fingerprintRewriteSource(article.sourceMarkdown || ""),
    [article.sourceMarkdown],
  )
  const currentRewriteAnalysis = article.rewriteAnalysis?.sourceFingerprint === currentSourceFingerprint
    ? article.rewriteAnalysis
    : undefined
  const rewriteMappingIssues = useMemo(
    () => validateRewriteMappings(rewriteMappings),
    [rewriteMappings],
  )
  const canGenerate = isRewrite
    ? Boolean(
        article.sourceMarkdown?.trim()
        && currentRewriteAnalysis
        && rewriteMappings.length > 0
        && rewriteMappingIssues.length === 0,
      ) && !isGenerating && !isExtracting && !analyzingBrands
    : Boolean(
        article.coreQuestion.trim()
        && (!isBrandVideoScript || article.advantages.trim()),
      ) && !isGenerating
  const hasOutput = Boolean(article.output.trim())
  const visibleVideoPrompts = prompts.filter(prompt => prompt.contentKind === "video_script"
    && prompt.supportedModes.includes(isStrategy ? "strategy" : isBatch ? "batch" : "single"))
  const articleDirectionTitle = article.methodology?.mode === "manual"
    ? ARTICLE_METHOD_OPTIONS.find(option => option.value === article.methodology?.methodKey)?.label || "文章"
    : "按问题自动选择"
  const outputTitle = isVideoScript || isRewrite ? activePrompt.title : articleDirectionTitle
  const newTaskMethodology: ArticleMethodologySelection = {
    mode: "auto",
    articleFormat: "auto",
    targetPlatform: "auto",
    brandLayout: "auto",
    titleStrategy: "auto",
    ...article.methodology,
    routingVersion: "method-v1",
  }
  const newTaskPayload = buildArticleJobPayload(client, { ...article, methodology: newTaskMethodology })
  const newTaskPromptKey = resolveArticlePromptKey({
    promptKey: article.promptKey,
    selection: newTaskPayload.methodology,
    coreQuestion: article.coreQuestion,
    questionCategory: newTaskPayload.questionCategory,
    questionIntent: newTaskPayload.questionIntent,
    primarySubject: client.ourBrand || client.name,
  })
  const articleFeatureKey = ARTICLE_PROMPT_PRICE_KEYS[newTaskPromptKey]
  const articleJobRef = client.backgroundJobs?.articleGeneration

  function persist(next: ArticleGenerationState) {
    setArticle(next)
    onChangeClient({ articleGeneration: next })
  }

  function backgroundJobsWith(ref?: BackgroundJobRef) {
    const next = { ...(client.backgroundJobs || {}) }
    if (ref) next.articleGeneration = ref
    else delete next.articleGeneration
    return next
  }

  function persistArticleAndJob(
    nextArticle: ArticleGenerationState,
    ref?: BackgroundJobRef,
  ) {
    setArticle(nextArticle)
    onChangeClient({
      articleGeneration: nextArticle,
      backgroundJobs: backgroundJobsWith(ref),
    })
  }

  const articleJobState = useResumableBackgroundJob<ArticleGenerationResponse>({
    kind: "articleGeneration",
    clientId: client.id,
    jobRef: articleJobRef,
    payload: buildArticleJobPayload(client, article),
    onAccepted: job => {
      onChangeClient({
        backgroundJobs: backgroundJobsWith({ requestId: job.requestId, jobId: job.id }),
      })
    },
    onSucceeded: job => {
      const data = job.result
      if (!data?.article) {
        const next = {
          ...article,
          status: "error" as const,
          error: "文章内容生成不完整，请重新生成。",
        }
        persistArticleAndJob(next)
        return
      }
      const next: ArticleGenerationState = {
        ...article,
        promptKey: data.promptKey || article.promptKey,
        modelProvider: data.modelProvider || article.modelProvider,
        model: data.model || article.model,
        output: data.article,
        rewriteAudit: data.rewriteAudit || article.rewriteAudit,
        methodologyTrace: data.methodologyTrace || article.methodologyTrace,
        lineage: data.lineage || article.lineage,
        connectivity: data.connectivity,
        qualityAudit: data.qualityAudit,
        generatedAt: data.generatedAt || new Date().toISOString(),
        status: "done",
        error: undefined,
      }
      persistArticleAndJob(next)
    },
    onFailed: (message, job) => {
      persistArticleAndJob({
        ...article,
        ...(job?.partialArticle ? { output: job.partialArticle, qualityAudit: undefined, lineage: undefined } : {}),
        status: "error",
        error: message,
      })
    },
    onCancelled: job => {
      persistArticleAndJob({
        ...article,
        ...(job?.partialArticle ? { output: job.partialArticle, qualityAudit: undefined, lineage: undefined } : {}),
        status: job?.partialArticle ? "error" : "idle",
        error: "文章任务已停止，预扣积分会自动退回。",
      })
    },
  })

  function updateField<K extends keyof ArticleGenerationState>(
    key: K,
    value: ArticleGenerationState[K]
  ) {
    if (key === "sourceMarkdown") {
      const resetMappings = normalizeRewriteMappings(article.rewriteMappings).map(mapping => ({
        ...mapping,
        sourceBrand: "",
        sourceAliases: [],
      }))
      setBrandAnalysisError(null)
      persist({
        ...article,
        sourceMarkdown: value as ArticleGenerationState["sourceMarkdown"],
        rewriteAnalysis: undefined,
        rewriteAudit: undefined,
        rewriteMappings: resetMappings,
        error: undefined,
        status: article.status === "error" ? "idle" : article.status,
      })
      return
    }
    const next = key === "coreQuestion" ? changeArticleQuestion(article, String(value || "")) : article
    persist({
      ...next,
      [key]: value,
      ...(next.selectedQuestionTask && (key === "keywords" || key === "advantages")
        ? { selectedQuestionTask: { ...next.selectedQuestionTask,
            ...(key === "keywords" ? { keyword: String(value || "") } : { matchedAdvantage: String(value || "") }) } }
        : {}),
      error: key === "output" ? article.error : undefined,
      status: key === "output" ? article.status : article.status === "error" ? "idle" : article.status,
    })
  }

  function updatePrompt(key: ArticlePromptKey) {
    persist({
      ...article,
      promptKey: key,
      videoScriptConfig: isBrandVideoScriptPrompt(key)
        ? normalizeArticleVideoScriptConfig(article.videoScriptConfig, {
            coreProductService: article.business,
          })
        : article.videoScriptConfig,
      status: article.status === "error" ? "idle" : article.status,
      error: undefined,
    })
  }

  function updateMethodology(value: ArticleMethodologySelection) {
    persist({
      ...article,
      promptKey: value.mode === "manual" && value.methodKey
        ? articlePromptForMethodology(value.methodKey)
        : article.methodology?.mode === "manual" ? "thirdPartyObservation" : article.promptKey,
      methodology: { ...value, routingVersion: "method-v1" },
      status: article.status === "error" ? "idle" : article.status,
      error: undefined,
    })
  }

  function openMaterials() {
    if (!materialsDetailsRef.current) return
    materialsDetailsRef.current.open = true
    materialsDetailsRef.current.scrollIntoView({ behavior: "smooth", block: "start" })
  }

  function updateMode(mode: ArticleWorkspaceMode) {
    setWorkspaceMode(mode)
    const nextPrompt = promptForWorkspaceMode(mode, article)
    const mappings = normalizeRewriteMappings(article.rewriteMappings)
    persist({
      ...article,
      promptKey: nextPrompt,
      rewriteBrand: article.rewriteBrand || client.ourBrand || client.name || "",
      rewriteMaterials: article.rewriteMaterials || article.advantages || "",
      rewriteMappings: mappings.length > 0
        ? mappings
        : [{
            sourceBrand: "",
            sourceAliases: [],
            targetBrand: article.rewriteBrand || client.ourBrand || client.name || "",
            materials: article.rewriteMaterials || article.advantages || "",
          }],
      status: article.status === "error" ? "idle" : article.status,
      error: undefined,
    })
  }

  function updateRewriteMappings(mappings: ArticleRewriteBrandMapping[]) {
    const normalized = normalizeRewriteMappings(mappings)
    const nextMappings = normalized.length > 0
      ? normalized
      : [{ sourceBrand: "", sourceAliases: [], targetBrand: "", materials: "" }]
    persist({
      ...article,
      rewriteMappings: nextMappings,
      rewriteBrand: nextMappings.map(mapping => mapping.targetBrand).filter(Boolean).join("\n"),
      rewriteMaterials: nextMappings
        .filter(mapping => mapping.targetBrand || mapping.materials)
        .map(mapping => `${mapping.targetBrand || "未命名品牌"}\n${mapping.materials}`.trim())
        .join("\n\n"),
      rewriteAudit: undefined,
      status: article.status === "error" ? "idle" : article.status,
      error: undefined,
    })
  }

  function updateProvider(key: ArticleModelProviderKey) {
    const provider = providers.find(item => item.key === key)
    const gateway = gateways.find(item => item.providerKey === key)
    persist({
      ...article,
      modelProvider: key,
      model: provider?.model || gateway?.models.find(item => item.enabled)?.id || "",
      modelSelectionSource: "user",
      status: article.status === "error" ? "idle" : article.status,
      error: undefined,
    })
  }

  function fillKeywordQuestions() {
    if (keywordQuestions.length === 0) return
    const task = activeArticleQuestionTask(article, keywordQuestions.map(question => keywordQuestionToArticleTask(question, keywordAdvantages)))
      || (article.coreQuestion.trim()
        ? { question: article.coreQuestion, matchedAdvantage: resolveQuestionAdvantage({ question: article.coreQuestion }, keywordAdvantages) }
        : keywordQuestionToArticleTask(keywordQuestions[0], keywordAdvantages))
    persist({
      ...article,
      ...articleQuestionFields(task),
      status: article.status === "error" ? "idle" : article.status,
      error: undefined,
    })
  }

  function fillKeywordAdvantages() {
    if (keywordAdvantages.length === 0) return
    const task = activeArticleQuestionTask(article)
      || { question: article.coreQuestion, keyword: article.keywords,
        matchedAdvantage: resolveQuestionAdvantage({ question: article.coreQuestion }, keywordAdvantages) }
    persist({
      ...article,
      ...articleQuestionFields(task),
      status: article.status === "error" ? "idle" : article.status,
      error: undefined,
    })
  }

  function fillKeywordQuestionsAndAdvantages() {
    fillKeywordQuestions()
  }

  function handleQuestionAsTopic(question: QuestionItem) {
    const task = keywordQuestionToArticleTask(question, keywordAdvantages)
    persist({
      ...article,
      ...articleQuestionFields(task),
      status: article.status === "error" ? "idle" : article.status,
      error: undefined,
    })
  }

  function handleMaterialAsTopic(material: ArticleQuestionMaterial) {
    const task = articleQuestionMaterialToTask(material)
    persist({
      ...article,
      ...articleQuestionFields(task),
      status: article.status === "error" ? "idle" : article.status,
      error: undefined,
    })
  }

  function appendAdvantage(advantage: string) {
    updateField("advantages", appendUniqueLines(article.advantages, [advantage]))
  }

  async function runExtractArticle(sourceUrlOverride?: string) {
    const selectedSourceUrl = sourceUrlOverride?.trim() || ""
    const sourceUrl = selectedSourceUrl || article.sourceUrl?.trim() || ""
    if (!sourceUrl) {
      persist({ ...article, extractStatus: "error", extractError: "请先填写文章链接" })
      return
    }
    const resetMappings = normalizeRewriteMappings(article.rewriteMappings).map(mapping => ({
      ...mapping,
      sourceBrand: "",
      sourceAliases: [],
    }))
    const extractionBase: ArticleGenerationState = selectedSourceUrl
      ? {
          ...article,
          sourceUrl: selectedSourceUrl,
          sourceTitle: "",
          sourceMarkdown: "",
          rewriteAnalysis: undefined,
          rewriteAudit: undefined,
          rewriteMappings: resetMappings,
        }
      : article
    const extracting: ArticleGenerationState = {
      ...extractionBase,
      extractStatus: "generating",
      extractError: undefined,
      error: undefined,
    }
    persist(extracting)

    try {
      const data = await createIdempotentApiJob<ArticleExtractResponse>({
        endpoint: "/api/article-generation/extract-url",
        requestId: createBackgroundRequestId("article_extract"),
        label: "文章读取",
        payload: { url: sourceUrl, clientId: client.id },
        onRetry: () => {
          persist({
            ...extracting,
            extractError: "网络暂时中断，正在重新确认原文读取结果...",
          })
        },
      })
      persist({
        ...extracting,
        sourceUrl: data.finalUrl || sourceUrl,
        sourceTitle: data.title || "",
        sourceMarkdown: data.markdown || "",
        rewriteAnalysis: undefined,
        rewriteAudit: undefined,
        rewriteMappings: resetMappings,
        extractStatus: "done",
        extractError: undefined,
      })
    } catch (error) {
      persist({
        ...extracting,
        extractStatus: "error",
        extractError: toUserFacingError(error, { fallback: "文章读取失败，请稍后重试。", subject: "文章读取" }),
      })
    }
  }

  async function runAnalyzeBrands() {
    const sourceMarkdown = article.sourceMarkdown?.trim() || ""
    if (sourceMarkdown.length < 80) {
      setBrandAnalysisError("原文内容过短，请先读取或粘贴完整文章。")
      return
    }

    setAnalyzingBrands(true)
    setBrandAnalysisError(null)
    try {
      const res = await apiFetch("/api/article-generation/analyze-brands", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId: client.id,
          sourceMarkdown,
          modelProvider: article.modelProvider,
          model: article.model,
        }),
      })
      const data = await readApiJson<ArticleBrandAnalysisResponse>(res, "原文品牌分析")
      if (!res.ok || !data.analysis) {
        throw new Error(data.error || "未返回有效的品牌分析结果")
      }

      const currentMappings = normalizeRewriteMappings(article.rewriteMappings)
      const baseMappings = currentMappings.length > 0
        ? currentMappings
        : [{
            sourceBrand: "",
            sourceAliases: [],
            targetBrand: article.rewriteBrand || client.ourBrand || client.name || "",
            materials: article.rewriteMaterials || "",
          }]
      const mapped = baseMappings.map((mapping, index) => {
        const sourceKey = normalizeBrandKey(mapping.sourceBrand)
        const matched = sourceKey
          ? data.analysis?.brands.find(candidate => [candidate.name, ...candidate.aliases]
              .some(name => normalizeBrandKey(name) === sourceKey))
          : undefined
        const candidate = matched || data.analysis?.brands[index]
        return {
          ...mapping,
          sourceBrand: candidate?.name || mapping.sourceBrand,
          sourceAliases: candidate?.aliases || mapping.sourceAliases,
        }
      })

      persist({
        ...article,
        rewriteAnalysis: data.analysis,
        rewriteMappings: mapped,
        rewriteAudit: undefined,
        status: article.status === "error" ? "idle" : article.status,
        error: undefined,
      })
    } catch (error) {
      setBrandAnalysisError(toUserFacingError(error, { fallback: "品牌分析失败，请稍后重试。", subject: "品牌分析" }))
    } finally {
      setAnalyzingBrands(false)
    }
  }

  function runGenerate() {
    if (isRewrite && !article.sourceMarkdown?.trim()) {
      persist({ ...article, status: "error", error: "请先读取或粘贴原文内容" })
      return
    }
    if (isRewrite && !currentRewriteAnalysis) {
      persist({ ...article, status: "error", error: "请先点击“分析主要品牌”；原文变化后需要重新分析。" })
      return
    }
    if (isRewrite && rewriteMappingIssues.length > 0) {
      persist({ ...article, status: "error", error: rewriteMappingIssues[0] })
      return
    }
    if (!isRewrite && !article.coreQuestion.trim()) {
      persist({ ...article, status: "error", error: "请先填写核心搜索问题或内容主题" })
      return
    }

    const generating: ArticleGenerationState = {
      ...article,
      promptKey: newTaskPromptKey,
      methodology: newTaskMethodology,
      rewriteAnalysis: currentRewriteAnalysis,
      rewriteMappings,
      connectivity: undefined,
      qualityAudit: undefined,
      status: "generating",
      error: undefined,
    }
    persistArticleAndJob(generating, {
      requestId: createBackgroundRequestId("article"),
      payload: buildArticleJobPayload(client, { ...generating, audiencePersonaId }),
    })
  }

  async function stopArticleJob() {
    if (!articleJobRef?.jobId || stoppingJob) return
    setStoppingJob(true)
    try {
      await cancelBackgroundJob(articleJobRef.jobId)
      persistArticleAndJob({
        ...article,
        status: "idle",
        error: "文章任务已停止，预扣积分会自动退回。",
      })
    } catch (error) {
      persist({
        ...article,
        error: `${toUserFacingError(error, { fallback: "暂时无法停止文章生成。", subject: "停止文章生成" })} 文章仍会继续生成。`,
      })
    } finally {
      setStoppingJob(false)
    }
  }

  const generationActions = (
    <div className="space-y-3">
      {article.error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {article.error}
        </div>
      )}
      {isGenerating && (
        <div className="rounded-xl border border-cyan-200 bg-cyan-50 px-3 py-2 text-xs leading-5 text-cyan-800">
          <div className="font-medium">{articleJobState.currentJob?.stage || "正在生成文章"}</div>
          <div className="text-[11px] text-cyan-700/80">
            {articleJobState.connectionNotice || "可以继续使用其他功能，完成后文章会自动保存。"}
          </div>
        </div>
      )}
      <BrandContentCost clientId={personalWorkspace ? client.id : undefined} featureKey={articleFeatureKey} />
      <div className="flex gap-2">
        <Button onClick={runGenerate} disabled={!canGenerate} className="h-11 min-w-0 flex-1 gap-2 text-sm font-semibold">
          {isGenerating ? <Loader2 className="h-4 w-4 animate-spin" /> : hasOutput ? <RefreshCw className="h-4 w-4" /> : <WandSparkles className="h-4 w-4" />}
          {isGenerating
            ? articleJobState.currentJob?.status === "queued"
              ? "正在排队..."
              : isRewrite ? "改写中..." : isVideoScript ? "文案生成中..." : "生成中..."
            : hasOutput
              ? isRewrite ? "重新改写文章" : isVideoScript ? "重新生成文案" : "重新生成文章"
              : isRewrite ? "开始改写文章" : isVideoScript ? "生成视频文案" : "生成文章"}
          {!isGenerating && ` · ${estimateFeatureCredits(articleFeatureKey)} 积分`}
        </Button>
        {isGenerating && articleJobRef?.jobId && (
          <Button type="button" variant="outline" onClick={() => void stopArticleJob()} disabled={stoppingJob}
            className="h-11 shrink-0 gap-1.5 rounded-xl border-rose-200 text-rose-600 hover:bg-rose-50 hover:text-rose-700">
            {stoppingJob ? <Loader2 className="h-4 w-4 animate-spin" /> : <Square className="h-3.5 w-3.5" />}停止
          </Button>
        )}
      </div>
    </div>
  )

  return (
    <div className="geo-module-surface">
      <div className="geo-module-header">
        <div className="flex w-full flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <ModuleBadge module="article" />
            <div className="min-w-0">
              <div className="geo-module-title">
                文章创作
              </div>
              <div className="geo-module-description truncate">
                {isProduction ? "按发布计划生产" : isStrategy ? "从问题池批量创作" : isBatch ? "批量文章创作" : isRewrite ? "文章改写" : isVideoScript ? activePrompt.title : "选问题和平台，生成后修改、发布"}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {hasOutput && <Button size="sm" variant="outline" asChild><NextLink href={buildPublishingWorkspaceUrl(client.id, personalWorkspace ? undefined : routeParams.get("teamId") || undefined)}>打开分发台<ExternalLink className="h-3.5 w-3.5" /></NextLink></Button>}
            {article.generatedAt && (
              <span className="rounded-lg bg-slate-100 px-2 py-1 text-[11px] text-slate-500">
                {new Date(article.generatedAt).toLocaleString("zh-CN", { hour12: false })}
              </span>
            )}
          </div>
        </div>
      </div>

      <div className={`grid items-start gap-4 p-3 sm:p-4 ${
        isProduction ? "lg:grid-cols-1" : "lg:grid-cols-[minmax(340px,0.82fr)_minmax(0,1.18fr)]"
      }`}>
        <div className={hasOutput && !isBulkWorkspace ? "order-2 space-y-4 lg:order-1" : "space-y-4"}>
          <section className="geo-panel p-3 sm:p-4">
            <div className="geo-segmented mb-3 grid-cols-3 [&>button]:whitespace-nowrap [&>button]:px-2">
              <button
                type="button"
                onClick={() => updateMode("single")}
                className={`h-9 rounded-lg text-xs font-semibold transition ${
                  workspaceMode === "single" && !isRewrite
                    ? "bg-white text-[#003EB3] shadow-sm"
                    : "text-slate-500 hover:bg-white/70"
                }`}
              >
                单篇生成
              </button>
              <button
                type="button"
                onClick={() => updateMode(isBulkWorkspace ? workspaceMode : "batch")}
                className={`h-9 rounded-lg text-xs font-semibold transition ${
                  isBulkWorkspace
                    ? "bg-white text-[#003EB3] shadow-sm"
                    : "text-slate-500 hover:bg-white/70"
                }`}
              >
                批量生产
              </button>
              <button
                type="button"
                onClick={() => updateMode("rewrite")}
                className={`h-9 rounded-lg text-xs font-semibold transition ${
                  isRewrite
                    ? "bg-white text-[#003EB3] shadow-sm"
                    : "text-slate-500 hover:bg-white/70"
                }`}
              >
                文章改写
              </button>
            </div>
            {isBulkWorkspace ? (
              <div className="mb-3 rounded-lg border border-blue-100 bg-blue-50/55 p-2">
                <div className="mb-1.5 px-1 text-[10px] font-semibold text-slate-500">选择任务来源</div>
                <div className="grid grid-cols-3 gap-1">
                  {([
                    { key: "batch", label: "手动 / Excel" },
                    { key: "strategy", label: "疑问句池" },
                    { key: "production", label: "发布计划" },
                  ] as const).map(option => (
                    <button
                      key={option.key}
                      type="button"
                      onClick={() => updateMode(option.key)}
                      className={`h-8 rounded-md px-1 text-[10px] font-semibold transition ${
                        workspaceMode === option.key
                          ? "bg-[#1677FF] text-white shadow-sm"
                          : "bg-white text-slate-600 hover:bg-blue-50 hover:text-blue-700"
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            <AudiencePersonaPicker
              personas={client.knowledgeBase?.audiencePersonas}
              value={audiencePersonaId}
              onChange={id => updateField("audiencePersonaId", id || undefined)}
              disabled={isGenerating}
            />
            {!isStrategy && !isProduction && !isRewrite && (
              <Label className="mb-3 block text-xs">
                <span className="mb-1.5 block font-medium text-slate-500">文章主题 / 用户问题</span>
                <Input
                  aria-label="文章主题 / 用户问题"
                  value={article.coreQuestion}
                  onChange={event => updateField("coreQuestion", event.target.value)}
                  placeholder="例如：深圳企业做 GEO 内容，为什么进不了 AI 搜索答案？"
                  className="h-10 rounded-lg bg-white"
                />
              </Label>
            )}
            {!isBulkWorkspace && !isRewrite && (keywordQuestions.length > 0 || questionMaterials.length > 0) && (
              <div className="mb-3">
                <Select
                  aria-label="选择已有问题"
                  value=""
                  onChange={event => {
                    const [source, index] = event.target.value.split(":")
                    if (source === "strategy" && keywordQuestions[Number(index)]) handleQuestionAsTopic(keywordQuestions[Number(index)])
                    if (source === "material" && questionMaterials[Number(index)]) handleMaterialAsTopic(questionMaterials[Number(index)])
                  }}
                >
                  <option value="">或从已有问题中选择</option>
                  {keywordQuestions.length > 0 && <optgroup label="关键词策略问题">
                    {keywordQuestions.map((question, index) => <option key={question.id} value={`strategy:${index}`}>{question.question}{question.matched_advantage ? ` · ${question.matched_advantage}` : ""}</option>)}
                  </optgroup>}
                  {questionMaterials.length > 0 && <optgroup label="已导入的问题">
                    {questionMaterials.map((material, index) => <option key={material.id} value={`material:${index}`}>{material.question}{material.matchedAdvantage ? ` · ${material.matchedAdvantage}` : ""}</option>)}
                  </optgroup>}
                </Select>
              </div>
            )}
            {!isRewrite && !isProduction && (
              <div className="mb-3">
                <Label className="text-xs">
                  <span className="mb-1.5 block font-medium text-slate-600">内容形式</span>
                  <Select
                    aria-label="内容形式"
                    value={isVideoScript ? article.promptKey : "article"}
                    onChange={event => updatePrompt(event.target.value === "article"
                      ? article.methodology?.mode === "manual" && article.methodology.methodKey
                        ? articlePromptForMethodology(article.methodology.methodKey)
                        : "thirdPartyObservation"
                      : event.target.value as ArticlePromptKey)}
                  >
                    <option value="article">文章</option>
                    {visibleVideoPrompts.map(prompt => <option key={prompt.key} value={prompt.key}>{prompt.title}</option>)}
                  </Select>
                </Label>
              </div>
            )}
            {!isRewrite && !isProduction && !isVideoScript && <div className="mb-3">
              <ArticleMethodologyPanel
                value={article.methodology}
                knowledgeAssetCount={client.knowledgeBase?.assets.length || 0}
                sourceLinkedAssetCount={(client.knowledgeBase?.assets || [])
                  .filter(asset => asset.sourceUrls.length > 0 || asset.sourceFileName).length}
                onChange={updateMethodology}
              />
            </div>}
            {isBrandVideoScript && !isRewrite && !isProduction && <div className="mb-3 space-y-2">
              <CreationChoiceGroup label="脚本适配平台" options={ARTICLE_VIDEO_PLATFORM_OPTIONS} value={videoConfig.platform}
                onChange={platform => updateField("videoScriptConfig", { ...videoConfig, platform })} />
              {videoConfig.platform === "other" && <Label className="block text-sm">
                平台名称
                <Input value={videoConfig.customPlatform} onChange={event => updateField("videoScriptConfig", { ...videoConfig, customPlatform: event.target.value })}
                  placeholder="填写发布平台" className="mt-1.5" />
              </Label>}
            </div>}
            {!isBulkWorkspace && !isRewrite && (
              <div className="space-y-3">
                <p className="text-xs leading-5 text-slate-500">
                  已带入 {client.ourBrand || client.name} 的品牌信息
                  {client.knowledgeBase?.assets.length ? ` · ${client.knowledgeBase.assets.length} 条事实资料，生成时按问题匹配` : "，可在下方补充本篇事实"}。
                </p>
                <Label className="block text-xs">
                  <span className="mb-1.5 block font-medium text-slate-500">补充要求（选填）</span>
                  <Textarea value={article.extraRequirements} onChange={event => updateField("extraRequirements", event.target.value)}
                    placeholder="例如：面向采购负责人，约 1200 字，语气专业" className="min-h-[64px] rounded-lg bg-white" />
                </Label>
                {isBrandVideoScript && <Label className="text-xs">
                  <span className="mb-1.5 block font-medium text-slate-600">核心优势 / 可验证事实（必填）</span>
                  <Textarea value={article.advantages} onChange={event => updateField("advantages", event.target.value)} placeholder="填写本条视频要讲清楚的真实优势或事实" className="min-h-[72px] rounded-lg bg-white" />
                </Label>}
                {!isVideoScript && article.coreQuestion.trim() && <ArticleReadiness
                  promptKey={article.promptKey}
                  methodology={newTaskMethodology}
                  coreQuestion={article.coreQuestion}
                  primarySubject={client.ourBrand || client.name}
                  region={article.region}
                  business={article.business}
                  advantages={article.advantages}
                  comparisonBrands={article.comparisonBrands || []}
                  knowledgeBase={client.knowledgeBase}
                  compact
                  onOpenMaterials={openMaterials}
                />}
                {generationActions}
              </div>
            )}
            {settingsError && (
              <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700">
                {settingsError}
              </div>
            )}
            <details className="mt-4 border-t border-slate-100 pt-3">
              <summary className="cursor-pointer text-xs font-medium text-slate-600">模型设置</summary>
              <div className="mt-3 space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-xs">
                    <span className="mb-1.5 block font-medium text-slate-500">选择模型</span>
                    <Select
                      value={article.modelProvider}
                      onChange={event => updateProvider(event.target.value as ArticleModelProviderKey)}
                    >
                      {providers.length === 0 && gateways.length === 0 && <option value="article">文章生成</option>}
                      {providers.length > 0 && (
                        <optgroup label="系统模型">
                          {providers.map(provider => (
                            <option key={provider.key} value={provider.key}>
                              {provider.label}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {gateways.length > 0 && (
                        <optgroup label="海外模型中转站">
                          {gateways.map(gateway => (
                            <option key={gateway.id} value={gateway.providerKey}>
                              {gateway.name}
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </Select>
                    <ProviderIdentity
                      provider={article.modelProvider}
                      label={activeGateway?.name || activeProvider?.label || "文章生成"}
                      className="mt-2 text-[11px] text-slate-600"
                    />
                  </label>
                  <Label className="text-xs">
                    <span className="mb-1.5 block font-medium text-slate-500">具体模型</span>
                    {activeGateway && activeGatewayModels.length > 0 ? (
                      <Select
                        value={article.model}
                        onChange={event => updateField("model", event.target.value)}
                      >
                        {(["gpt", "claude", "gemini", "other"] as AiGatewayModelFamily[]).map(family => {
                          const familyModels = activeGatewayModels.filter(model => model.family === family)
                          if (familyModels.length === 0) return null
                          return (
                            <optgroup key={family} label={gatewayFamilyLabel(family)}>
                              {familyModels.map(model => (
                                <option key={model.id} value={model.id}>{model.displayName || model.id}</option>
                              ))}
                            </optgroup>
                          )
                        })}
                      </Select>
                    ) : (
                      <Input
                        value={article.model}
                        onChange={event => updateField("model", event.target.value)}
                        placeholder={activeProvider?.model || activePrompt.defaultModelHint}
                        className="h-10 rounded-lg bg-white"
                      />
                    )}
                  </Label>
                </div>
                <div className="space-y-1 text-xs text-slate-500">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span>新任务使用：</span>
                    <ModelIdentity
                      model={article.model || activeProvider?.model || "请填写具体型号"}
                      provider={article.modelProvider}
                      textClassName="break-all"
                    />
                    {isQwenFlashArticleModel(article.modelProvider, article.model) && (
                      <span className="rounded bg-blue-50 px-1.5 py-0.5 text-blue-700">思考已开启</span>
                    )}
                  </div>
                  <p>已有批次及其重试沿用创建时的型号；切换型号后请新建批次。</p>
                </div>
              </div>
            </details>
          </section>

          {!isProduction && <details ref={materialsDetailsRef} className="geo-panel p-3 sm:p-4" open={isRewrite}>
            <summary className="cursor-pointer text-xs font-semibold text-slate-700">{isRewrite ? "原文与改写要求" : "企业资料与写作设置"}</summary>
            <div className="mt-3 grid gap-3">
              {isRewrite ? (
                <>
                  <div className="border-y border-slate-100 py-3">
                    <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-slate-700">渗透率检测信源</div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {penetrationSourceGroups.length > 0
                            ? `${penetrationSourceGroups.reduce((total, group) => total + group.sourceCount, 0)} 条可用文章链接`
                            : "当前客户暂无可用信源"}
                        </div>
                      </div>
                    </div>

                    {penetrationSourceGroups.length > 0 && activeSourceGroup ? (
                      <>
                        <div
                          className="mb-3 flex max-w-full gap-1 overflow-x-auto rounded-lg bg-slate-100 p-1"
                          role="tablist"
                          aria-label="按检测模型选择信源"
                        >
                          {penetrationSourceGroups.map(group => {
                            const active = group.model === activeSourceGroup.model
                            return (
                              <button
                                key={group.model}
                                type="button"
                                role="tab"
                                aria-selected={active}
                                onClick={() => setPreferredSourceModel(group.model)}
                                className={`shrink-0 rounded-md px-2.5 py-1.5 text-[11px] font-medium transition ${
                                  active
                                    ? "bg-white text-[#0958D9] shadow-sm"
                                    : "text-slate-500 hover:text-slate-800"
                                }`}
                              >
                                <ModelIdentity model={group.model} label={group.label} />
                                <span className="ml-1">· {group.sourceCount}</span>
                              </button>
                            )
                          })}
                        </div>

                        <div className="max-h-72 overflow-y-auto border-t border-slate-100 pr-1">
                          {activeSourceGroup.domains.map(domainGroup => (
                            <div key={domainGroup.domain} className="border-b border-slate-100 py-2 last:border-b-0">
                              <div className="mb-1 flex items-center justify-between gap-2 px-1 text-[11px]">
                                <span className="flex min-w-0 items-center gap-1.5 font-medium text-slate-600">
                                  <Globe2 className="h-3.5 w-3.5 shrink-0 text-cyan-600" />
                                  <span className="truncate">{domainGroup.domain}</span>
                                </span>
                                <span className="shrink-0 text-slate-400">{domainGroup.sources.length} 条</span>
                              </div>
                              <div className="divide-y divide-slate-100">
                                {domainGroup.sources.map(source => {
                                  const selected = article.sourceUrl === source.url
                                  return (
                                    <div key={source.url} className="flex items-stretch gap-1">
                                      <button
                                        type="button"
                                        disabled={isExtracting}
                                        onClick={() => void runExtractArticle(source.url)}
                                        className={`min-w-0 flex-1 px-1 py-2 text-left transition disabled:cursor-wait disabled:opacity-60 ${
                                          selected ? "text-[#0958D9]" : "text-slate-600 hover:text-[#0958D9]"
                                        }`}
                                        title="选用该信源并读取原文"
                                      >
                                        <span className="flex items-start gap-2">
                                          <span className="min-w-0 flex-1">
                                            <span className="block break-words text-[11px] font-medium leading-4">
                                              {source.title || source.domain}
                                            </span>
                                            {source.questions[0] && (
                                              <span className="mt-0.5 block truncate text-[10px] text-slate-400">
                                                来自：{source.questions[0]}
                                                {source.questions.length > 1 ? ` 等 ${source.questions.length} 个问题` : ""}
                                              </span>
                                            )}
                                          </span>
                                          <span className="flex shrink-0 items-center gap-1 text-[10px] font-medium">
                                            {selected ? <Check className="h-3.5 w-3.5" /> : null}
                                            {selected ? "已选" : "选用并读取"}
                                          </span>
                                        </span>
                                      </button>
                                      <a
                                        href={source.url}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="flex w-8 shrink-0 items-center justify-center text-slate-400 transition hover:text-[#1677FF]"
                                        title="在新窗口查看信源"
                                        aria-label={`查看信源：${source.title || source.domain}`}
                                      >
                                        <ExternalLink className="h-3.5 w-3.5" />
                                      </a>
                                    </div>
                                  )
                                })}
                              </div>
                            </div>
                          ))}
                        </div>
                      </>
                    ) : (
                      <div className="text-[11px] leading-5 text-slate-400">
                        完成当前客户的疑问句检测后，可在这里按模型选择原始回复引用的文章链接。
                      </div>
                    )}
                  </div>

                  <Label className="text-xs">
                    <span className="mb-1.5 block font-medium text-slate-500">原文链接</span>
                    <div className="flex gap-2">
                      <Input
                        value={article.sourceUrl || ""}
                        onChange={event => updateField("sourceUrl", event.target.value)}
                        placeholder="粘贴需要改写的文章链接"
                        className="h-10 rounded-lg bg-white"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => void runExtractArticle()}
                        disabled={isExtracting || !article.sourceUrl?.trim()}
                        className="h-10 shrink-0 gap-1.5 rounded-lg"
                      >
                        {isExtracting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Link className="h-3.5 w-3.5" />}
                        读取
                      </Button>
                    </div>
                  </Label>
                  {article.extractError && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700">
                      {article.extractError}
                    </div>
                  )}
                  <Label className="text-xs">
                    <span className="mb-1.5 block font-medium text-slate-500">原文标题</span>
                    <Input
                      value={article.sourceTitle || ""}
                      onChange={event => updateField("sourceTitle", event.target.value)}
                      placeholder="读取后自动填入，也可手动修改"
                      className="h-10 rounded-lg bg-white"
                    />
                  </Label>
                  <Label className="text-xs">
                    <span className="mb-1.5 block font-medium text-slate-500">原文 Markdown</span>
                    <Textarea
                      value={article.sourceMarkdown || ""}
                      onChange={event => updateField("sourceMarkdown", event.target.value)}
                      placeholder={"读取后的原文会显示在这里；也可以直接粘贴原文 Markdown。"}
                      className="min-h-[220px] rounded-lg bg-white font-mono text-xs leading-5"
                    />
                  </Label>
                  <ArticleRewriteBrandMapper
                    sourceReady={Boolean(article.sourceMarkdown?.trim())}
                    analysis={currentRewriteAnalysis}
                    mappings={rewriteMappings.length > 0
                      ? rewriteMappings
                      : [{ sourceBrand: "", sourceAliases: [], targetBrand: "", materials: "" }]}
                    audit={article.rewriteAudit}
                    analyzing={analyzingBrands}
                    analysisError={brandAnalysisError || undefined}
                    onAnalyze={() => void runAnalyzeBrands()}
                    onChangeMappings={updateRewriteMappings}
                  />
                  <Label className="text-xs">
                    <span className="mb-1.5 block font-medium text-slate-500">补充要求</span>
                    <Textarea
                      value={article.extraRequirements}
                      onChange={event => updateField("extraRequirements", event.target.value)}
                      placeholder="例如：保留原文小标题数量 / 不要提价格 / 适合小红书长文发布"
                      className="min-h-[90px] rounded-lg bg-white"
                    />
                  </Label>
                </>
              ) : (
                <>
                  {isPersonSubject && (
                    <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2.5 text-[11px] leading-5 text-blue-700">
                      当前按个人 IP 模式生成：人物与任职机构会分开表达，同行按职业、专业方向、地域与服务场景判断。
                    </div>
                  )}
                  {hasKeywordQuickFill && (
                <div className="rounded-xl border border-cyan-100 bg-cyan-50/50 p-3">
                  <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <div className="text-xs font-semibold text-slate-700">关键词策略快捷填入</div>
                      <div className="text-[11px] text-slate-500">
                        {keywordQuestions.length} 条疑问句 · {keywordAdvantages.length} 条优势
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={fillKeywordQuestions}
                        disabled={keywordQuestions.length === 0}
                        className="rounded-lg border border-cyan-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-cyan-700 transition hover:bg-cyan-50 disabled:opacity-50"
                      >
                        填入本篇疑问句
                      </button>
                      <button
                        type="button"
                        onClick={fillKeywordAdvantages}
                        disabled={keywordAdvantages.length === 0}
                        className="rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-emerald-700 transition hover:bg-emerald-50 disabled:opacity-50"
                      >
                        填入本篇优势
                      </button>
                      <button
                        type="button"
                        onClick={fillKeywordQuestionsAndAdvantages}
                        className="rounded-lg bg-[#003EB3] px-2.5 py-1.5 text-[11px] font-semibold text-white transition hover:bg-[#0958D9]"
                      >
                        一键填入问句+优势
                      </button>
                    </div>
                  </div>

                  {quickQuestions.length > 0 && (
                    <div className="mb-3">
                      <div className="mb-1.5 text-[11px] font-medium text-slate-500">疑问句</div>
                      <div className="max-h-32 space-y-1.5 overflow-y-auto pr-1">
                        {quickQuestions.map(question => (
                          <button
                            key={question.id}
                            type="button"
                            onClick={() => handleQuestionAsTopic(question)}
                            className="block w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-left text-[11px] leading-4 text-slate-600 transition hover:border-cyan-200 hover:bg-cyan-50"
                          >
                            {question.question}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {quickAdvantages.length > 0 && (
                    <div>
                      <div className="mb-1.5 text-[11px] font-medium text-slate-500">
                        {isPersonSubject ? "主要专业优势" : "主要优势"}
                      </div>
                      <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto pr-1">
                        {quickAdvantages.map(advantage => (
                          <button
                            key={advantage}
                            type="button"
                            onClick={() => appendAdvantage(advantage)}
                            className="rounded-lg border border-emerald-100 bg-white px-2 py-1 text-[11px] leading-4 text-emerald-700 transition hover:bg-emerald-50"
                          >
                            {advantage}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <ArticleQuestionMaterialPanel
                clientId={client.id}
                teamId={teamId}
                materials={questionMaterials}
                loading={questionMaterialsLoading}
                loadError={questionMaterialsError}
                onRefresh={loadQuestionMaterials}
                onUseMaterial={handleMaterialAsTopic}
              />

              <Label className="text-xs">
                <span className="mb-1.5 block font-medium text-slate-500">关键词 / 相关问题</span>
                <Textarea
                  value={article.keywords}
                  onChange={event => updateField("keywords", event.target.value)}
                  placeholder={"每行一个关键词或相关问法\n例如：GEO 内容怎么写\nAI 搜索优化避坑"}
                  className="min-h-[90px] rounded-lg bg-white"
                />
              </Label>
              {!audiencePersonaId && <Label className="text-xs">
                <span className="mb-1.5 block font-medium text-slate-500">目标读者</span>
                <Input value={article.audience} onChange={event => updateField("audience", event.target.value)} placeholder="例如：采购负责人、行业从业者" className="h-10 rounded-lg bg-white" />
              </Label>}
              <div className="grid gap-3 sm:grid-cols-2">
                <Label className="text-xs">
                  <span className="mb-1.5 block font-medium text-slate-500">所在地域</span>
                  <Input
                    value={article.region}
                    onChange={event => updateField("region", event.target.value)}
                    placeholder="例如：深圳 / 粤港澳大湾区"
                    className="h-10 rounded-lg bg-white"
                  />
                </Label>
                <Label className="text-xs">
                  <span className="mb-1.5 block font-medium text-slate-500">
                    {isPersonSubject ? "专业方向 / 服务范围" : "主营业务 / 具体业务"}
                  </span>
                  <Input
                    value={article.business}
                    onChange={event => updateField("business", event.target.value)}
                    placeholder={client.industry || "例如：全屋定制 / GEO 优化服务"}
                    className="h-10 rounded-lg bg-white"
                  />
                </Label>
              </div>
              {(!isBrandVideoScript || isBulkWorkspace) && <Label className="text-xs">
                <span className="mb-1.5 block font-medium text-slate-500">
                  {isPersonSubject ? "专业优势 / 可验证事实" : "核心优势 / 可验证事实"}
                </span>
                <Textarea
                  value={article.advantages}
                  onChange={event => updateField("advantages", event.target.value)}
                  placeholder={"例如：交付经验、客户复购率、案例数量、服务流程、质保范围\n缺少事实时可留空，系统会要求模型避免编造"}
                  className="min-h-[95px] rounded-lg bg-white"
                />
              </Label>}
              {isBrandVideoScript && (
                <ArticleVideoScriptSettings
                  value={article.videoScriptConfig}
                  businessFallback={article.business || client.industry}
                  onChange={value => updateField("videoScriptConfig", value)}
                />
              )}
              {!isVideoScript && (supportsArticleComparisonBrands(article.promptKey) || isStrategy || usesMultiSubjectFormat) && (
                <ArticleComparisonBrandPanel
                  primaryBrand={client.ourBrand || client.name}
                  suggestedBrands={client.competitors || []}
                  value={article.comparisonBrands || []}
                  onChange={value => updateField("comparisonBrands", value)}
                />
              )}
              {isBulkWorkspace && <Label className="text-xs">
                <span className="mb-1.5 block font-medium text-slate-600">补充要求</span>
                <Textarea value={article.extraRequirements} onChange={event => updateField("extraRequirements", event.target.value)}
                  placeholder="语气、字数或发布平台" className="min-h-[80px] rounded-lg bg-white" />
              </Label>}

                </>
              )}
            </div>
          </details>}

          {isRewrite && generationActions}
        </div>

        {isProduction ? (
          <ArticleProductionWorkspace
            key={`${client.id}:production`}
            clientId={client.id}
            audiencePersonaId={audiencePersonaId}
            modelProvider={article.modelProvider}
            model={article.model}
          />
        ) : isStrategy ? (
          <ArticleStrategyWorkspace
            key={strategyWorkspaceKey}
            clientId={client.id}
            questions={keywordQuestions}
            importedMaterials={questionMaterials}
            hasAccess={unlimited || ["vip3", "vip4", "vip5", "vip6"].includes(membership.tier)}
            membershipTier={membership.tier}
            basePayload={{
              promptKey: newTaskPromptKey,
              modelProvider: article.modelProvider,
              model: article.model,
              clientName: client.name,
              brandName: client.ourBrand || client.name,
              subjectType: getClientSubjectType(client),
              subjectContext: getClientSubjectType(client) === "person"
                ? formatPersonSubjectContext(client.personProfile)
                : "",
              industry: client.industry,
              website: client.website,
              coreQuestion: keywordQuestions[0]?.question
                || questionMaterials[0]?.question
                || article.coreQuestion,
              keywords: article.keywords,
              region: article.region,
              business: article.business,
              advantages: "",
              comparisonBrands: article.comparisonBrands || [],
              methodology: newTaskMethodology,
              knowledgeBase: withoutAudiencePersonas(client.knowledgeBase),
              audience: audiencePersonaId ? "" : article.audience,
              audiencePersonaId,
              extraRequirements: article.extraRequirements,
              videoScriptConfig: normalizeArticleVideoScriptConfig(article.videoScriptConfig, {
                coreProductService: article.business,
              }),
            }}
            onStarted={() => setWorkspaceMode("batch")}
          />
        ) : isBatch ? (
          <ArticleBatchWorkspace
            key={client.id}
            clientId={client.id}
            promptTitle={outputTitle}
            basePayload={{
              promptKey: newTaskPromptKey,
              modelProvider: article.modelProvider,
              model: article.model,
              clientName: client.name,
              brandName: client.ourBrand || client.name,
              subjectType: getClientSubjectType(client),
              subjectContext: getClientSubjectType(client) === "person"
                ? formatPersonSubjectContext(client.personProfile)
                : "",
              industry: client.industry,
              website: client.website,
              coreQuestion: article.coreQuestion,
              keywords: article.keywords,
              region: article.region,
              business: article.business,
              advantages: article.advantages,
              comparisonBrands: article.comparisonBrands || [],
              methodology: newTaskMethodology,
              knowledgeBase: withoutAudiencePersonas(client.knowledgeBase),
              audience: audiencePersonaId ? "" : article.audience,
              audiencePersonaId,
              extraRequirements: article.extraRequirements,
              videoScriptConfig: normalizeArticleVideoScriptConfig(article.videoScriptConfig, {
                coreProductService: article.business,
              }),
            }}
            keywordQuestions={keywordQuestions}
            keywordAdvantages={keywordAdvantages}
            importedMaterials={questionMaterials}
            perArticleCredits={estimateFeatureCredits(articleFeatureKey)}
          />
        ) : (
          <div className="order-1 min-w-0 space-y-3 lg:order-2">
            {article.status === "done" && article.qualityAudit?.finalPassed === false && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-800">
                <div className="flex items-center gap-2 font-semibold">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  {isVideoScript ? "视频文案" : "文章"}已生成，系统建议人工复核
                </div>
                <div className="mt-1 text-xs text-amber-700">
                  {article.qualityAudit.issues.length > 0
                    ? article.qualityAudit.issues.slice(0, 5).join("；")
                    : "请在发布前人工核对事实、品牌信息和内容完整性。"}
                </div>
              </div>
            )}
            <ArticleMarkdownWorkspace
              value={article.output}
              audiencePersonaId={article.lineage?.audiencePersonaId}
              onChange={value => updateField("output", value)}
              fileBaseName={buildFileBaseName(client, { ...activePrompt, title: isVideoScript || isRewrite ? activePrompt.title : "文章" })}
              title={client.ourBrand || client.name || activePrompt.title || "文章生成"}
              statusText={article.status === "error" && article.output
                ? "任务未完成，已保留草稿；可编辑和导出，发布前请复核"
                : article.status === "done"
                ? article.qualityAudit?.finalPassed === false
                  ? "已生成，等待人工复核；仍可编辑、预览和导出"
                  : isVideoScript
                    ? "已生成，可编辑、预览或导出"
                    : "已生成，可编辑、预览、导出或加入分发台"
                : hasOutput
                  ? isGenerating ? "正在生成新稿，当前展示已保存稿件" : "当前稿件，可编辑、预览和导出"
                : isRewrite ? "等待改写" : isVideoScript ? "等待生成视频文案" : "等待生成"}
              placeholder={isGenerating
                ? isRewrite
                  ? "模型正在改写文章..."
                  : isVideoScript
                    ? "模型正在生成视频文案..."
                    : "模型正在生成文章..."
                : isBrandVideoScript
                  ? "生成后的专业视角、标题、正文和标签会显示在这里"
                  : isVideoScript
                    ? "生成后的视频文案会显示在这里"
                  : "生成后的 Markdown 内容会显示在这里"}
              contentKind={isVideoScript ? "video_script" : "article"}
              publishing={article.publishing}
              clientId={client.id}
              personalWorkspace={personalWorkspace}
            />
            {hasOutput && <ArticleGenerationRecord article={article} client={client} />}
          </div>
        )}
      </div>
    </div>
  )
}

function ArticleGenerationRecord({ article, client }: { article: ArticleGenerationState; client: Client }) {
  const trace = article.methodologyTrace || article.lineage?.methodologyTrace
  const usedAssets = (client.knowledgeBase?.assets || []).filter(asset => trace?.knowledgeAssetIds.includes(asset.id))
  const usedSources = (client.knowledgeBase?.sources || []).filter(source => trace?.knowledgeSourceIds?.includes(source.id))
  const methodTitle = ARTICLE_METHOD_OPTIONS.find(option => option.value === trace?.methodKey)?.label

  return <details className="geo-panel px-3 py-3 sm:px-4">
    <summary className="cursor-pointer text-xs font-medium text-slate-600">本篇依据与生成记录</summary>
    <div className="mt-3 space-y-3 text-xs leading-5 text-slate-600">
      {trace ? <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
        <div><dt className="inline text-slate-500">文章方向：</dt><dd className="inline">{methodTitle || trace.methodKey}</dd></div>
        {trace.methodVersion && <div><dt className="inline text-slate-500">方法版本：</dt><dd className="inline break-all">{trace.methodVersion}</dd></div>}
        {trace.knowledgeBaseRevision !== undefined && <div><dt className="inline text-slate-500">企业资料版本：</dt><dd className="inline">{trace.knowledgeBaseRevision}</dd></div>}
        {article.lineage?.model && <div><dt className="inline text-slate-500">生成模型：</dt><dd className="inline break-all">{article.lineage.model}</dd></div>}
      </dl> : <p>此稿未记录文章方向与资料版本。</p>}
      {trace?.sourceReferences?.length ? <div>
        <div className="font-medium text-slate-700">原稿来源与版本</div>
        <ul className="mt-1 space-y-1">{trace.sourceReferences.map(source => <li key={source} className="break-words">{source}</li>)}</ul>
      </div> : null}
      <div>
        <div className="font-medium text-slate-700">本篇选用资料</div>
        {usedAssets.length || usedSources.length ? <ul className="mt-1 space-y-1">
          {usedAssets.map(asset => <li key={asset.id} className="break-words">{asset.title}{asset.sourceFileName ? ` · ${asset.sourceFileName}` : ""}</li>)}
          {usedSources.map(source => <li key={source.id} className="break-words">{source.title}{source.url ? ` · ${source.url}` : source.fileName ? ` · ${source.fileName}` : ""}</li>)}
        </ul> : <p className="mt-1 text-slate-500">此稿未记录可展示的资料来源。</p>}
      </div>
      {article.connectivity && <p className="text-slate-500">{article.connectivity.mode === "web"
        ? `生成时使用了 ${article.connectivity.sourceCount} 条联网资料。`
        : article.connectivity.fallbackReason || "本篇使用普通模式生成。"}</p>}
    </div>
  </details>
}

function buildFileBaseName(client: Client, prompt: ArticlePromptOption): string {
  const pieces = [client.ourBrand || client.name || "文章", prompt.title]
  return sanitizeFileName(pieces.filter(Boolean).join("_"))
}

function gatewayFamilyLabel(family: AiGatewayModelFamily): string {
  switch (family) {
    case "gpt": return "GPT"
    case "claude": return "Claude"
    case "gemini": return "Gemini"
    default: return "其他模型"
  }
}

function sanitizeFileName(name: string): string {
  return name
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "文章生成"
}

function uniqueLines(values: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of values) {
    const value = String(raw || "").trim()
    const key = value.replace(/\s+/g, "").toLowerCase()
    if (!value || seen.has(key)) continue
    seen.add(key)
    result.push(value)
  }
  return result
}

function appendUniqueLines(current: string, additions: string[]): string {
  return uniqueLines([
    ...current.split(/\n+/),
    ...additions,
  ]).join("\n")
}

function collectKeywordAdvantages(client: Client): string[] {
  const strategy = client.keywordStrategy
  if (!strategy) return []

  const planAdvantages = extractQuestionAdvantages(strategy.strategyPlan)
  const extractedAdvantages = (strategy.extractedProfile?.advantages || [])
    .filter(item => item.enabled !== false)
    .map(item => item.text)
  const baseAdvantages = uniqueLines([...planAdvantages, ...extractedAdvantages])
  const questionAdvantages = (strategy.questions || [])
    .map(question => resolveQuestionAdvantage(question, baseAdvantages))

  return uniqueLines([
    ...baseAdvantages,
    ...questionAdvantages,
  ])
}
