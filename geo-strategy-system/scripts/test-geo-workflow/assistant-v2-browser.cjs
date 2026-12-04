// Usage: node scripts/test-geo-workflow/assistant-v2-browser.cjs <local-session.json> [evidence-directory]
/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { chromium, expect } = require("@playwright/test")
const { openTutu } = require("./assistant-browser.cjs")

async function main() {
  const fixture = JSON.parse(fs.readFileSync(process.argv[2], "utf8"))
  const origin = new URL(fixture.origin)
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname))
  const { clientId, cookie } = fixture
  const separator = cookie.indexOf("=")
  assert.ok(clientId && separator > 0)
  const evidence = process.argv[3] || fs.mkdtempSync(path.join(os.tmpdir(), "geo-assistant-v2-browser-"))
  fs.mkdirSync(evidence, { recursive: true })
  const localChrome = path.resolve(".data/local-publishing-browsers/chromium-1228/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing")
  const executablePath = process.env.QA_CHROME_PATH || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || (fs.existsSync(localChrome) ? localChrome : undefined)
  const browser = await chromium.launch({ headless: true, executablePath })
  const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1360, height: 930 } })
  const page = await context.newPage()
  context.setDefaultNavigationTimeout(150000)
  context.setDefaultTimeout(45000)
  const endpoint = new URL("/api/workspace-assistant", origin).href
  const uploads = []
  const turns = []
  let step = "open isolated workspace"
  context.on("request", request => {
    if (request.method() !== "POST") return
    if (request.url() === endpoint) turns.push(request.postDataJSON())
    if (request.url() === endpoint + "/attachments") uploads.push(request.url())
  })
  try {
    await context.addCookies([{ name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: origin.origin, httpOnly: true }])
    const workspace = new URL("/workspace", origin)
    workspace.searchParams.set("clientId", clientId)
    workspace.searchParams.set("view", "overview")
    await page.goto(workspace.href, { waitUntil: "domcontentloaded" })
    const chat = await openTutu(page, clientId, "打开途途")
    const input = chat.getByRole("textbox", { name: "给途途发消息", exact: true })
    const form = chat.locator("form")
    const submit = async (target, text) => {
      await target.fill(text)
      await expect(form.getByRole("button", { name: "发送消息", exact: true })).toBeEnabled({ timeout: 45000 })
      const response = page.waitForResponse(response => response.url() === endpoint && response.request().method() === "POST", { timeout: 150000 })
      await target.press("Enter")
      const result = await response
      const json = await result.json()
      assert.equal(result.status(), 200, json.error)
      return json.conversation
    }
    const snapshot = async () => {
      const response = await context.request.get(endpoint, { params: { clientId } })
      assert.equal(response.status(), 200)
      return (await response.json()).conversation
    }
    const waitUntil = async (predicate, label) => {
      let state
      await expect.poll(async () => {
        state = await snapshot()
        if (state.status === "failed") throw new Error(state.progress || state.messages.at(-1)?.text)
        return Boolean(predicate(state))
      }, { timeout: 360000, intervals: [850, 1300, 2000], message: label }).toBe(true)
      return state
    }

    step = "submit one file and the combined request"
    const name = fixture.sourceName || "企业客群资料.txt"
    const source = fixture.sourceText || "产品为检验探针，验收码为 FIXTURE-SIGNED-4731。目标客群包括采购负责人、企业老板和生产主管。采购负责人核对报价和交付条款。企业老板关注投入与回收。生产主管需校验随箱记录。"
    await form.getByLabel("上传企业资料", { exact: true }).setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(source) })
    await expect(form.getByRole("list", { name: "待发送资料" })).toContainText(name)
    const command = fixture.command || "从这份资料整理客群，保留采购和老板两类，再给采购写一篇。"
    await input.fill(command)
    await chat.getByRole("button", { name: "收起途途", exact: true }).click()
    await openTutu(page, clientId, "和途途聊聊")
    await expect(input).toHaveValue(command)
    await expect(form.getByRole("list", { name: "待发送资料" })).toContainText(name)
    assert.equal(uploads.length, 0)
    const plan = await submit(input, command)
    assert.equal(plan.status, "waiting", plan.messages.at(-1)?.text)
    assert.ok(turns[0].attachmentId)
    await expect(chat).toBeVisible()
    await expect(chat.getByRole("list", { name: "消息附件" }).first()).toContainText(name)
    await expect(chat).toContainText("积分")
    await submit(input, "开始")
    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload({ waitUntil: "domcontentloaded" })
    await openTutu(page, clientId, "打开途途")
    step = "review the restored material and confirm it in the conversation"
    const review = await waitUntil(state => state.status === "waiting" && state.messages.some(message => message.materials?.length), "Wait for material review")
    const materialMessage = review.messages.findLast(message => message.materials?.length)
    await expect(chat.getByRole("list", { name: "资料条目" }).last()).toBeVisible({ timeout: 45000 })
    const firstMaterial = chat.getByRole("list", { name: "资料条目" }).last().locator("details").first()
    await firstMaterial.locator("summary").click()
    await expect(firstMaterial).toContainText(materialMessage.materials[0].title)
    await firstMaterial.locator("summary").click()
    await page.screenshot({ path: path.join(evidence, "v2-material-review.png") })
    await submit(input, "确认资料")

    step = "review the selected personas and their avatars"
    const projected = await waitUntil(state => state.status === "waiting" && state.messages.some(message => message.personas?.length), "Wait for persona selection")
    const candidates = projected.messages.findLast(message => message.personas?.length).personas
    assert.equal(candidates.length, 2, JSON.stringify(candidates.map(p => p.name)))
    const buyer = candidates.find(p => /采购/.test(p.name))
    const owner = candidates.find(p => /老板|企业主|经营者/.test(p.name))
    assert.ok(buyer && owner && !candidates.some(p => /生产主管/.test(p.name)))
    const cards = chat.getByRole("list", { name: "客群画像卡" }).last()
    await expect(cards.getByRole("heading", { name: buyer.name, exact: true })).toBeVisible({ timeout: 45000 })
    await expect(cards.getByRole("heading", { name: owner.name, exact: true })).toBeVisible()
    const imgs = cards.locator("img")
    await expect(imgs).toHaveCount(2)
    await expect.poll(() => imgs.evaluateAll(els => els.every(el => el.complete && el.naturalWidth > 0 && el.getBoundingClientRect().width === 84))).toBe(true)
    assert.equal(await chat.evaluate(el => el.scrollWidth <= el.clientWidth), true)
    await cards.screenshot({ path: path.join(evidence, "v2-personas-mobile.png") })
    await submit(input, "确认画像")

    step = "receive an article for the saved procurement persona"
    const finished = await waitUntil(state => state.status === "idle" && state.outputs.some(output => output.kind === "article"), "Wait for writing to complete")
    const articles = finished.outputs.filter(output => output.kind === "article")
    assert.equal(articles.length, 1)
    assert.ok(articles[0].audiencePersonaId && articles[0].jobId && articles[0].markdown)
    await expect(chat.locator("summary").filter({ hasText: articles[0].title })).toBeVisible({ timeout: 45000 })
    const article = chat.locator("details").filter({ has: page.locator("summary").filter({ hasText: articles[0].title }) })
    await article.locator("summary").click()
    await expect(article.locator(":scope > div")).toBeVisible()
    assert.ok((await article.innerText()).length > 70)
    await page.screenshot({ path: path.join(evidence, "v2-article-mobile.png") })
    assert.deepEqual(turns.map(turn => turn.message), [command, "开始", "确认资料", "确认画像"])
    assert.equal(uploads.length, 1)

    step = "attach and remove pasted material without creating another paid job"
    await chat.getByRole("button", { name: "粘贴资料", exact: true }).click()
    await chat.getByRole("textbox", { name: "粘贴资料正文", exact: true }).fill("一份新的企业介绍，用来核对粘贴材料入口。")
    await chat.getByRole("button", { name: "附上这段资料", exact: true }).click()
    await expect(chat.getByRole("list", { name: "待发送资料" })).toContainText("粘贴资料.txt")
    await chat.getByRole("button", { name: "移除 粘贴资料.txt", exact: true }).click()
    await expect(chat.getByRole("list", { name: "待发送资料" })).toHaveCount(0)
    assert.equal(uploads.length, 1)
    const report = { status: "passed", turns: turns.map(t => t.message), uploadCount: uploads.length, source: name,
      reviewedMaterials: materialMessage.materials.length, personas: candidates.map(p => p.name),
      articleId: articles[0].id, articlePersona: articles[0].audiencePersonaId, mobileWidth: 390, restoredAfterReload: true, retainsPendingAttachmentOnCollapse: true, pasteAttachedAndRemoved: true }
    fs.writeFileSync(path.join(evidence, "v2-browser-report.json"), JSON.stringify(report, null, 2))
    console.log(JSON.stringify(report))
  } catch (error) {
    fs.writeFileSync(path.join(evidence, "v2-browser-report.json"), JSON.stringify({ status: "failed", step, turns: turns.map(t => t.message) }, null, 2))
    await page.screenshot({ path: path.join(evidence, "v2-failed.png"), timeout: 4000 }).catch(() => {})
    console.error(step, error.message)
    throw error
  } finally { await browser.close() }
}
main().catch(() => { process.exitCode = 1 })
