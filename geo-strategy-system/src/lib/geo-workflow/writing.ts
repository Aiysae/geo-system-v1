import { activeArticleQuestionTask } from "@/lib/article-batch-question-tasks"
import { extractQuestionAdvantages, resolveQuestionAdvantage } from "@/lib/geo-strategy/question-advantages"
import type { ArticleBatchQuestionTask, ArticleQuestionMaterial, Client } from "@/types"
import type { GeoStrategyPlan } from "@/types/geo-strategy"
import type { GeoWorkflowInput } from "./types"

export function strategyKeywordTasks(strategy?: GeoStrategyPlan | null): ArticleBatchQuestionTask[] {
  const keywords = [...new Set((strategy?.keyword_strategy?.core_keywords || []).map(item => item.keyword.trim()).filter(Boolean))]
  return keywords.map(keyword => ({ question: keyword, keyword,
    matchedAdvantage: resolveQuestionAdvantage({ question: keyword, keyword }, extractQuestionAdvantages(strategy)) }))
}

export function workflowWritingTasks(
  client: Client,
  input: GeoWorkflowInput,
  materials: ArticleQuestionMaterial[],
): ArticleBatchQuestionTask[] {
  const advantages = [
    ...extractQuestionAdvantages(client.keywordStrategy?.strategyPlan),
    ...(client.knowledgeBase?.assets || [])
      .filter(asset => asset.kind === "advantage" && !["archived", "expired", "conflicted", "pendingReview"].includes(asset.status))
      .map(asset => asset.content),
  ]
  const strategyTasks: ArticleBatchQuestionTask[] = (client.keywordStrategy?.questions || []).map(question => ({
    questionId: question.id, questionSource: "keyword_strategy", question: question.question,
    keyword: question.keyword, matchedAdvantage: resolveQuestionAdvantage(question, advantages),
    intent: question.intent, category: question.category, subIntent: question.subIntent,
    decisionDimension: question.decisionDimension, contentAngle: question.content_angle,
    queryStyle: question.queryStyle, methodologyCandidates: question.methodologyCandidates,
    platformCandidates: question.platformCandidates, articleFormat: question.articleFormatCandidates?.[0],
    titleStrategy: question.titleStrategyCandidates?.[0],
  }))
  const materialTasks: ArticleBatchQuestionTask[] = materials.map(material => ({
    materialId: material.id, questionSource: "excel", question: material.question,
    matchedAdvantage: material.matchedAdvantage, keyword: material.keyword,
    category: material.category, intent: material.intent, decisionDimension: material.decisionDimension,
    contentAngle: material.contentAngle, geoOptimizationText: material.geoOptimizationText,
  }))
  const source = input.writing?.source || "auto"
  if (source === "materials" || source === "strategy") {
    const ids = [...new Set(source === "materials" ? input.writing?.materialIds : input.writing?.questionIds)]
    if (!ids.length) throw new Error(source === "materials" ? "请选择本次使用的导入问题与优势" : "请选择本次使用的策略问题")
    const available = source === "materials" ? materialTasks : strategyTasks
    return ids.map(id => {
      const task = available.find(item => (source === "materials" ? item.materialId : item.questionId) === id)
      if (!task) throw new Error("选中的写作资料已缺失或不属于当前客户，请重新选择")
      return { ...task }
    })
  }
  const topics = source === "custom" ? input.writing?.topics
    // Old API callers used `questions` for both purposes. Explicit writing settings separate them.
    : !input.writing && input.questions?.length ? input.questions : undefined
  if (source === "custom" && !topics?.length) throw new Error("请填写本轮写作的关键词或疑问句")
  if (topics?.length) return [...new Set(topics)].map(question => {
    const matched = activeArticleQuestionTask({ coreQuestion: question }, [...strategyTasks, ...materialTasks])
    const ambiguous = !matched && [...strategyTasks, ...materialTasks].some(task => activeArticleQuestionTask({ coreQuestion: question }, [task]))
    return matched ? { ...matched } : { question, matchedAdvantage: ambiguous ? "" : resolveQuestionAdvantage({ question }, advantages) }
  })
  if (strategyTasks.length) return strategyTasks
  if (materialTasks.length) return materialTasks
  return strategyKeywordTasks(client.keywordStrategy?.strategyPlan)
}
