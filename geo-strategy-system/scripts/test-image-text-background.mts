import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import sharp from "sharp"
import QRCode from "qrcode"
import type * as BackgroundModule from "../src/lib/image-text/background"
import type * as ImageModule from "../src/lib/video-production/images"
import type * as AssetsModule from "../src/lib/article-media/assets"
import type * as PromptsModule from "../src/lib/video-production/prompts"

const require = createRequire(import.meta.url)
const temporary = await mkdtemp(path.join(os.tmpdir(), "geo-image-text-background-"))
Object.assign(process.env, { KV_BACKEND: "file", LOCAL_KV_FILE: path.join(temporary, "kv.json"),
  ARTICLE_MEDIA_STORE: "kv", ARTICLE_MEDIA_ASSETS_DIR: path.join(temporary, "assets"), DASHSCOPE_API_KEY: "fixture-only" })
const { assertImageTextBackground, imageTextBackgroundPrompt } = require("../src/lib/image-text/background.ts") as typeof BackgroundModule
const { generateVideoImage } = require("../src/lib/video-production/images.ts") as typeof ImageModule
const { createArticleMediaAsset } = require("../src/lib/article-media/assets.ts") as typeof AssetsModule
const { VIDEO_IMAGE_NEGATIVE } = require("../src/lib/video-production/prompts.ts") as typeof PromptsModule

const originalFetch = globalThis.fetch
const rejected = /疑似二维码图案.*积分将退回/
const svg = (content: string) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1440">${content}</svg>`)).png().toBuffer()
const canvas = await svg('<rect width="1080" height="1440" fill="#a9beca"/>')
const putQr = (input: Buffer, left: number, top: number) => sharp(canvas).composite([{ input, left, top }]).png().toBuffer()
try {
  const realQr = await readFile(new URL("./fixtures/image-text/ai-background-with-qr.jpg", import.meta.url))
  await assert.rejects(() => assertImageTextBackground(realQr), rejected, "real AI-drawn unreadable QR must be rejected")
  const qr = await QRCode.toBuffer("https://fixture.invalid/image-text", { width: 220, margin: 4 })
  for (const [label, candidate] of [
    ["top-left", await putQr(qr, 16, 16)],
    ["center", await putQr(qr, 430, 610)],
    ["bottom-right", await putQr(qr, 844, 1204)],
    ["rotated", await putQr(await sharp(qr).rotate(30, { background: "#fff" }).png().toBuffer(), 300, 650)],
    ["inverted", await putQr(await sharp(qr).negate({ alpha: false }).png().toBuffer(), 400, 500)],
    ["damaged-data", await putQr(await sharp(qr).composite([{ input: await sharp({ create: { width: 80, height: 90, channels: 3, background: "#888" } }).png().toBuffer(), left: 74, top: 70 }]).png().toBuffer(), 430, 610)],
  ] as const) {
    await assert.rejects(() => assertImageTextBackground(candidate), rejected, label)
  }

  const grid = await svg('<defs><pattern id="p" width="40" height="40" patternUnits="userSpaceOnUse"><rect width="40" height="40" fill="#fff"/><path d="M40 0H0V40" fill="none" stroke="#222" stroke-width="3"/></pattern></defs><rect width="1080" height="1440" fill="url(#p)"/>')
  const checkerboard = await svg('<defs><pattern id="p" width="48" height="48" patternUnits="userSpaceOnUse"><rect width="48" height="48" fill="#fff"/><path d="M0 0H24V24H0ZM24 24H48V48H24Z" fill="#222"/></pattern></defs><rect width="1080" height="1440" fill="url(#p)"/>')
  const motif = (x: number, y: number) => `<g transform="translate(${x} ${y})"><rect width="70" height="70" fill="#000"/><rect x="10" y="10" width="50" height="50" fill="#fff"/><rect x="20" y="20" width="30" height="30" fill="#000"/></g>`
  const collinearMotifs = await svg('<rect width="1080" height="1440" fill="#fff"/>' + [100, 400, 700].map(x => motif(x, 300)).join(""))
  for (const [label, candidate] of [["plain", canvas], ["grid", grid], ["checkerboard", checkerboard], ["collinear-square-motifs", collinearMotifs]] as const) {
    await assert.doesNotReject(() => assertImageTextBackground(candidate), label)
  }
  for (const filename of process.argv.slice(2)) {
    await assertImageTextBackground(await readFile(filename))
    console.log("PASS clean reference", filename)
  }
  await assert.rejects(() => assertImageTextBackground(Buffer.from("invalid image")), /检查未完成.*积分将退回/)

  let output: Buffer = realQr
  const requests: Array<{ input: { messages: Array<{ content: Array<{ text: string }> }> }; parameters: { size: string; prompt_extend: boolean } }> = []
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    if (url.hostname === "image.fixture.invalid") return new Response(new Uint8Array(output))
    assert.equal(url.hostname, "dashscope.aliyuncs.com", "no real requests in this fixture")
    assert.equal(request.headers.get("authorization"), "Bearer fixture-only")
    requests.push(await request.json())
    return Response.json({ output: { choices: [{ message: { content: [{ image: "https://image.fixture.invalid/generated.png" }] } }] } })
  }
  const input = { prompt: imageTextBackgroundPrompt("现代建筑室内空间"), model: "z-image-turbo" as const,
    ownerUserId: "fixture", clientId: "fixture", itemId: "fixture", name: "background", size: "1080*1440" as const,
    promptSuffix: "", validateImage: assertImageTextBackground }
  const blocked = await generateVideoImage(input)
  assert.equal(blocked.status, "failed")
  assert.match(blocked.error!, rejected)
  assert.equal(blocked.assetId, undefined)
  assert.equal(requests.length, 1, "quality rejection must not regenerate or make a second paid call")
  assert.deepEqual(await readdir(path.join(temporary, "assets")).catch(() => []), [], "rejected image must not enter media storage")
  assert.equal(requests[0].parameters.size, "1080*1440")
  assert.equal(requests[0].parameters.prompt_extend, false)
  assert.equal(requests[0].input.messages[0].content[0].text, input.prompt)

  output = canvas
  assert.equal((await generateVideoImage(input)).status, "succeeded", "clean AI background is saved")
  output = realQr
  const video = await generateVideoImage({ prompt: "视频场景", model: input.model, ownerUserId: "video-fixture", clientId: "fixture", itemId: "fixture", name: "video" })
  assert.equal(video.status, "succeeded", "video callers retain their existing behavior")
  assert.equal(requests[2].parameters.size, "1080*1920")
  assert.equal(requests[2].input.messages[0].content[0].text, `视频场景。${VIDEO_IMAGE_NEGATIVE}`)
  const uploaded = await createArticleMediaAsset({ ownerUserId: "upload-fixture", clientId: "fixture", originalName: "user-qr.jpg", buffer: realQr })
  assert.ok(uploaded.id, "user-supplied QR assets remain allowed")
  console.log("PASS AI background: real unreadable QR + 6 QR variants rejected; plain/grid/checkerboard/collinear motifs allowed; invalid bytes fail; before-store rejection makes one request; clean/video/manual upload behavior preserved")
} finally {
  globalThis.fetch = originalFetch
  await rm(temporary, { recursive: true, force: true })
}
