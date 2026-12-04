import assert from "node:assert/strict"
import path from "node:path"
import os from "node:os"
import { mkdtemp, rm } from "node:fs/promises"
import { chromium } from "@playwright/test"

const baseUrl = process.env.SHITU_UI_TEST_URL || "http://127.0.0.1:3000"
const profile=await mkdtemp(path.join(os.tmpdir(),"shitu-pwa-test-"))
const browser = await chromium.launchPersistentContext(profile,{headless:true,executablePath:process.env.PW_CHROMIUM_EXECUTABLE||undefined})
  .catch(async error=>{await rm(profile,{recursive:true,force:true});throw error})
const evidence=process.env.SHITU_UI_EVIDENCE_DIR || os.tmpdir()

async function verifyDesktop() {
  const page=await browser.newPage()
  await page.setViewportSize({width:1440,height:1000})
  await page.addInitScript(() => {
    // A genuine headless Chrome install UI cannot be accepted via Playwright.
    // Keep the browser's independent installability check, but deliver one
    // deterministic decision through the app's actual beforeinstallprompt handler.
    window.addEventListener("beforeinstallprompt",event=>{
      if(event.isTrusted){event.preventDefault();event.stopImmediatePropagation()}
    },{capture:true})
  })
  await page.goto(baseUrl, { waitUntil: "networkidle" })
  await page.evaluate(()=>{
    const prompt=new Event("beforeinstallprompt",{cancelable:true})
    Object.assign(prompt,{prompt:async()=>undefined,userChoice:Promise.resolve({outcome:"accepted",platform:"web"})})
    window.dispatchEvent(prompt)
  })
  await page.getByRole("button", { name: "安装桌面端", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "安装势途 GEO 桌面端" })
  await dialog.waitFor()
  await dialog.getByRole("button", { name: "立即免费安装" }).click()
  await dialog.getByText("安装完成", { exact: false }).waitFor()
  await dialog.getByText("原生内测安装包").click()
  assert.equal(await dialog.locator('a[href="/api/desktop/download/windows"]').count(), 1)
  assert.equal(await dialog.locator('a[href="/api/desktop/download/mac"]').count(), 1)
  const manifest = await page.request.get(`${baseUrl}/manifest.webmanifest`)
  assert.equal(manifest.ok(), true)
  const manifestBody = await manifest.json()
  assert.equal(manifestBody.display, "standalone")
  assert.equal(manifestBody.short_name, "势途 GEO")
  assert.equal(manifestBody.icons.some(icon => icon.sizes === "512x512"), true)
  const serviceWorker = await page.request.get(`${baseUrl}/sw.js`)
  assert.equal(serviceWorker.ok(), true)
  assert.match(await serviceWorker.text(), /\/api\//)
  const registration = await page.evaluate(async () => {
    const ready = await navigator.serviceWorker.ready
    return {
      scope: ready.scope,
      active: ready.active?.state,
      controlled: Boolean(navigator.serviceWorker.controller),
    }
  })
  assert.equal(registration.scope, `${baseUrl}/`)
  assert.equal(registration.active, "activated")
  assert.equal(registration.controlled, true)
  const devtools = await page.context().newCDPSession(page)
  const appManifest = await devtools.send("Page.getAppManifest")
  const installability = await devtools.send("Page.getInstallabilityErrors")
  assert.deepEqual(appManifest.errors, [])
  assert.deepEqual(installability.installabilityErrors, [])
  await page.screenshot({ path: path.join(evidence,"shitu-desktop-download-desktop.png"), fullPage: false })
  await page.close()
}

async function verifyMobile() {
  const page=await browser.newPage()
  await page.setViewportSize({width:390,height:844})
  await page.goto(baseUrl, { waitUntil: "networkidle" })
  const horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  assert.ok(horizontalOverflow <= 1, `mobile page overflows horizontally by ${horizontalOverflow}px`)

  await page.locator('header nav button[title="安装桌面端"]').click()
  const dialog = page.getByRole("dialog", { name: "安装势途 GEO 桌面端" })
  await dialog.waitFor()
  const box = await dialog.boundingBox()
  assert.ok(
    box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 391 && box.y + box.height <= 845,
    `mobile dialog is outside the viewport: ${JSON.stringify(box)}`,
  )
  await page.screenshot({ path: path.join(evidence,"shitu-desktop-download-mobile.png"), fullPage: false })
  await page.close()
}

try {
  await verifyDesktop()
  await verifyMobile()
  console.log("Desktop download entry UI verified on desktop and mobile viewports.")
} finally {
  try{await browser.close()}finally{await rm(profile,{recursive:true,force:true})}
}
