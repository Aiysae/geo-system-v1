import assert from "node:assert/strict"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
type LoadFunction = (request: string, parent: unknown, isMain: boolean) => unknown
const Module = require("node:module") as { _load: LoadFunction }
const originalLoad = Module._load
const memory = new Map<string, unknown>()
const actions: string[] = []
let allowCustom = true
let assertions = 0

function ok(value: unknown, message: string): void {
  assert.ok(value, message)
  assertions += 1
}
function equal(actual: unknown, expected: unknown, message: string): void {
  assert.strictEqual(actual, expected, message)
  assertions += 1
}
function deep(actual: unknown, expected: unknown, message: string): void {
  assert.deepStrictEqual(actual, expected, message)
  assertions += 1
}

const mocks: Record<string, unknown> = {
  "server-only": {},
  "@/lib/kv": {
    kv: {
      get: async (key: string) => memory.get(key) ?? null,
      set: async (key: string, value: unknown) => {
        memory.set(key, value)
        return "OK"
      },
    },
  },
  "@/lib/report-access": {
    getReportBrandingAccess: async () => ({ canUseCustomBranding: allowCustom }),
  },
  "@/lib/with-credits": {
    requireUserId: async () => ({ ok: true, userId: "route-user" }),
  },
  "@/lib/team-access": {
    requireOperationAccess: async (input: { action: string }) => {
      actions.push(input.action)
      return { billingUserId: "billing-user" }
    },
    isOperationAccessError: () => false,
  },
}

Module._load = function (this: unknown, request: string, parent: unknown, isMain: boolean): unknown {
  if (Object.prototype.hasOwnProperty.call(mocks, request)) return mocks[request]
  return originalLoad.call(this, request, parent, isMain)
}

type JsonBody = {
  error?: string
  code?: string
  branding?: {
    mode: string
    companyName: string
    website?: string
    logoDataUrl?: string
  }
  access?: { canUseCustomBranding?: boolean }
}

try {
  const store = require("../src/lib/reports/report-branding-store.ts") as typeof import("../src/lib/reports/report-branding-store")
  const { DEFAULT_REPORT_BRANDING } = require("../src/lib/report-branding.ts") as typeof import("../src/lib/report-branding")
  const { GET, PUT } = require("../src/app/api/reports/branding/route.ts") as typeof import("../src/app/api/reports/branding/route")
  const { NextRequest } = require("next/server") as typeof import("next/server")

  const saved = await store.saveReportBranding("user-a", {
    mode: "custom",
    companyName: "  存储契约公司  ",
    website: "example.com",
  })
  deep(saved, { mode: "custom", companyName: "存储契约公司", website: "https://example.com/", logoDataUrl: undefined }, "save returns validated branding")
  const persisted = memory.get("geo:report-branding:user-a") as { updatedAt?: string }
  ok(typeof persisted.updatedAt === "string" && persisted.updatedAt.length > 0, "save adds updatedAt only to storage")
  deep(await store.getReportBranding("user-a"), saved, "stored branding round-trips")
  deep(await store.getReportBranding("missing-user"), DEFAULT_REPORT_BRANDING, "missing user gets defaults")
  memory.set("geo:report-branding:corrupt-user", { mode: "custom", companyName: "" })
  deep(await store.getReportBranding("corrupt-user"), DEFAULT_REPORT_BRANDING, "corrupt stored branding falls back")
  await assert.rejects(() => store.saveReportBranding("bad-user", { mode: "custom", companyName: "" }), store.ReportBrandingValidationError)
  assertions += 1

  const getMissing = await GET(new NextRequest("http://test.local/api/reports/branding"))
  equal(getMissing.status, 400, "GET requires clientId")
  equal(getMissing.headers.get("cache-control"), "no-store, no-cache, must-revalidate, max-age=0", "GET is no-store")

  function put(body: unknown, headers: Record<string, string> = {}): InstanceType<typeof NextRequest> {
    return new NextRequest("http://test.local/api/reports/branding", {
      method: "PUT",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    })
  }

  const tooLarge = await PUT(put({}, { "content-length": String(900 * 1024 + 1) }))
  equal(tooLarge.status, 413, "PUT enforces payload limit")

  const invalid = await PUT(put({ clientId: "client-1", branding: { mode: "custom", companyName: "接口公司", website: "javascript:alert(1)" } }))
  const invalidBody = await invalid.json() as JsonBody
  equal(invalid.status, 400, "validation maps to HTTP 400")
  equal(invalidBody.error, "公司官网格式不正确，请填写可访问的网址", "validation message crosses route unchanged")

  allowCustom = false
  const forbidden = await PUT(put({ clientId: "client-1", branding: { mode: "custom", companyName: "接口公司", website: "example.com" } }))
  const forbiddenBody = await forbidden.json() as JsonBody
  equal(forbidden.status, 403, "custom branding requires entitlement")
  equal(forbiddenBody.code, "VIP_REQUIRED", "permission code is preserved")

  allowCustom = true
  const accepted = await PUT(put({ clientId: "client-1", branding: { mode: "custom", companyName: "  接口公司  ", website: "example.com" } }))
  const acceptedBody = await accepted.json() as JsonBody
  equal(accepted.status, 200, "valid custom branding succeeds")
  deep(acceptedBody.branding, { mode: "custom", companyName: "接口公司", website: "https://example.com/" }, "route returns normalized branding; JSON omits undefined logoDataUrl")
  equal(accepted.headers.get("cache-control"), "no-store, no-cache, must-revalidate, max-age=0", "PUT is no-store")

  const readback = await GET(new NextRequest("http://test.local/api/reports/branding?clientId=client-1"))
  const readbackBody = await readback.json() as JsonBody
  equal(readback.status, 200, "GET reads saved branding")
  deep(readbackBody.branding, acceptedBody.branding, "GET and PUT share the same contract")
  equal(readbackBody.access?.canUseCustomBranding, true, "access contract is preserved")
  ok(actions.includes("edit") && actions.includes("view"), "route keeps edit/view operation checks")

  console.log(JSON.stringify({ result: "PASS", assertions, covers: ["kv-save-read-fallback", "updatedAt-boundary", "GET-PUT-validation", "payload-limit", "permission-code", "no-store", "operation-view-edit"] }, null, 2))
} finally {
  Module._load = originalLoad
}
