/* eslint-disable @typescript-eslint/no-require-imports -- Local fixture Node preload only. */
const { readFileSync, appendFileSync } = require("node:fs")
const { setTimeout: delay } = require("node:timers/promises")
require("node:dns/promises").resolveTxt = async hostname => {
  appendFileSync("dns-queries.jsonl", JSON.stringify({ hostname }) + "\n")
  const record = JSON.parse(readFileSync("dns-records.json", "utf8"))[hostname]
  if (record?.delay) await delay(record.delay)
  if (!record || record.error) throw new Error("Fixture DNS unavailable")
  return record.records
}
require("node:module").syncBuiltinESMExports()
const realFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return realFetch(input, init)
  if (url.hostname !== "dashscope.aliyuncs.com" || !url.pathname.endsWith("/chat/completions"))
    throw new Error("External request disabled in domain fixture")
  const { messages } = await new Request(input, init).json()
  const user = JSON.parse(messages.find(message => message.role === "user").content)
  appendFileSync("domain-provider.jsonl", JSON.stringify(user) + "\n")
  return Response.json({ choices: [{ message: { role: "assistant", content: JSON.stringify({
    quotes: user.sources.slice(0, 1).map(source => ({ source: source.source, text: source.text })),
  }) }, finish_reason: "stop" }], usage: { prompt_tokens: 80, completion_tokens: 80, total_tokens: 160 } })
}
