import assert from "node:assert/strict"
import { createRequire } from "node:module"
import type { PenetrationItem, PenetrationResult, PenetrationSource } from "../src/types"

const require = createRequire(import.meta.url)
const { buildArticleSourceModelGroups } = require("../src/lib/article-source-options") as typeof import("../src/lib/article-source-options")

let assertionCount = 0

function deepEqual(actual: unknown, expected: unknown, message: string): void {
  assert.deepStrictEqual(actual, expected, message)
  assertionCount += 1
}

function notSame(actual: unknown, expected: unknown, message: string): void {
  assert.notStrictEqual(actual, expected, message)
  assertionCount += 1
}

function source(url: string, title = "", snippet = ""): PenetrationSource {
  return { url, title, snippet, domain: "fixture.invalid", query: "fixture" }
}

function item(question: string, searchSources?: PenetrationSource[]): PenetrationItem {
  const base = {
    question,
    answer: "",
    mentionedBrands: [],
    topRecommended: null,
    hitOur: false,
  }
  return searchSources === undefined ? base : { ...base, searchSources }
}

function result(byModel: PenetrationResult["byModel"]): PenetrationResult {
  // 公开函数只读取 byModel；其余顶层字段与这些确定性特征用例无关。
  return { byModel } as PenetrationResult
}

deepEqual(buildArticleSourceModelGroups(undefined), [], "undefined 返回空数组")
deepEqual(buildArticleSourceModelGroups(result({})), [], "缺少全部模型键返回空数组")
deepEqual(
  buildArticleSourceModelGroups(result({
    doubao: [],
    deepseek: [item("没有 searchSources")],
    qwen: [item("空来源", [])],
  })),
  [],
  "空 items、缺失 searchSources 和空 searchSources 均不生成模型组",
)

const filteringInput = result({
  doubao: [item("过滤", [
    source("https://ok.example.com/news/valid#fragment"),
    source("http://http.example.com/news/valid", "HTTP 标题", "HTTP 摘要"),
    source("ftp://ok.example.com/news/ftp", "FTP 标题", "FTP 摘要"),
    source("not a valid url", "非法地址", "非法地址摘要"),
    source("https://blocked.example.com/"),
    source("https://images.example.com/assets/picture.png", "图片", "图片摘要长度足够十二字"),
  ])],
})

deepEqual(
  buildArticleSourceModelGroups(filteringInput),
  [{
    model: "doubao",
    label: "豆包",
    sourceCount: 2,
    domains: [
      {
        domain: "http.example.com",
        sources: [{
          title: "HTTP 标题",
          snippet: "HTTP 摘要",
          url: "http://http.example.com/news/valid",
          domain: "http.example.com",
          questions: ["过滤"],
        }],
      },
      {
        domain: "ok.example.com",
        sources: [{
          title: "ok.example.com",
          snippet: "",
          url: "https://ok.example.com/news/valid",
          domain: "ok.example.com",
          questions: ["过滤"],
        }],
      },
    ],
  }],
  "HTTP/HTTPS、hash、非法 URL、弱首页和静态资源过滤保持原行为",
)

const goldenInput = result({
  deepseek: [item("跨模型问题", [
    source("https://www.a.example.com/news/alpha#deepseek", "DeepSeek alpha", "DeepSeek 摘要"),
  ])],
  doubao: [
    item("  第一问  ", [
      source("https://b.example.com/articles/beta", "Beta title", "Beta snippet"),
      source("https://www.a.example.com/news/alpha#one"),
    ]),
    item("第二问", [
      source("https://www.a.example.com/news/alpha#two", "Alpha title", "Alpha snippet"),
      source("https://a.example.com/news/gamma", "Gamma title", "Gamma snippet"),
    ]),
    item("第一问", [
      source("https://www.a.example.com/news/alpha#three", "Later alpha", "Later snippet"),
      source("https://c.example.com/posts/delta", "Delta title", "Delta snippet"),
    ]),
    item("   ", [
      source("https://www.a.example.com/news/alpha#empty", "Ignored later title", "Ignored later snippet"),
      source("https://b.example.com/articles/beta", "Ignored beta title", "Ignored beta snippet"),
    ]),
  ],
})

const goldenExpected = [
  {
    model: "doubao",
    label: "豆包",
    sourceCount: 4,
    domains: [
      {
        domain: "a.example.com",
        sources: [
          {
            title: "a.example.com",
            snippet: "Alpha snippet",
            url: "https://www.a.example.com/news/alpha",
            domain: "a.example.com",
            questions: ["第一问", "第二问"],
          },
          {
            title: "Gamma title",
            snippet: "Gamma snippet",
            url: "https://a.example.com/news/gamma",
            domain: "a.example.com",
            questions: ["第二问"],
          },
        ],
      },
      {
        domain: "b.example.com",
        sources: [{
          title: "Beta title",
          snippet: "Beta snippet",
          url: "https://b.example.com/articles/beta",
          domain: "b.example.com",
          questions: ["第一问"],
        }],
      },
      {
        domain: "c.example.com",
        sources: [{
          title: "Delta title",
          snippet: "Delta snippet",
          url: "https://c.example.com/posts/delta",
          domain: "c.example.com",
          questions: ["第一问"],
        }],
      },
    ],
  },
  {
    model: "deepseek",
    label: "DeepSeek",
    sourceCount: 1,
    domains: [{
      domain: "a.example.com",
      sources: [{
        title: "DeepSeek alpha",
        snippet: "DeepSeek 摘要",
        url: "https://www.a.example.com/news/alpha",
        domain: "a.example.com",
        questions: ["跨模型问题"],
      }],
    }],
  },
]

const inputBeforeCalls = structuredClone(goldenInput)
const first = buildArticleSourceModelGroups(goldenInput)
const second = buildArticleSourceModelGroups(goldenInput)

deepEqual(first, goldenExpected, "完整公开金黄结果：模型顺序、合并、回填、分组、排序和计数")
deepEqual(second, goldenExpected, "相同输入重复调用返回相同值")
deepEqual(goldenInput, inputBeforeCalls, "公开函数不修改输入对象")
notSame(first, second, "不同调用不共享顶层返回数组")
notSame(first[0], second[0], "不同调用不共享模型组")
notSame(first[0].domains, second[0].domains, "不同调用不共享域名数组")
notSame(first[0].domains[0], second[0].domains[0], "不同调用不共享域名组")
notSame(first[0].domains[0].sources, second[0].domains[0].sources, "不同调用不共享来源数组")
notSame(first[0].domains[0].sources[0], second[0].domains[0].sources[0], "不同调用不共享来源对象")
notSame(
  first[0].domains[0].sources[0].questions,
  second[0].domains[0].sources[0].questions,
  "不同调用不共享 questions 数组",
)
notSame(
  first[0].domains[0].sources[0],
  first[1].domains[0].sources[0],
  "相同输入 URL 在不同模型组中也不共享来源对象",
)

first[0].domains[0].sources[0].title = "只修改第一次返回值"
first[0].domains[0].sources[0].questions.push("只修改第一次返回值")
first[0].domains.reverse()

deepEqual(second, goldenExpected, "修改第一次返回值不影响第二次返回值")
deepEqual(buildArticleSourceModelGroups(goldenInput), goldenExpected, "修改历史返回值不影响后续调用")
deepEqual(goldenInput, inputBeforeCalls, "修改返回值也不会反向修改输入")

console.log(JSON.stringify({
  result: "PASS",
  assertions: assertionCount,
  goldenModels: goldenExpected.map(group => group.model),
  goldenSourceCounts: goldenExpected.map(group => group.sourceCount),
  covers: [
    "empty-input",
    "url-filtering",
    "hash-removal",
    "merge-and-backfill",
    "question-dedup",
    "model-domain-source-order",
    "input-immutability",
    "cross-call-object-isolation",
  ],
}, null, 2))
