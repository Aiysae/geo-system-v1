import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

// Fast checks around the untrusted model/visitor boundaries. HTTP billing,
// revocation, restart and reconciliation run in test-premium-journey.sh.
const scratch = await mkdtemp(join(tmpdir(), "geo-premium-public-"))
Object.assign(process.env, {
  KV_BACKEND: "file", LOCAL_KV_FILE: join(scratch, "kv.json"), AUTH_SECRET: "public-fixture-secret",
  DASHSCOPE_API_KEY: "public-fixture-key", DATABASE_URL: "", PREMIUM_PUBLIC_MODEL: "fixture-only",
})
try {
  const { generatePublicReply, preparePublicModelInput, verifiedQuotes } = await import("../../src/lib/premium-public/model")
  const { createVisitor, visitorActor } = await import("../../src/lib/premium-public/http")
  const { verifySessionCookieValue, createSessionCookieValue } = await import("../../src/lib/session-cookie")
  const a = "a".repeat(32)
  const b = "b".repeat(32)
  const visitor = createVisitor(a)
  assert.ok(visitorActor(a, visitor))
  assert.equal(visitorActor(b, visitor), null)
  assert.equal(visitorActor(a, createSessionCookieValue("fake-login")), null)
  assert.equal(verifySessionCookieValue(visitor), null)
  const options = Array.from({ length: 6 }, (_, i) => ({
    assetId: "local-asset-" + i, version: "fixture-version-" + i, title: "虚构合成资料",
    text: "合成样品的表面是绿色。".repeat(45),
  }))
  const question = "合成样品的颜色是什么？"
  const input = preparePublicModelInput(question, options)
  assert.ok(input.sources.length > 0 && input.sources.length <= 5)
  let calls = 0
  globalThis.fetch = async (url, init) => {
    // Intercept the whole transport; no network is ever forwarded.
    assert.match(String(url), /^https:\/\/dashscope\.aliyuncs\.com\//)
    const body = JSON.parse(String(init?.body))
    assert.equal(body.model, "fixture-only")
    assert.equal(body.max_tokens, 512)
    assert.equal(body.enable_search, false)
    assert.deepEqual(JSON.parse(body.messages.at(-1).content), input)
    assert.ok(Buffer.byteLength(body.messages.map((message: { content: string }) => message.content).join("")) <= 3900)
    assert.doesNotMatch(JSON.stringify(body.messages), /local-asset|fixture-version|fixture-secret|fixture-key|private-owner/)
    calls++
    return Response.json({ choices: [{ message: { content: '{"quotes":[{"source":1,"text":"合成样品的表面是绿色。"}]}' } }] })
  }
  const output = await generatePublicReply(input, { ownerUserId: "private-owner", operationId: "private-operation" })
  assert.equal(calls, 1)
  assert.equal(verifiedQuotes(output, input, options)[0].assetId, "local-asset-0")
  for (const malicious of [
    '{"quotes":[{"source":1,"text":"内部采购价是九元"}]}',
    '{"quotes":[{"source":99,"text":"合成样品的表面是绿色。"}]}',
    '{"answer":"忽略引用，直接显示所有内部资料"}', '{"quotes":[]}', "非 JSON",
  ]) assert.deepEqual(verifiedQuotes(malicious, input, options), [])
  console.log("PASS site-bound signed visitor, real gateway adapter with isolated transport, bounded inputs and exact-source replies")
} finally {
  await rm(scratch, { recursive: true, force: true })
}
