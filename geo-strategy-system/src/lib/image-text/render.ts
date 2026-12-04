import "server-only"

import { constants } from "node:fs"
import { access, readFile } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"
import { chromium, type Browser } from "playwright"
import type { ImageTextDocument } from "@/types/image-text"
import { IMAGE_TEXT_PAGE_HEIGHT, IMAGE_TEXT_PAGE_WIDTH, ImageTextValidationError } from "./document"
import { buildImageTextHtml, type ImageTextHtmlOptions } from "./template"

export interface ImageTextRenderOptions extends Pick<ImageTextHtmlOptions, "backgrounds" | "pageIds"> {
  scale?: 1 | 2
  signal?: AbortSignal
  /** Persist each successful page before continuing, so retries reuse completed assets. */
  onPage?: (page: RenderedImageTextPage) => Promise<void> | void
}

export interface RenderedImageTextPage {
  pageId: string
  buffer: Buffer
  width: number
  height: number
}

let localFontPromise: Promise<NonNullable<ImageTextHtmlOptions["fontData"]>> | undefined

async function localFonts(): Promise<NonNullable<ImageTextHtmlOptions["fontData"]>> {
  if (!localFontPromise) {
    localFontPromise = Promise.all([
      readFile(path.join(process.cwd(), "public/fonts/noto-sans-sc-regular.woff")),
      readFile(path.join(process.cwd(), "public/fonts/noto-sans-sc-bold.woff")),
    ]).then(([regular, bold]) => ({
      regular: `data:font/woff;base64,${regular.toString("base64")}`,
      bold: `data:font/woff;base64,${bold.toString("base64")}`,
    })).catch(() => {
      localFontPromise = undefined
      throw new ImageTextValidationError("图文中文字体读取失败，请检查部署中的 public/fonts 文件")
    })
  }
  return localFontPromise
}

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const error = new Error("图文渲染已取消")
    error.name = "AbortError"
    throw error
  }
}

async function launchBrowser(): Promise<Browser> {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?.trim() || undefined
  const options = { headless: true, timeout: 30_000 }
  try {
    return await chromium.launch({ ...options, executablePath })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (executablePath) {
      throw new ImageTextValidationError("图文渲染浏览器启动失败，请检查 PLAYWRIGHT_CHROMIUM_EXECUTABLE 指向的可执行文件")
    }
    // Only missing browser installations permit a local-development fallback.
    // Crashes, permissions and launch timeouts still surface instead of switching engines.
    if (!/Executable doesn't exist/i.test(message)) {
      throw new ImageTextValidationError(`图文渲染浏览器启动失败：${message.trim().split("\n")[0]}`)
    }
  }

  // A Playwright full Chromium may be installed without its headless-shell package.
  const candidates = [chromium.executablePath()]
  if (process.env.NODE_ENV !== "production") {
    if (process.platform === "darwin") {
      candidates.push(
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        path.join(homedir(), "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
      )
    } else if (process.platform === "win32") {
      for (const root of [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA]) {
        if (root) candidates.push(path.join(root, "Google/Chrome/Application/chrome.exe"))
      }
    } else if (process.platform === "linux") {
      candidates.push("/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/opt/google/chrome/chrome")
    }
  }
  for (const candidate of candidates) {
    try { await access(candidate, constants.X_OK) } catch { continue }
    try {
      return await chromium.launch({ ...options, executablePath: candidate })
    } catch {
      throw new ImageTextValidationError(`图文渲染浏览器启动失败，请检查本机浏览器：${candidate}，或设置 PLAYWRIGHT_CHROMIUM_EXECUTABLE`)
    }
  }
  throw new ImageTextValidationError("图文渲染缺少浏览器，请运行 npx playwright install chromium，或设置 PLAYWRIGHT_CHROMIUM_EXECUTABLE 指向可用的 Chrome 可执行文件")
}

/** Called by a background worker; browser and font resources are reused across its pages. */
export async function renderImageTextPages(value: ImageTextDocument, options: ImageTextRenderOptions = {}): Promise<RenderedImageTextPage[]> {
  checkAbort(options.signal)
  const scale = options.scale ?? 1
  if (scale !== 1 && scale !== 2) throw new ImageTextValidationError("图片清晰度需要选择标准或两倍高清")
  const html = buildImageTextHtml(value, { ...options, fontData: await localFonts() })
  checkAbort(options.signal)
  let browser: Browser | undefined
  const cancel = () => { void browser?.close().catch(() => undefined) }
  options.signal?.addEventListener("abort", cancel, { once: true })
  try {
    browser = await launchBrowser()
    checkAbort(options.signal)
    const context = await browser.newContext({
      viewport: { width: IMAGE_TEXT_PAGE_WIDTH, height: IMAGE_TEXT_PAGE_HEIGHT },
      deviceScaleFactor: scale,
      offline: true,
      serviceWorkers: "block",
    })
    await context.route("**/*", (route) => route.abort())
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    await page.setContent(html, { waitUntil: "load", timeout: 20_000 })
    // Chromium suppresses font/animation callbacks when JavaScript is disabled.
    // The template's CSP blocks page scripts; DevTools still awaits local resources.
    await page.waitForFunction(() => document.fonts.status === "loaded" && Array.from(document.images).every((image) => image.complete))
    await page.evaluate(async () => {
      await Promise.all([
        document.fonts.load('400 24px "ImageText Sans"', "图文品牌资料"),
        document.fonts.load('700 24px "ImageText Sans"', "图文品牌资料"),
      ])
      await document.fonts.ready
      const fonts = Array.from(document.fonts).filter((font) => font.family.replace(/["']/g, "") === "ImageText Sans")
      if (fonts.length !== 2 || fonts.some((font) => font.status !== "loaded")) {
        throw new Error("图文中文字体加载失败")
      }
      await Promise.all(Array.from(document.images).map(async (image) => {
        await image.decode()
        if (!image.naturalWidth || !image.naturalHeight) throw new Error("图文背景图片加载失败")
      }))
    })
    checkAbort(options.signal)
    const layoutErrors = await page.evaluate(() => {
      const errors: { pageId: string; field: string }[] = []
      for (const sheet of Array.from(document.querySelectorAll<HTMLElement>("[data-image-text-page]"))) {
        const pageId = sheet.dataset.pageId || ""
        const bounds = sheet.getBoundingClientRect()
        if (Math.abs(bounds.width - 1080) > 1 || Math.abs(bounds.height - 1440) > 1) {
          errors.push({ pageId, field: "页面尺寸" })
        }
        const main = sheet.querySelector<HTMLElement>("[data-overflow-root]")!
        const mainBounds = main.getBoundingClientRect()
        const story = main.querySelector<HTMLElement>(".story")!
        if (story.getBoundingClientRect().bottom > mainBounds.bottom + 1) {
          errors.push({ pageId, field: "正文容量" })
        }
        for (const element of Array.from(sheet.querySelectorAll<HTMLElement>("[data-text-field]"))) {
          const rect = element.getBoundingClientRect()
          const withinMain = main.contains(element)
          const limit = withinMain ? mainBounds : bounds
          // CJK glyph ascenders may exceed a line box while remaining fully visible.
          // Measure the real text bounds against its printable region, not scrollHeight.
          const range = document.createRange()
          range.selectNodeContents(element)
          const textBounds = range.getBoundingClientRect()
          if (rect.left < limit.left - 1 || rect.right > limit.right + 1 || rect.top < limit.top - 1 || rect.bottom > limit.bottom + 1 || textBounds.left < limit.left - 1 || textBounds.right > limit.right + 1 || textBounds.top < limit.top - 1 || textBounds.bottom > limit.bottom + 1 || element.scrollWidth > element.clientWidth + 1) {
            errors.push({ pageId, field: element.dataset.textField || "文字区域" })
          }
        }
      }
      return errors
    })
    if (layoutErrors.length) {
      const pageIds = Array.from(new Set(layoutErrors.map((error) => error.pageId)))
      throw new ImageTextValidationError(`图文页面 ${pageIds.join("、")} 的文字超出可用区域，请精简这些页面后重新排版`)
    }
    const output: RenderedImageTextPage[] = []
    for (const locator of await page.locator("[data-image-text-page]").all()) {
      checkAbort(options.signal)
      const pageId = await locator.getAttribute("data-page-id")
      if (!pageId) throw new ImageTextValidationError("图文页面标识缺失")
      const buffer = await locator.screenshot({ type: "png", animations: "disabled", caret: "hide", scale: "device" })
      const rendered = { pageId, buffer, width: IMAGE_TEXT_PAGE_WIDTH * scale, height: IMAGE_TEXT_PAGE_HEIGHT * scale }
      await options.onPage?.(rendered)
      output.push(rendered)
    }
    checkAbort(options.signal)
    return output
  } catch (error) {
    checkAbort(options.signal)
    throw error
  } finally {
    options.signal?.removeEventListener("abort", cancel)
    await browser?.close().catch(() => undefined)
  }
}
