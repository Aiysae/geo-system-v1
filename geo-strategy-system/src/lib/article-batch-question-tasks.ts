import type { ArticleBatchQuestionTask, ArticleGenerationState } from "@/types"

function normalizedQuestion(value: string): string {
  return String(value || "")
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, "")
    .toLocaleLowerCase("zh-CN")
}

function stableTaskKey(task: ArticleBatchQuestionTask): string {
  if (task.materialId) return `material:${task.materialId}`
  if (task.questionId) return `question:${task.questionId}`
  return ""
}

/** One selected record owns the question, advantage and optional metadata together. */
export function articleQuestionFields(task: ArticleBatchQuestionTask) {
  return {
    coreQuestion: task.question,
    keywords: task.keyword || "",
    advantages: task.matchedAdvantage || "",
    selectedQuestionTask: { ...task },
  }
}

export function activeArticleQuestionTask(
  article: Pick<ArticleGenerationState, "coreQuestion" | "selectedQuestionTask">,
  availableTasks: ArticleBatchQuestionTask[] = [],
): ArticleBatchQuestionTask | undefined {
  const question = normalizedQuestion(article.coreQuestion)
  if (!question) return undefined
  if (article.selectedQuestionTask && normalizedQuestion(article.selectedQuestionTask.question) === question) {
    return article.selectedQuestionTask
  }
  const matches = availableTasks.filter(task => normalizedQuestion(task.question) === question)
  return matches.length === 1 ? matches[0] : undefined
}

export function changeArticleQuestion(article: ArticleGenerationState, question: string): ArticleGenerationState {
  if (normalizedQuestion(question) === normalizedQuestion(article.coreQuestion)) return { ...article, coreQuestion: question }
  return { ...article, coreQuestion: question, keywords: "", advantages: "", selectedQuestionTask: undefined }
}

export function resolveArticleBatchQuestionTasks(input: {
  topicText: string
  count: number
  availableTasks: ArticleBatchQuestionTask[]
  preferredTasks?: ArticleBatchQuestionTask[]
}): ArticleBatchQuestionTask[] {
  const lines = String(input.topicText || "")
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .slice(0, Math.max(0, Math.floor(input.count)))
  const indexed = input.availableTasks.map((task, index) => ({
    task,
    key: stableTaskKey(task) || `available:${index}`,
  }))
  const availableKeys = new Set(indexed.map(item => item.key))
  const byQuestion = new Map<string, typeof indexed>()
  for (const candidate of indexed) {
    const key = normalizedQuestion(candidate.task.question)
    const matches = byQuestion.get(key)
    if (matches) matches.push(candidate)
    else byQuestion.set(key, [candidate])
  }

  const used = new Set<string>()
  return lines.map((question, index) => {
    const questionKey = normalizedQuestion(question)
    const preferred = input.preferredTasks?.[index]
    const preferredKey = preferred ? stableTaskKey(preferred) : ""
    const preferredMatches = preferred
      && normalizedQuestion(preferred.question) === questionKey
      && Boolean(preferredKey)
      && availableKeys.has(preferredKey)
      && !used.has(preferredKey)
    const candidates = (byQuestion.get(questionKey) || []).filter(candidate => !used.has(candidate.key))
    const fallback = candidates.length === 1 ? candidates[0] : undefined
    const selected = preferredMatches
      ? { task: preferred, key: preferredKey }
      : fallback

    if (selected) used.add(selected.key)
    return {
      ...selected?.task,
      question,
    }
  })
}
