// Offline provider, preloaded only by the disposable application server.
/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS preload fixture. */
const { appendFileSync, existsSync } = require("node:fs")
const { setTimeout: delay } = require("node:timers/promises")
const originalFetch = globalThis.fetch

function answer(value) {
  return Response.json({ choices: [{ message: { role: "assistant", content: typeof value === "string" ? value : JSON.stringify(value) }, finish_reason: "stop" }],
    usage: { prompt_tokens: 180, completion_tokens: 110, total_tokens: 290 } })
}

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return originalFetch(input, init)
  // Next dev asks for its version banner; satisfy it locally as well.
  if (url.hostname === "registry.npmjs.org" && url.pathname === "/-/package/next/dist-tags") return Response.json({ latest: require("next/package.json").version })
  if (url.hostname !== "dashscope.aliyuncs.com" || !url.pathname.endsWith("/chat/completions")) {
    appendFileSync("blocked-remote.jsonl", JSON.stringify({ host: url.hostname, path: url.pathname }) + "\n")
    throw new Error("External network disabled by the isolated site builder fixture")
  }
  const { messages } = await new Request(input, init).json()
  const system = messages.find(m => m.role === "system")?.content || ""
  const user = messages.find(m => m.role === "user")?.content || ""
  if (system.includes("客户资料抽取助手")) {
    appendFileSync("provider-calls.jsonl", JSON.stringify({ stage: "extract", messages }) + "\n")
    const assets = []
    for (const part of user.split("【原文件：").slice(1)) {
      const fileName = part.slice(0, part.indexOf("】"))
      for (const [, title, content] of part.matchAll(/^资料条目（([^）]+)）：([^\n]+)$/gm)) {
        assets.push({ title, content: content.trim(), kind: title.includes("案例") ? "case" : title.includes("简介") ? "identity" : "product",
          evidence_level: "primary", source_file: fileName, source_locator: "企业资料条目", subject_name: "晴堤探针" })
      }
    }
    if (!assets.length) throw new Error("Extraction prompt did not contain the uploaded records")
    return answer({ knowledge_assets: assets })
  }
  const body = JSON.parse(user)
  if (!Array.isArray(body.sources) || !Object.hasOwn(body, "field")) throw new Error("Unexpected model call in site builder fixture")
  appendFileSync("provider-calls.jsonl", JSON.stringify({ stage: "builder", messages, input: body }) + "\n")
  for (let i = 0; existsSync("hold-builder"); i++) {
    if (i > 900) throw new Error("Fixture did not release builder provider")
    await delay(100)
  }
  if (body.brief?.includes("fixture-invalid")) return answer("not valid JSON")
  if (body.brief?.includes("fixture-timeout")) throw new DOMException("Synthetic provider deadline exceeded", "TimeoutError")
  if (body.brief?.includes("fixture-empty") && body.field) return answer({ sections: { [body.field]: [] } })
  if (body.brief?.includes("fixture-unsupported")) return answer({ theme: "editorial", nav: ["home", "products", "cases", "news", "about", "contact"],
    sections: { intro: [{ assetId: body.sources[0]?.assetId, quote: "没有资料支持的虚构认证与夸大数字" }], products: [], cases: [], about: [] } })
  const normal = body.sources.filter(s => !s.title.includes("案例"))
  const source = normal[0] || body.sources[0]
  const quote = source ? [{ assetId: source.assetId, quote: source.text }] : []
  const cases = body.sources.filter(s => s.title.includes("案例")).slice(0, 1).map(s => ({ assetId: s.assetId, quote: s.text }))
  if (body.brief === "fixture-oneclick-prose") {
    const section = { body: source.text, sourceIds: [source.assetId] }
    const pages = ["service", "support", "faq", "about"].map(slug => ({ slug, title: "官网服务介绍", description: "当前品牌官网服务资料",
      body: source.text, kind: "service", sourceIds: [source.assetId] }))
    if (body.features.cities) pages.push({ ...pages[0], slug: "city-hangzhou", title: "杭州服务咨询", kind: "city" })
    if (body.features.thirdParty) pages.push({ ...pages[0], slug: "industry-guide", title: "行业选型指南", kind: "third-party" })
    return answer({ theme: "editorial", nav: ["home", "products", "cases", "news", "about", "contact"],
      sections: { intro: section, products: section, cases: { body: "", sourceIds: [] }, about: section }, pages })
  }
  if (body.field) return answer({ sections: { [body.field]: body.field === "cases" ? cases : quote } })
  return answer({ theme: "editorial", nav: ["home", "products", "cases", "news", "about", "contact"],
    sections: { intro: quote, products: quote, cases, about: quote } })
}
