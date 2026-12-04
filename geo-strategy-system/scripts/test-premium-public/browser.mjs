import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { chromium } from "playwright"

// Exercise the actual client across two browser processes, with localhost HTTP
// fixtures. test-premium-journey covers the corresponding Next/PG billing path.
const siteId = "b".repeat(32)
const path = "/premium-public/" + siteId
const api = "/api/premium-public/sites/" + siteId
const question = "本地浏览器验收的合成问题"
const answer = { status: "answered", answer: "本地夹具答复", sources: [{ title: "夹具" }] }
const bundle = await build({ stdin: { contents: `
  import { createRoot } from 'react-dom/client'
  import { PublicQuestionForm } from './src/app/premium-public/[siteId]/question-form'
  createRoot(document.getElementById('app')).render(<PublicQuestionForm siteId="${siteId}" contact="夹具联系人" />)
`, resolveDir: process.cwd(), loader: "tsx" }, jsx: "automatic", bundle: true, write: false,
  define: { "process.env.NODE_ENV": '"production"' } })
const fixture = await mkdtemp(join(tmpdir(), "geo-public-browser-"))
let onSent, onResume, receipt, htmlFailure = false, posts = 0, sessions = 0
const sent = new Promise(resolve => { onSent = resolve })
const gate = new Promise(resolve => { onResume = resolve })
const server = createServer(async (req, res) => {
  const json = (value, status = 200) => {
    res.writeHead(status, { "content-type": "application/json" })
    res.end(JSON.stringify(value))
  }
  if (req.url === path) return res.end('<div id="app"></div><script src="/ui.js"></script>')
  if (req.url === "/ui.js") {
    res.setHeader("content-type", "text/javascript")
    return res.end(bundle.outputFiles[0].contents)
  }
  if (req.url === api && req.method === "GET") {
    sessions++
    res.setHeader("set-cookie", "fixture_actor=original; HttpOnly; SameSite=Strict; Max-Age=604800; Path=" + api)
    return json({})
  }
  if (req.url === api && req.method === "POST") {
    posts++
    let body = ""
    for await (const chunk of req) body += chunk
    const turn = JSON.parse(body)
    assert.equal(turn.question, question)
    receipt = turn.requestId
    onSent()
    await gate
    return json(answer)
  }
  if (req.url === api + "/receipts/" + receipt && req.method === "GET") {
    if (htmlFailure) { res.writeHead(502); return res.end("<html>private proxy details</html>") }
    return req.headers.cookie?.includes("fixture_actor=original") ? json(answer) : json({ error: "当前会话没有这条记录。" }, 404)
  }
  res.writeHead(404); res.end()
})
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
const origin = "http://127.0.0.1:" + server.address().port
const open = () => chromium.launchPersistentContext(fixture, {
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, viewport: { width: 390, height: 844 },
})
let browser
try {
  browser = await open()
  let page = await browser.newPage()
  await page.goto(origin + path)
  await page.getByRole("textbox").fill(question)
  await page.getByRole("button", { name: "提交问题" }).click()
  await sent
  const cookie = (await browser.cookies()).find(c => c.name === "geo_public_receipt")
  assert.equal(cookie?.value, receipt)
  assert.equal(cookie?.path, path)
  assert.ok(Math.abs(cookie.expires - Date.now() / 1000 - 86400) < 60)
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(sessionStorage) + JSON.stringify(localStorage)), new RegExp(question))
  await browser.close() // The first browser received no reply bytes.
  onResume()
  browser = await open()
  page = await browser.newPage()
  await page.goto(origin + path)
  assert.equal(await page.evaluate(() => sessionStorage.length), 0)
  const read = page.getByRole("button", { name: "查看原问题的答复" })
  await read.click()
  await page.getByText(answer.answer).waitFor()
  await browser.clearCookies({ name: "fixture_actor" })
  await read.click()
  await page.getByRole("alert").filter({ hasText: "当前会话没有这条记录" }).waitFor()
  htmlFailure = true
  await read.click()
  await page.getByRole("alert").filter({ hasText: "尚未确认答复" }).waitFor()
  assert.doesNotMatch(await page.locator("body").innerText(), /private proxy|Unexpected token/)
  assert.deepEqual([posts, sessions], [1, 1])
  await page.getByRole("button", { name: "新问题" }).click()
  await page.getByRole("textbox").waitFor()
  assert.ok(!(await browser.cookies()).some(c => c.name === "geo_public_receipt"))
  console.log("PASS full browser close/reopen during POST, opaque 24h receipt, read-only recovery, expired session and invalid network acknowledgement")
} finally {
  onResume()
  await browser?.close()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  await rm(fixture, { recursive: true, force: true })
}
