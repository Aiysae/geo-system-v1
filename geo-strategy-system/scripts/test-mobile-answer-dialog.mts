import assert from "node:assert/strict"
import http from "node:http"
import path from "node:path"
import { existsSync, readFileSync } from "node:fs"
import { build } from "esbuild"
import { chromium } from "@playwright/test"

const repo = process.env.COZE_REPO_DIR!
const artifactDir = process.env.COZE_TEST_ARTIFACT_DIR!
await import("node:fs/promises").then(fs => fs.mkdir(artifactDir, { recursive: true }))
let assertions = 0

function ok(value: unknown, message: string) {
  assert.ok(value, message)
  assertions += 1
}

function equal(actual: unknown, expected: unknown, message: string) {
  assert.strictEqual(actual, expected, message)
  assertions += 1
}

const fixture = `
import { createRoot } from "react-dom/client"
import MobileAnswerDialog from "./src/components/penetration/mobile-answer-view"

const byModel = {
  doubao: [
    { question: "同一问题", answer: "豆包第一答：我方品牌", searchSources: [] },
    { question: "第二问题", answer: "豆包第二答：我方品牌", searchSources: [] },
  ],
  deepseek: [
    { question: "同一问题", answer: "DeepSeek 第一答：我方品牌", searchSources: [] },
    { question: "第二问题", answer: "DeepSeek 第二答：我方品牌", searchSources: [] },
  ],
}
const root = createRoot(document.getElementById("root")!)
function onClose() {
  root.render(<div id="closed">已关闭</div>)
}
root.render(
  <MobileAnswerDialog
    byModel={byModel}
    initialModel="doubao"
    initialIndex={0}
    ourBrand="我方品牌"
    brandAliases={[]}
    onClose={onClose}
  />,
)
`

await build({
  stdin: { contents: fixture, resolveDir: repo, loader: "tsx" },
  outfile: path.join(artifactDir, "dialog-bundle.js"),
  bundle: true,
  format: "iife",
  platform: "browser",
  jsx: "automatic",
  logLevel: "silent",
  plugins: [{
    name: "coze-src-alias",
    setup(builder) {
      builder.onResolve({ filter: /^@\// }, args => {
        const base = path.join(repo, "src", args.path.slice(2))
        const resolved = [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")].find(existsSync)
        return resolved ? { path: resolved } : { errors: [{ text: `Cannot resolve ${args.path}` }] }
      })
    },
  }],
})

const html = `<!doctype html><html><body style="margin:20px;background:#e8edf3"><div id="root"></div><script src="/dialog-bundle.js"></script></body></html>`
const server = http.createServer((request, response) => {
  if (request.url === "/") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" })
    response.end(html)
    return
  }
  if (request.url === "/dialog-bundle.js") {
    response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" })
    response.end(readFileSync(path.join(artifactDir, "dialog-bundle.js")))
    return
  }
  response.writeHead(404)
  response.end()
})
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
const address = server.address()
if (!address || typeof address === "string") throw new Error("No local test port")
const url = `http://127.0.0.1:${address.port}`
const pageErrors: string[] = []
let browser
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined })
  const page = await browser.newPage({ viewport: { width: 760, height: 1000 } })
  page.on("pageerror", error => pageErrors.push(error.message))
  await page.goto(url, { waitUntil: "networkidle" })
  const dialog = page.getByRole("dialog")
  const previous = page.getByRole("button", { name: "上一条回答" })
  const next = page.getByRole("button", { name: "下一条回答" })
  const counter = page.locator("span.text-xs.text-slate-400")
  const bodyText = () => page.locator("body").innerText()

  equal(await dialog.getAttribute("aria-label"), "豆包 手机端视图", "initial model skin")
  equal(await counter.textContent(), "1 / 2", "initial index")
  ok((await bodyText()).includes("豆包第一答"), "initial answer")
  ok(await previous.isDisabled(), "previous disabled at start")
  ok(!(await next.isDisabled()), "next enabled at start")
  await page.screenshot({ path: path.join(artifactDir, "initial.png"), fullPage: true })

  await next.click()
  equal(await counter.textContent(), "2 / 2", "next increments index")
  ok((await bodyText()).includes("豆包第二答"), "next renders second answer")
  ok(!(await previous.isDisabled()), "previous enabled after next")
  ok(await next.isDisabled(), "next disabled at end")

  await page.getByRole("button", { name: "DeepSeek", exact: true }).click()
  equal(await dialog.getAttribute("aria-label"), "DeepSeek 手机端视图", "model switch skin")
  equal(await counter.textContent(), "2 / 2", "same-question ordinal follows model switch")
  ok((await bodyText()).includes("DeepSeek 第二答"), "same question second answer after model switch")
  await page.screenshot({ path: path.join(artifactDir, "after-model-switch.png"), fullPage: true })

  await previous.click()
  equal(await counter.textContent(), "1 / 2", "previous decrements index")
  ok((await bodyText()).includes("DeepSeek 第一答"), "previous renders first answer")
  ok(await previous.isDisabled(), "previous disabled at start after navigation")
  ok(!(await next.isDisabled()), "next re-enabled")

  const markCount = await page.locator("mark").count()
  ok(markCount > 0, "brand highlight initially rendered")
  await page.getByRole("button", { name: "已高亮我方品牌", exact: true }).click()
  equal(await page.locator("mark").count(), 0, "highlight toggle removes marks")
  ok(await page.getByRole("button", { name: "不高亮品牌", exact: true }).isVisible(), "toggle label updates")

  await page.getByRole("button", { name: "关闭", exact: true }).click()
  equal(await page.getByRole("dialog").count(), 0, "close unmounts dialog")
  ok(await page.locator("#closed").isVisible(), "close callback reached fixture")
  equal(pageErrors.length, 0, "no browser runtime errors")

  console.log(JSON.stringify({ result: "PASS", assertions, browser: "chromium", realClicks: ["next", "model-switch", "previous", "highlight-toggle", "close"], screenshots: [path.join(artifactDir, "initial.png"), path.join(artifactDir, "after-model-switch.png")], pageErrors }, null, 2))
} finally {
  if (browser) await browser.close()
  await new Promise<void>(resolve => server.close(() => resolve()))
}
