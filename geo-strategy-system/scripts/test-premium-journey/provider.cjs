// Preloaded only by the disposable Next server. Record the exact model inputs and
// support a held reply so duplicate requests can interleave while a point is reserved.
/* eslint-disable @typescript-eslint/no-require-imports -- Node loads this CommonJS fixture with --require. */
const { appendFileSync, existsSync } = require("node:fs")
const { setTimeout: delay } = require("node:timers/promises")
const localFetch = globalThis.fetch

globalThis.fetch = async function fixtureFetch(input, init) {
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    return localFetch(input, init)
  }
  if (url.hostname !== "dashscope.aliyuncs.com" || !url.pathname.endsWith("/chat/completions")) {
    throw new Error("Remote network disabled by the premium journey fixture")
  }
  const request = new Request(input, init)
  const payload = await request.json()
  const user = payload.messages.find(message => message.role === "user")
  const { question, sources } = JSON.parse(user.content)
  appendFileSync("fixture-model.jsonl", JSON.stringify(payload) + "\n")
  if (question.includes("故障")) return Response.json({ error: "fixture provider error" }, { status: 500 })
  if (question.includes("中断")) await delay(30_000)
  if (question.includes("并发")) {
    for (let i = 0; i < 300 && !existsSync("fixture-allow-answer"); i++) await delay(100)
  }
  const quotes = sources.slice(0, 1).map(source => ({ source: source.source, text: source.text }))
  return Response.json({
    choices: [{ message: { role: "assistant", content: JSON.stringify({ quotes }) }, finish_reason: "stop" }],
    usage: { prompt_tokens: 64, completion_tokens: 30, total_tokens: 94 },
  })
}
