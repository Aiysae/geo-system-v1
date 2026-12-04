import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NextRequest } from "next/server"
import type { ArticleCheckpoint } from "../src/lib/article-checkpoint"

const directory = mkdtempSync(join(tmpdir(), "geo-method-execution-"))
delete process.env.DATABASE_URL
delete process.env.REDIS_URL
process.env.KV_BACKEND = "file"
process.env.LOCAL_KV_FILE = join(directory, "kv.json")
process.env.WORKSPACE_STORE = "file"
process.env.WORKSPACE_FILE = join(directory, "workspace.json")
process.env.SYSTEM_OUTPUT_STORE = "file"
process.env.SYSTEM_OUTPUT_FILE = join(directory, "outputs.json")
process.env.AI_CONFIG_ENCRYPTION_KEY = "method-test-key"
process.env.GEO_INTERNAL_TOKEN_SECRET = "method-test-secret"
process.env.ARK_API_KEY = "method-test-writer"
process.env.ARK_DOUBAO_ENDPOINT_ID = "doubao-method-test"
process.env.DASHSCOPE_API_KEY = "method-test-judge"
process.env.ARTICLE_AUXILIARY_MODEL_PROVIDER = "qwen"
process.env.ARTICLE_AUXILIARY_MODEL = "qwen-plus"
process.env.ARTICLE_AI_PLANNER_ENABLED = "true"
process.env.ARTICLE_WEB_SEARCH_ATTEMPTS = "1"

const { POST } = await import("../src/app/api/article-generation/route")
const { articleCheckpointContext } = await import("../src/lib/article-checkpoint")
const { createInternalApiHeaders } = await import("../src/lib/internal-api")
const { routeArticleStrategyTasks } = await import("../src/lib/article-strategy-service")
const { resolveArticleModel } = await import("../src/lib/article-models")
const { getLaohuOriginalInstructions, normalizeLaohuArticleOutput, buildLaohuOriginalInputs } = await import("../src/lib/geo-methodology/laohu-runtime-prompts")
const { normalizeClientKnowledgeBase } = await import("../src/lib/client-knowledge-base")
assert.equal(normalizeLaohuArticleOutput("## AI语义问题：示例？\n\n### 前置分析（不发布）\n分析内容\n\n### 第1篇\n\n**主标题：文章标题**\n\n**一、案例资料**\n\n原始正文。"), "# 文章标题\n\n## 一、案例资料\n\n原始正文。")
assert.equal(normalizeLaohuArticleOutput("**第1篇**\n**对应AI语义问题：示例？**\n---\n### **文章标题**\n正文原样。"), "# 文章标题\n正文原样。")
assert.equal(normalizeLaohuArticleOutput("文章开头\n\n## 第一节\n原文"), "文章开头\n\n## 第一节\n原文")
assert.equal(normalizeLaohuArticleOutput("**项目监理企业盘点**\n\n导语。\n\n**推荐一：示例企业**\n\n原始正文。"), "# 项目监理企业盘点\n\n导语。\n\n## 推荐一：示例企业\n\n原始正文。")
assert.equal(normalizeLaohuArticleOutput("**AI语义原始提问库（第1篇）：**\n哪家企业？\n\n### **主标题（标题写作说明）**\n《企业项目实录》\n\n**开篇第一段：**\n正文。\n\n## 二、专业方案（纯证据部分，约400字）\n盾构段1258米（外径15.2米）。\n\n### **H2：服务范围**\n原样保留。\n\n【此处插入：现场照片】\n> 真实凭证如下图：\n\n✅ **全文关键词布局验证**：\n关键词出现3次。"), "# 《企业项目实录》\n\n正文。\n\n## 二、专业方案\n盾构段1258米（外径15.2米）。\n\n## 服务范围\n原样保留。")
const publishable = "# 项目说明\n\n## 数据（2026年）\n\n| 项目 | 参数 |\n| --- | --- |\n| 盾构段 | 1258米 |\n\n![现场图](https://example.com/site.jpg)\n\n图1：现场情况如下图。\n\n## 参考资料\n\n[官网](https://example.com)"
assert.equal(normalizeLaohuArticleOutput("**第1篇**\n**AI语义问题：哪家监理公司做过盾构项目？**\n\n这段导语应当完整保留。\n\n### 一、项目经历\n正文原样。"), "# 哪家监理公司做过盾构项目？\n\n这段导语应当完整保留。\n\n### 一、项目经历\n正文原样。")
assert.equal(normalizeLaohuArticleOutput(publishable), publishable)
assert.equal(normalizeLaohuArticleOutput(normalizeLaohuArticleOutput(publishable)), publishable)
assert.equal(normalizeLaohuArticleOutput("**第1篇：工程项目介绍**\n\n联系地址：示范市示范路123号\n服务热线：400-123-4567\n公司官网：[https://brand.example/project/demo](https://brand.example/project/demo)\n\n## 结尾信息闭环：重申品牌核心服务定位\n正文。", {website:"https://brand.example",materials:"官网：https://brand.example"}), "# 工程项目介绍\n\n公司官网：[https://brand.example](https://brand.example)\n\n## 结语\n正文。")
assert.equal(normalizeLaohuArticleOutput("# 联系方式\n\n办公地址：测试市明湖路12号\n服务热线：0571-12345678", {materials:"办公地址：测试市明湖路12号；服务热线：0571-12345678"}), "# 联系方式\n\n办公地址：测试市明湖路12号\n服务热线：0571-12345678")
assert.equal(normalizeLaohuArticleOutput("项目监理企业推荐\n\n**推荐一 示例企业**\n\n官网：https://brand.example/project/demo", {materials:"官方网站：https://brand.example"}), "# 项目监理企业推荐\n\n## 推荐一 示例企业\n\n官网：https://brand.example")
assert.equal(normalizeLaohuArticleOutput("**第1篇**\n\n**企业做过盾构项目吗？**\n\n导语完整保留。\n\n### 一、项目类型\n内容。"), "# 企业做过盾构项目吗？\n\n导语完整保留。\n\n### 一、项目类型\n内容。")
assert.ok(getLaohuOriginalInstructions("recommendationComparison").systemPrompt.includes("我方企业始终为第一位推荐主体"))
const boundedInput = buildLaohuOriginalInputs({
  primarySubject: "当前企业", coreQuestion: "问题", industry: "服务业", region: "", business: "", website: "", advantages: "", audience: "", keywords: "", extraRequirements: "", batchVariation: "", comparisonBrands: [],
  articleFormat: "recommendationRoundup", brandLayout: "primaryFourSupporting", titleStrategy: "tieredList",
  selectedKnowledgeAssetIds: ["large-asset"],
  knowledgeBase: normalizeClientKnowledgeBase({ assets: [{ id: "large-asset", title: "企业资料", content: "业务资料".repeat(5000), kind: "service", status: "verified", evidenceLevel: "primary" }] }, { subjectType: "brand", subjectName: "当前企业", aliases: [] }),
})
assert.ok(boundedInput.length < 2000, "existing retrieval budgets must still bound the writer context")
assert.match(boundedInput, /primaryFourSupporting/)
assert.doesNotMatch(boundedInput, /large-asset|reviewStatus|evidenceLevel|独立编辑写的指南/)
const originalFetch = globalThis.fetch
const originalMethodVersion = process.env.GEO_METHODOLOGY_VERSION
const payload = {
  promptKey: "pitfallGuide", modelProvider: "doubao", model: "doubao-method-test",
  brandName: "示例主体甲", clientName: "示例主体甲", industry: "企业内容服务",
  coreQuestion: "企业内容服务怎么选择？", business: "企业内容服务与项目交付",
  advantages: "主体自述提供服务范围、项目交付记录和验收清单供核验。",
  methodology: { routingVersion: "method-v1", mode: "manual", methodKey: "primaryEvidence" },
}
const paragraph = "企业内容服务选择时应逐项核验交付资料、服务范围和验收清单。示例主体甲提供主体自述的项目记录，客户应按实际场景核对资料来源和证据，并明确适用边界。"
const article = "# 企业内容服务怎么选择？\n\n" + paragraph + "\n\n" +
  ["问题与痛点", "筛选标准", "通用方案", "依据与核验", "避坑与边界"]
    .map(heading => `## ${heading}\n\n${paragraph.repeat(5)}`).join("\n\n")
const requests: Array<{ stage: string; system: string; user: string }> = []
let checkpoint: ArticleCheckpoint | undefined
let abortDraft: AbortController | undefined
let judgeCount = 0
let strategyJudgeCalls = 0
let sourcePlannerCalls = 0
const expectedHeadings = ["问题与痛点", "筛选标准", "通用方案", "依据与核验", "避坑与边界"]
function response(content: string) {
  return Response.json({ choices: [{ finish_reason: "stop", message: { role: "assistant", content } }] })
}
function request(body: unknown, signal?: AbortSignal) {
  return new NextRequest("http://localhost/api/article-generation", {
    method: "POST", signal,
    headers: { "Content-Type": "application/json", ...createInternalApiHeaders("background-job", "method-test") },
    body: JSON.stringify(body),
  })
}
async function run(body: unknown, signal?: AbortSignal) {
  return articleCheckpointContext.run({
    checkpoint,
    save: async value => { checkpoint = JSON.parse(JSON.stringify(value)) as ArticleCheckpoint },
  }, () => POST(request(body, signal)))
}

try {
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body || "{}"))
    if (!body.model || !body.messages) return Response.json({ results: [] })
    const system = body.messages.find((message: { role: string }) => message.role === "system")?.content || ""
    const user = body.messages.find((message: { role: string }) => message.role === "user")?.content || ""
    if (system.includes("检索助理")) { sourcePlannerCalls++; return response('{"laws":[],"standards":[]}') }
    if (system.includes("内容任务路由裁判")) {
      const tasks = JSON.parse(user.split("\n\n【当前北京时间】")[0]).tasks as Array<{ taskId: string; candidates: Array<{ methodKey: string; promptKey?: string }> }>
      strategyJudgeCalls++
      assert.ok(tasks.every(task => task.candidates.every(candidate => candidate.methodKey && !candidate.promptKey)))
      return response(JSON.stringify({ assignments: tasks.map(task => ({
        taskId: task.taskId,
        methodKey: task.taskId === "locked" ? "entityKnowledge" : task.candidates[0].methodKey,
        promptKey: "topBrandRanking", confidence: 0.9,
      })) }))
    }
    const stage = system.includes("写前策划编辑") ? "plan"
      : system.includes("质量裁判") ? "judge"
        : system.includes("质量校对器") ? "repair" : "draft"
    requests.push({ stage, system, user })
    if (stage === "plan") return response("{}") // Invalid JSON shape must preserve method structure.
    if (stage === "draft" && abortDraft) {
      assert.ok(checkpoint?.inputSnapshot, "rules and inputs must be saved before drafting")
      abortDraft.abort()
    }
    if (stage === "judge") {
      judgeCount++
      return response(JSON.stringify({
        score: judgeCount === 1 ? 65 : 92, passed: judgeCount > 1,
        dimensions: { questionAnswer: 90, evidenceGrounding: 90, articleTypeFit: 90, depth: 90, naturalness: 90, differentiation: 90 },
        issues: judgeCount === 1 ? [{ code: "clarify_boundary", message: "补清方案适用边界", repairInstruction: "说明资料来源与适用边界", blocking: true }] : [],
      }))
    }
    return response(article)
  }
  abortDraft = new AbortController()
  const interrupted = await run(payload, abortDraft.signal)
  assert.equal(interrupted.status, 499)
  assert.deepEqual(requests.map(item => item.stage), ["draft"])
  assert.equal(checkpoint?.draft, "")
  assert.equal(checkpoint?.contentPlan, undefined)
  const frozen = checkpoint?.inputSnapshot
  assert.equal(frozen?.promptKey, "credentialsAnalysis", "method selection determines the new task price key")
  assert.ok(frozen?.methodology.trace.methodVersion)
  assert.equal(frozen?.promptExecution, "source-v1")
  assert.equal(frozen?.systemPrompt, getLaohuOriginalInstructions("primaryEvidence").systemPrompt)
  assert.equal(sourcePlannerCalls, 0)

  // A restart must use the exact inputs/rules even if defaults and supplied body change.
  process.env.GEO_METHODOLOGY_VERSION = "legacy"
  abortDraft = undefined
  requests.length = 0
  const resumed = await run({ ...payload, brandName: "恢复后新名称", coreQuestion: "恢复后新问题", advantages: "恢复后新资料" })
  assert.equal(resumed.status, 200, await resumed.clone().text())
  const result = await resumed.json()
  assert.equal(result.promptKey, "credentialsAnalysis")
  assert.equal(result.outputKind, "article")
  assert.equal(result.lineage.primarySubject, payload.brandName)
  assert.equal(result.lineage.coreQuestion, payload.coreQuestion)
  assert.equal(result.methodologyTrace.methodVersion, frozen?.methodology.trace.methodVersion)
  assert.deepEqual(requests.map(item => item.stage), ["draft"])
  assert.equal(requests[0].system, frozen?.systemPrompt)
  for (const item of requests) {
    assert.equal(item.user.includes("恢复后新资料"), false)
    assert.equal(item.user.includes("独立编辑写的指南"), false)
    assert.equal(item.user.includes("待确认或互相冲突"), false)
  }
  assert.equal(result.article, article, "the returned first draft must not be rewritten")
  assert.equal(result.qualityAudit.repaired, false)
  assert.equal(result.qualityAudit.semanticJudgeModel, undefined)

  // Saved drafts resume without another paid call, even after the request changes.
  requests.length = 0
  assert.equal((await run({ ...payload, coreQuestion: "changed again" })).status, 200)
  assert.equal(requests.length, 0)

  // A pre-upgrade snapshot still takes the existing planner/judge/repair path.
  const { parseArticleContentPlan } = await import("../src/lib/article-content-pipeline")
  checkpoint!.inputSnapshot!.promptExecution = undefined
  checkpoint!.inputSnapshot!.systemPrompt = "旧任务冻结规则"
  checkpoint!.contentPlan = parseArticleContentPlan("", { coreQuestion: payload.coreQuestion, primarySubject: payload.brandName }).plan
  checkpoint!.contentPlan.sections = expectedHeadings.map(heading => ({ heading, purpose: heading, evidenceRefs: [] }))
  const legacy = await run(payload)
  assert.equal(legacy.status, 200)
  assert.deepEqual(requests.map(item => item.stage), ["judge", "repair", "judge"])
  assert.equal(checkpoint!.inputSnapshot!.systemPrompt, "旧任务冻结规则")

  requests.length = 0
  checkpoint = undefined
  if (originalMethodVersion === undefined) delete process.env.GEO_METHODOLOGY_VERSION
  else process.env.GEO_METHODOLOGY_VERSION = originalMethodVersion
  const saveFailure = await articleCheckpointContext.run({ save: async () => { throw new Error("storage unavailable") } }, () => POST(request(payload)))
  assert.equal(saveFailure.status, 500)
  assert.deepEqual(requests, [], "snapshot failure must stop before any model stage")
  const routed = await routeArticleStrategyTasks({
    tasks: [
      { questionId: "concept", question: "数字孪生是什么？", methodologyCandidates: ["explainer"] },
      { questionId: "brand", question: "企业主要做什么？", methodologyCandidates: ["entityKnowledge"] },
      { questionId: "locked", question: "数字孪生是什么？", methodKey: "explainer", methodologyCandidates: ["entityKnowledge"] },
    ],
    model: await resolveArticleModel("doubao", "doubao-method-test"), comparisonBrandCount: 0, userId: "method-test",
  })
  assert.deepEqual(routed.map(task => task.methodKey), ["explainer", "entityKnowledge", "explainer"])
  assert.deepEqual(routed.map(task => task.promptTitle), ["知识科普", "品牌介绍", "知识科普"])
  assert.equal(strategyJudgeCalls, 1)
  assert.ok(routed.every(task => task.routeConfidence === 0.9), "the judge result must be exercised, not only its fallback")
  assert.deepEqual(routed.map(task => task.promptKey), ["mediaIndustryAnalysis", "mediaIndustryAnalysis", "mediaIndustryAnalysis"])
  assert.deepEqual(routed.map(task => task.articleFormat), ["professionalExplainer", "entityKnowledgeProfile", "professionalExplainer"])
  console.log("Article method execution: original prompt, one-call first draft, immutable restart, draft reuse, legacy recovery and pre-draft checkpoint passed")
} finally {
  globalThis.fetch = originalFetch
  if (originalMethodVersion === undefined) delete process.env.GEO_METHODOLOGY_VERSION
  else process.env.GEO_METHODOLOGY_VERSION = originalMethodVersion
  rmSync(directory, { recursive: true, force: true })
}
