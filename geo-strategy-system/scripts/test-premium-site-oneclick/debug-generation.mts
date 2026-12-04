import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"

const root = path.resolve(process.cwd(), "..")
const privateDir = process.env.LIVE_SITE_PRIVATE_DIR!
assert.equal(process.cwd(), path.join(root, "app"))
assert.equal(privateDir, path.join(root, "private"))
assert.equal(new URL(process.env.DATABASE_URL!).hostname, "127.0.0.1")
assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/geo_site_oneclick_live")
assert.equal(new URL(process.env.REDIS_URL!).hostname, "127.0.0.1")
assert.ok(!existsSync(".env.local"))
assert.ok(process.argv.slice(2).every(argument => argument === "--replay"))
const replay = process.argv.includes("--replay")
const baseline = JSON.parse(readFileSync(path.join(privateDir, "baseline.json"), "utf8"))
assert.equal(baseline.mode, "LOCAL-REAL-MODEL-DEMO")
assert.equal(baseline.brand.id, "mingkang-oneclick-local")
const scope = { ownerUserId: String(baseline.ownerUserId), clientId: "mingkang-oneclick-local" }
const outputFile = path.join(privateDir, "model-output.json")
const diagnosticFile = path.join(privateDir, "model-diagnostic.json")

function savePrivate(file: string, content: string) {
  writeFileSync(file, content, { mode: 0o600 })
  chmodSync(file, 0o600)
}
function diagnostic(error: unknown) {
  const message = error instanceof Error ? error.message : error === null ? null : "Unknown generation error"
  savePrivate(diagnosticFile, JSON.stringify({ error: message }, null, 2) + "\n")
}

try {
  // These imports read only this loopback fixture's scope; replay never calls the provider.
  const builderModule = await import("../../src/lib/premium-site/builder") as typeof import("../../src/lib/premium-site/builder") & { default?: typeof import("../../src/lib/premium-site/builder") }
  const { getBuilderView, generateSiteDraft } = builderModule.default ?? builderModule
  const generationModule = await import("../../src/lib/premium-site/builder-generation") as typeof import("../../src/lib/premium-site/builder-generation") & { default?: typeof import("../../src/lib/premium-site/builder-generation") }
  const { generateBuilderContent, parseGeneratedSite } = generationModule.default ?? generationModule
  const before = await getBuilderView(scope)
  const requestId = randomUUID()
  const saved = replay ? readFileSync(outputFile, "utf8") : null
  // Matches the optional modules selected in this local fixture's browser journey.
  const result = await generateSiteDraft(scope, { action: "builderGenerate", requestId,
    version: before.draft?.version ?? 0, brief: "",
    features: { cities: true, chat: true, news: true, newsAdmin: true, thirdParty: true },
  }, async input => {
    let raw: unknown
    try {
      raw = replay ? saved : await generateBuilderContent(input)
      if (!replay) savePrivate(outputFile, typeof raw === "string" ? raw : JSON.stringify(raw, null, 2))
    } catch (error) {
      diagnostic(error)
      throw error
    }
    try {
      parseGeneratedSite(raw, input.options, input.field, input.layout)
      diagnostic(null)
    } catch (error) {
      diagnostic(error)
    }
    return raw
  })
  const job = result.jobs.find(item => item.requestId === requestId)
  assert.ok(job, "The local generation request has no receipt")
  console.log(JSON.stringify({ mode: replay ? "replay" : "capture", status: job.status,
    receipt: job.receipt.status, credits: job.credits, draftVersion: result.draft?.version ?? null }))
  process.exit(0)
} catch (error) {
  diagnostic(error)
  console.error("Local generation diagnostic stopped; inspect private/model-diagnostic.json.")
  process.exit(1)
}
