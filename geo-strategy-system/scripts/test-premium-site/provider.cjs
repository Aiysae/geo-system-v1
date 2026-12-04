/* eslint-disable @typescript-eslint/no-require-imports -- Node preloads this offline fixture. */
const { appendFileSync, existsSync } = require("node:fs")
const { setTimeout: delay } = require("node:timers/promises")
const realFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]")
    return realFetch(input, init)
  if (url.hostname !== "dashscope.aliyuncs.com" || !url.pathname.endsWith("/chat/completions"))
    throw new Error("External request disabled in fixture")
  const { messages } = await new Request(input, init).json()
  const user = JSON.parse(messages.find((m) => m.role === "user").content)
  appendFileSync("site-provider.jsonl", JSON.stringify(user) + "\n")
  const out = user.question
    ? { quotes: user.sources.slice(0, 1).map((s) => ({ source: s.source, text: s.text })) }
    : {
        title: user.topic,
        body: (
          user.topic +
          "。\n\n" +
          (user.sources[0].text + "核对对应资料后再向企业确认适用范围。\n").repeat(40)
        ).slice(0, 1250),
      }
  if (user.topic?.includes("中断样例")) throw new Error("fixture provider interrupted")
  if (user.topic?.includes("跨午夜"))
    for (let i = 0; i < 400 && !existsSync("site-resume"); i++) await delay(100)
  if (user.topic?.includes("租约中断"))
    for (let i = 0; i < 400 && !existsSync("site-late-resume"); i++) await delay(100)
  return Response.json({
    choices: [{ message: { role: "assistant", content: JSON.stringify(out) }, finish_reason: "stop" }],
    usage: { prompt_tokens: 80, completion_tokens: 80, total_tokens: 160 },
  })
}
