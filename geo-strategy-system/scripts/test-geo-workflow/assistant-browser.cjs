// Usage: node scripts/test-geo-workflow/assistant-browser.cjs <private-session.json> [evidence-directory]
/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { chromium, expect } = require('@playwright/test')

/**
 * @param {import('@playwright/test').Page} workspace
 * @param {string} clientId
 * @param {'和途途聊聊' | '打开途途'} entry
 */
async function openTutu(workspace, clientId, entry) {
  const button = workspace.getByRole('button', { name: entry, exact: true })
  const panel = workspace.getByRole('dialog', { name: '途途', exact: true })
  await expect(button).toBeVisible({ timeout: 150000 })
  await expect(panel).toBeHidden()
  const url = workspace.url()
  assert.equal(new URL(url).searchParams.get('clientId'), clientId)
  const root = await workspace.locator('html').elementHandle()
  await button.click()
  await expect(panel).toBeVisible({ timeout: 45000 })
  await expect(panel.getByRole('textbox', { name: '给途途发消息', exact: true })).toBeEditable()
  await expect(panel.getByRole('log', { name: '途途对话', exact: true })).not.toContainText('正在读取会话', { timeout: 45000 })
  await expect(panel.getByRole('alert')).toHaveCount(0)
  assert.equal(workspace.url(), url)
  assert.equal(await root.evaluate(el => el === document.documentElement), true)
  await root.dispose()
  assert.equal(workspace.context().pages().length, 1)
  return panel
}

async function main() {
  const { origin: address, cookie, clientId, otherClientId } = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
  const origin = new URL(address)
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname), 'Local acceptance environment required')
  const separator = cookie.indexOf('=')
  assert.ok(separator > 0 && clientId)
  const output = process.argv[3] || fs.mkdtempSync(path.join(os.tmpdir(), 'geo-assistant-browser-'))
  fs.mkdirSync(output, { recursive: true })
  const localChrome = path.resolve('.data/local-publishing-browsers/chromium-1228/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')
  const executablePath = process.env.QA_CHROME_PATH || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || (fs.existsSync(localChrome) ? localChrome : undefined)
  const browser = await chromium.launch({ executablePath, headless: true })
  const context = await browser.newContext({ viewport: { width: 1360, height: 930 }, locale: 'zh-CN' })
  const messages = []
  const page = await context.newPage()
  let extraPages = 0
  context.on('page', () => extraPages++)
  page.setDefaultNavigationTimeout(150000)
  let step = 'open workspace'
  try {
    await context.addCookies([{ name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: origin.origin, httpOnly: true }])
    const endpoint = new URL('/api/workspace-assistant', origin).href
    const getConversation = async () => {
      const response = await context.request.get(endpoint, { params: { clientId } })
      assert.equal(response.status(), 200, 'Read the test customer conversation')
      return (await response.json()).conversation
    }
    const assistantResponse = () => page.waitForResponse(response => response.url() === endpoint && response.request().method() === 'POST', { timeout: 150000 })
    context.on('request', request => {
      if (request.method() === 'POST' && request.url() === endpoint) messages.push(request.postDataJSON())
    })
    const compound = '给采购负责人写两篇文章，把第一篇做成图文，再改短第二篇'
    const workspaceUrl = new URL('/workspace', origin)
    workspaceUrl.searchParams.set('clientId', clientId)
    workspaceUrl.searchParams.set('view', 'overview')
    await page.goto(workspaceUrl.href, { waitUntil: 'domcontentloaded' })
    const chat = await openTutu(page, clientId, '和途途聊聊')
    const composer = chat.getByRole('textbox', { name: '给途途发消息', exact: true })
    assert.equal((await getConversation()).messages.length, 0, 'Use a fresh test customer')
    step = 'collapse and reopen the same panel with its unsent draft'
    await composer.fill(compound)
    await expect(chat.getByRole('button', { name: '发送消息', exact: true })).toBeEnabled()
    const homeEntry = page.getByRole('button', { name: '和途途聊聊', exact: true })
    await homeEntry.click()
    await expect(chat).toHaveCount(1)
    await expect(composer).toHaveValue(compound)
    const desktopBounds = await chat.boundingBox()
    assert.ok(desktopBounds && desktopBounds.width < 1360 && desktopBounds.height < 930)
    await composer.press('Escape')
    await expect(chat).toBeHidden()
    await expect(homeEntry).toBeFocused()
    await openTutu(page, clientId, '打开途途')
    await expect(composer).toHaveValue(compound)
    assert.equal(messages.length, 0)
    step = 'submit request inside the current workspace'
    const planned = assistantResponse()
    await composer.press('Enter')
    const planResponse = await planned
    assert.equal(planResponse.status(), 200)
    const proposed = (await planResponse.json()).conversation
    assert.equal(proposed.status, 'waiting')
    const lastReply = proposed.messages.filter(msg => msg.role === 'assistant').at(-1)
    await expect(chat).toContainText('采购负责人')
    await expect(chat).toContainText('积分')
    await expect(chat).toContainText(lastReply.text)
    await page.screenshot({ path: path.join(output, 'plan-desktop.png') })
    step = 'confirm in conversation'
    await composer.fill('开始')
    const confirmed = assistantResponse()
    await composer.press('Enter')
    const acknowledged = await confirmed
    assert.equal(acknowledged.status(), 200)
    assert.equal((await acknowledged.json()).conversation.status, 'running')
    await chat.getByRole('button', { name: '收起途途', exact: true }).click()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await openTutu(page, clientId, '打开途途')
    await expect(chat).toContainText(compound, { timeout: 35000 })
    const bounds = await chat.boundingBox()
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 391 && bounds.width >= 300 && bounds.y >= 0 && bounds.y + bounds.height <= 845, 'Mobile chat controls stay inside the viewport')
    step = 'wait for background work and previews'
    let latest
    await expect.poll(async () => {
      latest = await getConversation()
      return ['idle', 'failed'].includes(latest.status) ? latest.status : 'working'
    }, { timeout: 480000, intervals: [1200, 2000, 3000] }).not.toBe('working')
    assert.equal(latest.status, 'idle', latest.progress)
    const articles = latest.outputs.filter(item => item.kind === 'article')
    const images = latest.outputs.filter(item => item.kind === 'imageText')
    assert.equal(articles.length, 2)
    assert.equal(images.length, 1)
    assert.equal(articles[0].version, 1)
    assert.equal(articles[1].version, 2)
    assert.ok(articles.every(article => article.markdown && article.jobId))
    assert.equal(articles[1].sourceId, articles[1].id)
    assert.notEqual(articles[1].jobId, articles[1].id)
    assert.equal(images[0].sourceId, articles[0].id, 'Image-text comes from the first article')
    assert.ok(images[0].images?.length, 'Image-text contains actual generated images')
    assert.deepEqual(messages.map(item => item.message), [compound, '开始'])
    assert.equal(messages[1].replyTo, lastReply.id)
    assert.ok(messages.every(item => item.clientId === clientId && item.requestId))
    assert.equal(new Set(messages.map(item => item.requestId)).size, 2)
    await expect(chat.locator('details')).toHaveCount(3, { timeout: 35000 })
    for (const item of [...articles, ...images]) {
      const label = item.kind === 'article' ? `文章 ${articles.indexOf(item) + 1} · 第 ${item.version} 版` : `图文 · 第 ${item.version} 版`
      const card = chat.locator('details').filter({ has: page.locator('summary').getByText(label, { exact: true }) })
      await expect(card.locator('summary')).toContainText(item.title)
      await card.locator('summary').click()
      if (item.kind === 'article') {
        const preview = card.locator(':scope > div')
        await expect(preview).toBeVisible()
        const rendered = (await preview.innerText()).replace(/\s+/g, '')
        assert.ok(rendered.length >= 20 && rendered.length >= item.markdown.trim().length * 0.35, 'Expanded preview includes article body')
        await card.locator('summary').evaluate(summary => summary.scrollIntoView({ block: 'start' }))
      }
      else {
        const img = card.locator('img').first()
        await img.scrollIntoViewIfNeeded()
        await expect.poll(() => img.evaluate(node => node.complete && node.naturalWidth > 0), { timeout: 35000 }).toBe(true)
      }
      await page.screenshot({ path: path.join(output, item.kind === 'imageText' ? 'image-text-mobile.png' : `article-${articles.indexOf(item) + 1}-mobile.png`) })
      await card.locator('summary').click()
    }
    assert.equal(await chat.evaluate(el => el.scrollWidth <= el.clientWidth), true)
    step = 'switch customers in the workspace and verify isolated histories'
    workspaceUrl.searchParams.set('clientId', otherClientId)
    await page.goto(workspaceUrl.href, { waitUntil: 'domcontentloaded' })
    const other = await openTutu(page, otherClientId, '打开途途')
    await expect(other).not.toContainText(compound)
    await expect(other).toContainText('途途隔离验收企业')
    const otherState = await context.request.get(endpoint, { params: { clientId: otherClientId } })
    assert.equal(otherState.status(), 200)
    assert.deepEqual((await otherState.json()).conversation.messages, [])
    step = 'restore the first customer from the previous assistant URL'
    const bookmark = new URL('/workspace/assistant', origin)
    bookmark.searchParams.set('clientId', clientId)
    await page.goto(bookmark.href, { waitUntil: 'domcontentloaded' })
    await page.waitForURL(url => url.pathname === '/workspace' && url.searchParams.get('clientId') === clientId)
    await expect(chat).toBeVisible()
    await expect(chat).toContainText(compound)
    assert.equal(context.pages().length, 1)
    assert.equal(extraPages, 0)
    const report = { status: 'passed', samePagePanel: true, browserTabs: context.pages().length, retainsDraftOnCollapse: true, legacyBookmarkOpensPanel: true, customerIsolation: true, scopedMessages: messages.length, articleCount: articles.length, versions: articles.map(a => a.version), imagePages: images[0].images.length, mobileWidth: bounds.width, restoredAfterReload: true }
    fs.writeFileSync(path.join(output, 'browser-report.json'), JSON.stringify(report, null, 2))
    console.log(JSON.stringify(report))
  } catch (error) {
    fs.writeFileSync(path.join(output, 'browser-report.json'), JSON.stringify({ status: 'failed', step, submittedMessages: messages.length }, null, 2))
    await page.screenshot({ path: path.join(output, 'failed-browser-step.png'), timeout: 5000 }).catch(() => {})
    console.error('Assistant browser failed at', step)
    throw error
  } finally { await browser.close() }
}
module.exports = { openTutu }
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1 })
