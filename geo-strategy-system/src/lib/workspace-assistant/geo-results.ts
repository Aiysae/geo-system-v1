import type { GeoWorkflowRun, GeoWorkflowStepKind } from "@/lib/geo-workflow/types"
import { articlePlatformLabel } from "@/lib/publishing-plan/platform-profiles"

export type GeoResultQuery = "questions" | "keywords" | "planning" | "receipts"

export function parseGeoResultQuestion(text: string, focused: boolean): GeoResultQuery | null {
  if (!focused && !/GEO|(?:这轮|本轮|上一?轮|上次|这周|本周|上周)运营/iu.test(text)) return null
  const query = text.trim().replace(/[？?。！!]+$/u, "").replace(/\s+/gu, "")
    .replace(/^(?:(?:请|帮我|麻烦|告诉我|我想知道|列一下|列出|展示|看看|看一下|看下|查看|查询|这轮|本轮|这次|本次|刚才|上次|上一轮|上轮|这份|的|GEO|运营|工作流|任务)+)/iu, "")
    .replace(/(?:呢|呀|吗)$/u, "")
  if (/^(?:(?:基线|渗透率)?检测(?:的|了)?(?:哪些|什么|哪几个|哪几道)?(?:问题|疑问句)(?:清单|列表|明细)?|(?:检测(?:的)?问题|问题清单|检测疑问句)(?:都)?(?:是|有|包括)?(?:哪些|什么)|(?:用了|测了)哪些(?:检测)?问题)$/u.test(query)) return "questions"
  if (/^(?:(?:策略)?(?:选择|采用|选用|选|用)(?:了|的)?(?:哪些|什么|哪几个)(?:核心)?关键词|(?:策略)?(?:核心)?关键词(?:清单|列表|明细|都(?:是|有)?哪些|是哪些|有哪些|是什么|策略)?|(?:选了)?哪些(?:核心)?关键词|有哪些(?:核心)?关键词|关键词(?:选了|采用了)哪些)$/u.test(query)) return "keywords"
  if (/^(?:怎么(?:排稿|安排(?:稿件|文章|写作))(?:的)?|如何排稿|(?:文章|稿件|内容|发文|写作)?(?:排期|排稿|排稿安排|执行安排|排稿计划)(?:明细|列表|是什么|怎么样)?|稿件怎么(?:排|安排)的?)$/u.test(query)) return "planning"
  if (/^(?:(?:有哪些|有几个|哪些|有什么|收到哪些|收到了哪些)(?:发布|平台|新闻)?回执|(?:发布|平台|新闻)?回执(?:清单|列表|明细|情况|怎么样|有哪些|是什么|都到了吗|到齐了没|到齐了)?|哪些(?:稿件|文章|新闻)已发布)$/u.test(query)) return "receipts"
  return null
}

const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && !!v.trim()) : []
const records = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.filter(v => v && typeof v === "object" && !Array.isArray(v)) : []
const asRecord = (value: unknown) => value && typeof value === "object" ? value as Record<string, unknown> : {}
const str = (value: unknown) => typeof value === "string" ? value.trim() : ""
const stepFor: Record<GeoResultQuery, GeoWorkflowStepKind> = { questions: "questions", keywords: "strategy", planning: "planning", receipts: "publishing" }
const receiptState: Record<string, string> = {
  queued: "待提交", submitted: "已提交，待回执", unknown: "结果待核实", rejected: "已退稿", waiting_login: "等待账号登录",
  pending: "待处理", running: "处理中", waiting_review: "审核中", published: "平台已标记发布，待核验链接", failed: "发布失败",
  cancelled: "已取消", blocked: "需要处理", draft: "已存草稿", retry_wait: "等待重试",
}

/** The caller resolves and authorizes one run before rendering its own persisted evidence. */
export function describeGeoResult(run: Pick<GeoWorkflowRun, "steps" | "stage" | "articleTasks" | "input">, query: GeoResultQuery): string {
  const step = run.steps.find(s => s.id === stepFor[query])
  const pending = `本轮尚未记录${{ questions: "检测问题", keywords: "关键词", planning: "排稿安排", receipts: "发布回执" }[query]}。当前阶段为“${run.stage}”。`
  if (query === "receipts" && run.input.publishMode === "drafts") return "本轮只存草稿，没有对外发布或发布回执。"
  if (!step) return pending
  if (query === "questions") {
    const baseline = run.steps.find(s => s.id === "baseline")
    const actual = strings(asRecord(baseline?.data.payload).questions)
    const questions = actual.length ? actual : strings(step.data.questions)
    if (!questions.length) return pending
    const stage = baseline?.status === "succeeded" ? "基线检测已完成" : `当前阶段为“${run.stage}”`
    return [`本轮检测清单共有 ${questions.length} 个问题，${stage}。`, ...questions.map((q, i) => `${i + 1}. ${q}`)].join("\n")
  }
  if (query === "keywords") {
    if (step.status === "skipped" && run.articleTasks?.length) {
      const keywords = [...new Set(run.articleTasks.map(t => str(t.keyword)).filter(Boolean))]
      if (keywords.length) return "本轮沿用已选写作任务中的关键词。\n" + keywords.join("、")
      return "本轮沿用了已有选题，未单独生成关键词。选题如下。\n" + [...new Set(run.articleTasks.map(t => t.question))].join("\n")
    }
    const strategy = asRecord(asRecord(step.data.result).keyword_strategy)
    const groups = [["核心关键词", "core_keywords"], ["痛点与优势", "pain_advantage_keywords"], ["弱项转化", "weakness_conversion_keywords"], ["场景关键词", "scenario_keywords"]]
    const list = groups.flatMap(([name, key]) => {
      const keywords = [...new Set(records(strategy[key]).map(item => str(item.keyword)).filter(Boolean))]
      return keywords.length ? [`${name} · ${keywords.join("、")}`] : []
    })
    return list.length ? ["本轮策略记录了以下关键词。", ...list].join("\n") : pending
  }
  if (query === "planning") {
    const plans = records(step.data.allocations).flatMap(plan => {
      const topics = strings(plan.questions)
      const platform = str(plan.platform)
      if (!platform || !topics.length) return []
      return [[articlePlatformLabel(platform), str(plan.plannedDate), topics.length + " 篇"].filter(Boolean).join(" · ")
        + "\n" + topics.map((topic, i) => `${i + 1}. ${topic}`).join("\n")]
    })
    return plans.length ? ["本轮排稿安排如下。", ...plans].join("\n\n") : pending
  }
  const receipts = records(step.data.receipts)
  const labels = new Map(step.outputRefs.map(ref => [ref.id, ref.label]))
  const verified = new Set<string>()
  const lines = receipts.flatMap(record => {
    const url = str(record.url), id = str(record.id)
    if (!id || verified.has(id) || !/^https?:\/\//iu.test(url)) return []
    verified.add(id)
    return [[labels.get(id), str(record.platform)].filter((v,i,a) => v && a.indexOf(v) === i).join(" · ") || id, "已取得发布回执", url].join(" · ")
  })
  const notes = new Map(records(step.data.rejected).map(r => [str(r.id), str(r.note)]))
  for (const ref of step.outputRefs) {
    if (verified.has(ref.id) || !["media_receipt", "publishing_task"].includes(ref.kind)) continue
    lines.push([ref.label, receiptState[ref.status || ""] || ref.status || "待核实", notes.get(ref.id)].filter(Boolean).join(" · "))
  }
  return lines.length ? [`本轮已取得 ${verified.size} 条发布回执。`, ...lines].join("\n") : pending
}
