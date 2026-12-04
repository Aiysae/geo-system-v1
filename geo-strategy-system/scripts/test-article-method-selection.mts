import assert from "node:assert/strict"
import { JSDOM } from "jsdom"
import React from "react"
import { createRoot } from "react-dom/client"
import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime"
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime"
import type { ArticleMethodologySelection, Client, GeoMethodologyKey } from "../src/types"

const { act } = React
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: "https://shitugeo.top/workspace?clientId=method_ui&module=article",
})
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  Event: dom.window.Event,
  MouseEvent: dom.window.MouseEvent,
  MutationObserver: dom.window.MutationObserver,
  IS_REACT_ACT_ENVIRONMENT: true,
})
Object.defineProperty(globalThis, "navigator", { configurable: true, value: dom.window.navigator })

const requests: Array<{ url: string; body: Record<string, unknown> }> = []
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { "Content-Type": "application/json" },
})
globalThis.fetch = async (input, init) => {
  const url = String(input)
  if (url === "/api/credits") return json({ credits: 1000 })
  if (url === "/api/article-generation/settings") return json({ providers: [], gateways: [] })
  if (url.includes("/question-materials?")) return json({ materials: [] })
  if (url.includes("/api/article-generation/batches?") && !init?.method) return json({ batches: [] })
  if (url === "/api/article-generation/batches" && init?.method === "POST") {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    requests.push({ url, body })
    return json({
      id: `batch_${requests.length}`, clientId: "method_ui", status: "succeeded", items: [],
      requestedCount: body.count, completedCount: body.count, failedCount: 0, cancelledCount: 0,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      promptKey: "mediaIndustryAnalysis", promptTitle: "本地验证", model: "fixture-model",
    }, 202)
  }
  throw new Error(`Unexpected network request: ${init?.method || "GET"} ${url}`)
}

const { CreditsProvider } = await import("../src/components/credits/credits-provider")
const { default: ArticleGenerationModule } = await import("../src/components/article/article-generation-module")
const { default: ArticleBatchWorkspace } = await import("../src/components/article/article-batch-workspace")
const { articlePromptForMethodology } = await import("../src/lib/geo-methodology/registry")
const container = document.getElementById("root")!
const root = createRoot(container)
const router = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} }
function renderWithRouter(element: React.ReactNode) {
  root.render(React.createElement(AppRouterContext.Provider, { value: router }, element))
}
const client = {
  id: "method_ui", name: "测试企业", ourBrand: "测试品牌", industry: "工业服务", website: "", competitors: [],
  articleGeneration: { coreQuestion: "什么是工业数据平台？" },
} as unknown as Client
let lastPatch: Partial<Client> = {}

async function renderModule(key = "single") {
  await act(async () => {
    renderWithRouter(React.createElement(PathnameContext.Provider, { value: "/workspace" },
      React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams("clientId=method_ui&module=article") },
        React.createElement(CreditsProvider, null,
          React.createElement(ArticleGenerationModule, {
            key, client, personalWorkspace: false, onChangeClient: patch => { lastPatch = patch },
          }))),
    ))
  })
}

function select(label: string): HTMLSelectElement {
  const field = container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)
  assert.ok(field, `Missing select: ${label}`)
  return field
}

function button(label: string): HTMLButtonElement {
  const result = [...container.querySelectorAll("button")].find(item => item.textContent?.includes(label))
  assert.ok(result, `Missing button: ${label}`)
  return result
}

async function choose(label: string, value: string) {
  await act(async () => {
    const field = select(label)
    field.value = value
    field.dispatchEvent(new dom.window.Event("change", { bubbles: true }))
  })
}

await renderModule()
assert.deepEqual([...select("内容形式").options].map(option => option.value), ["article", "shortVideoScript", "brandSingleQuestionVideoScript"])
const directionDetails = select("文章方向").closest("details")!
assert.equal(directionDetails.open, false, "Advanced writing settings should start closed")
const zhihu = container.querySelector<HTMLInputElement>('input[type="radio"][value="zhihu"]')
assert.ok(zhihu && zhihu.parentElement?.querySelector('img[src*="ZhiHu"]'), "Zhihu format must show its APP icon")
assert.equal(zhihu.closest("details"), null, "Platform belongs in the main form")
assert.equal(select("文章方向").options.length, 8, "Seven directions plus automatic selection")
assert.match(button("生成文章").textContent || "", /8 积分/, "Automatic explainer should use the actual method price")

const methods: GeoMethodologyKey[] = [
  "problemSolution", "primaryEvidence", "evidenceStory", "explainer",
  "industryWhitepaper", "entityKnowledge", "recommendationComparison",
]
for (const methodKey of methods) {
  await choose("文章方向", methodKey)
  assert.equal(lastPatch.articleGeneration?.methodology?.methodKey, methodKey)
  assert.equal(lastPatch.articleGeneration?.methodology?.routingVersion, "method-v1")
  assert.equal(lastPatch.articleGeneration?.promptKey, articlePromptForMethodology(methodKey))
  assert.match(button("生成文章").textContent || "", methodKey === "problemSolution" ? /5 积分/ : /8 积分/)
}
await act(async () => { zhihu.click() })
await choose("文章方向", "auto")
assert.equal(lastPatch.articleGeneration?.methodology?.mode, "auto")
assert.equal(lastPatch.articleGeneration?.methodology?.methodKey, undefined)
assert.equal(lastPatch.articleGeneration?.methodology?.targetPlatform, "zhihu")
assert.equal(container.querySelector('select[aria-label="章节安排"]'), null)

for (const promptKey of ["shortVideoScript", "brandSingleQuestionVideoScript"]) {
  await choose("内容形式", promptKey)
  assert.equal(container.querySelector('select[aria-label="文章方向"]'), null, "Video scripts retain their own settings")
  assert.equal(lastPatch.articleGeneration?.promptKey, promptKey)
}
await choose("内容形式", "article")
await choose("文章方向", "entityKnowledge")
await act(async () => button("生成文章").click())
const singlePayload = lastPatch.backgroundJobs?.articleGeneration?.payload as {
  promptKey: string; methodology: ArticleMethodologySelection; coreQuestion: string
}
assert.equal(singlePayload.promptKey, "mediaIndustryAnalysis")
assert.equal(singlePayload.methodology.methodKey, "entityKnowledge")
assert.equal(singlePayload.methodology.routingVersion, "method-v1")
assert.equal(singlePayload.methodology.targetPlatform, "zhihu")
assert.equal(singlePayload.coreQuestion, "什么是工业数据平台？")

// The ordinary batch form must quote the same per-question routing that the server uses.
const mixedQuestions = Array.from({ length: 10 }, (_, index) => ({
  id: `question_${index}`, question: index % 2 ? `工业数据平台是什么（${index}）？` : `售后问题怎么处理（${index}）？`,
  category: "痛点解决型", difficulty: "中等", keyword: "工业服务", intent: "解决问题", content_angle: "客户问题",
}))
const batchPayload = {
  ...singlePayload, brandName: "测试品牌", clientName: "测试企业", coreQuestion: "",
  methodology: { ...singlePayload.methodology, mode: "auto" as const, methodKey: undefined },
}
await act(async () => renderWithRouter(React.createElement(ArticleBatchWorkspace, {
  clientId: "method_ui", promptTitle: "按问题自动选择", basePayload: batchPayload,
  keywordQuestions: mixedQuestions, perArticleCredits: 8,
})))
await act(async () => button("已有疑问句").click())
await act(async () => button("填入关键词策略前 10 条").click())
assert.match(container.textContent || "", /65 积分/, "Five problem answers and five explainers should cost 65 credits")
assert.equal(button("批量生成 10 篇").disabled, false, "Selected questions already provide their topics")
await act(async () => button("批量生成 10 篇").click())
assert.equal(requests.length, 1)
const submittedBatch = requests[0].body
assert.equal((submittedBatch.basePayload as typeof batchPayload).methodology.routingVersion, "method-v1")
assert.equal((submittedBatch.questionTasks as unknown[]).length, 10)

await act(async () => renderWithRouter(React.createElement(ArticleBatchWorkspace, {
  key: "manual", clientId: "method_ui", promptTitle: "品牌介绍", basePayload: { ...batchPayload, coreQuestion: "工业服务问题", methodology: singlePayload.methodology },
  keywordQuestions: [], perArticleCredits: 8,
})))
assert.match(container.textContent || "", /80 积分/)
await act(async () => button("批量生成 10 篇").click())
assert.equal(requests.length, 2)
assert.equal((requests[1].body.basePayload as { methodology: ArticleMethodologySelection }).methodology.methodKey, "entityKnowledge")

await act(async () => root.unmount())
dom.window.close()
console.log("article method selection, single payload, and mixed batch pricing tests passed")
