import assert from "node:assert/strict"
import { createRequire } from "node:module"
import type { PenetrationResult } from "../src/types"

const require = createRequire(import.meta.url)
const React = require("react") as typeof import("react")
const { renderToStaticMarkup } = require("react-dom/server") as typeof import("react-dom/server")
type LoadFunction = (request: string, parent: unknown, isMain: boolean) => unknown
const Module = require("node:module") as { _load: LoadFunction }
const originalLoad = Module._load
let assertions = 0
function ok(value: unknown, message: string): void {
  assert.ok(value, message)
  assertions += 1
}
function equal(actual: unknown, expected: unknown, message: string): void {
  assert.strictEqual(actual, expected, message)
  assertions += 1
}
function deep(actual: unknown, expected: unknown, message: string): void {
  assert.deepStrictEqual(actual, expected, message)
  assertions += 1
}

let bodyProps: Record<string, unknown> = {}
let summaryResult: unknown
let routeProps: Record<string, unknown> = {}
const penetration = {
  generatedAt: "invalid-generated-at",
  byModel: {
    doubao: [{ question: "  问题一  " }, { question: "问题二" }],
    deepseek: [{ question: "问题一" }],
    qwen: [],
  },
} as unknown as PenetrationResult
const aliases = ["品牌别名"]
const competitors = ["竞品"]
const share = {
  clientName: "客户公司",
  ourBrand: "测试品牌",
  brandAliases: aliases,
  competitors,
  subjectType: "brand",
  penetration,
  createdAt: "invalid-shared-at",
}
const mocks: Record<string, unknown> = {
  "lucide-react": { Target: () => React.createElement("span", null, "ICON") },
  "./result-summary": {
    __esModule: true,
    default: (props: { result: unknown }) => {
      summaryResult = props.result
      return React.createElement("div", null, "SUMMARY")
    },
  },
  "./penetration-module": {
    PenetrationResultsBody: (props: Record<string, unknown>) => {
      bodyProps = props
      return React.createElement("div", null, "BODY")
    },
  },
}
Module._load = function (this: unknown, request: string, parent: unknown, isMain: boolean): unknown {
  if (Object.prototype.hasOwnProperty.call(mocks, request)) return mocks[request]
  return originalLoad.call(this, request, parent, isMain)
}

try {
  const SharedPenetrationView = require("../src/components/penetration/shared-penetration-view.tsx").default as typeof import("../src/components/penetration/shared-penetration-view").default
  const props = {
    clientName: "客户公司",
    ourBrand: "测试品牌",
    brandAliases: aliases,
    competitors,
    subjectType: "brand",
    penetration,
    sharedAt: "invalid-shared-at",
  } satisfies Parameters<typeof SharedPenetrationView>[0]
  const before = structuredClone(penetration)
  const markup = renderToStaticMarkup(React.createElement(SharedPenetrationView, props))
  for (const expected of ["AI 疑问句检测结果", "测试品牌", "客户：客户公司", "2 个问题", "2 个 AI 模型", "检测于 invalid-generated-at", "分享于 invalid-shared-at", "SUMMARY", "BODY"]) {
    ok(markup.includes(expected), `shared view contains ${expected}`)
  }
  ok(!markup.includes("<button") && !markup.includes("<form") && !markup.includes("onClick"), "shared view remains read-only")
  equal(bodyProps.pen, penetration, "body receives the same result object")
  equal(bodyProps.brandAliases, aliases, "aliases pass through unchanged")
  equal(bodyProps.competitors, competitors, "competitors pass through unchanged")
  equal(bodyProps.subjectType, "brand", "subject type passes through")
  equal(summaryResult, penetration, "summary receives the same result object")
  deep(penetration, before, "render does not mutate the result")
  equal(renderToStaticMarkup(React.createElement(SharedPenetrationView, props)), markup, "same input renders deterministically")

  const person = renderToStaticMarkup(React.createElement(SharedPenetrationView, {
    ...props,
    clientName: "测试品牌",
    subjectType: "person",
    penetration: { generatedAt: "2026-01-02T03:04:05Z", byModel: {} } as unknown as PenetrationResult,
  }))
  ok(person.includes("个人 IP 可见度检测结果"), "person title is preserved")
  ok(!person.includes("客户："), "same client and brand does not duplicate customer label")
  ok(person.includes("0 个问题 · 0 个 AI 模型"), "empty models render zero counts")
  ok(person.includes("2026"), "valid dates use locale rendering")

  mocks["@/components/penetration/shared-penetration-view"] = {
    __esModule: true,
    default: (props: Record<string, unknown>) => {
      routeProps = props
      return React.createElement("div", null, "ROUTE_VIEW")
    },
  }
  mocks["@/components/client-feedback/public-report-actions"] = { __esModule: true, default: () => React.createElement("div", null, "ACTIONS") }
  mocks["@/lib/penetration/share-store"] = { viewPenetrationShare: async (token: string) => token === "valid" ? share : null }
  mocks["next/navigation"] = { notFound: () => { throw new Error("NEXT_NOT_FOUND") } }
  const page = require("../src/app/penetration/share/[token]/page.tsx") as typeof import("../src/app/penetration/share/[token]/page")
  const routeMarkup = renderToStaticMarkup(await page.default({ params: Promise.resolve({ token: "valid" }) }))
  ok(routeMarkup.includes("ACTIONS") && routeMarkup.includes("ROUTE_VIEW"), "route composes public actions and view")
  deep({
    clientName: routeProps.clientName,
    ourBrand: routeProps.ourBrand,
    brandAliases: routeProps.brandAliases,
    competitors: routeProps.competitors,
    subjectType: routeProps.subjectType,
    sharedAt: routeProps.sharedAt,
  }, {
    clientName: "客户公司",
    ourBrand: "测试品牌",
    brandAliases: aliases,
    competitors,
    subjectType: "brand",
    sharedAt: "invalid-shared-at",
  }, "route maps all public props")
  equal(routeProps.penetration, penetration, "route passes the same result object")
  deep(page.metadata.robots, { index: false, follow: false, noarchive: true }, "share page stays noindex")
  await assert.rejects(() => page.default({ params: Promise.resolve({ token: "missing" }) }), /NEXT_NOT_FOUND/)
  assertions += 1

  console.log(JSON.stringify({ result: "PASS", assertions, covers: ["static-markup", "question-model-counts", "date-fallback-and-locale", "child-props", "read-only", "route-props", "token-404", "noindex"] }, null, 2))
} finally {
  Module._load = originalLoad
}
