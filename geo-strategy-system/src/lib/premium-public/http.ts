import "server-only"

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { NextResponse } from "next/server"
import { AgentApiError, readAgentJson } from "@/lib/agent/api"
import { createSessionCookieValue } from "@/lib/session-cookie"
import { PublicSiteError } from "./sites"

export const visitorCookie = "geo_public_visitor"
export const visitorLifetime = 60 * 60 * 24 * 7

function signature(siteId: string, value: string): string {
  // Domain-separated key: a public visitor token must never verify as an app login.
  return createHmac("sha256", createSessionCookieValue("premium-public-visitor-v1"))
    .update(siteId + ":" + value).digest("base64url")
}

export function createVisitor(siteId: string): string {
  const value = Math.floor(Date.now() / 1000) + "." + randomBytes(16).toString("hex")
  return value + "." + signature(siteId, value)
}

export function visitorActor(siteId: string, token?: string): string | null {
  const match = /^(\d{10})\.([a-f0-9]{32})\.([a-zA-Z0-9_-]{43})$/.exec(token || "")
  if (!match) return null
  const age = Math.floor(Date.now() / 1000) - Number(match[1])
  if (age < 0 || age >= visitorLifetime) return null
  const expected = signature(siteId, match[1] + "." + match[2])
  return timingSafeEqual(Buffer.from(match[3]), Buffer.from(expected)) ? `visitor:${siteId}:${match[2]}` : null
}

export function publicJson(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } })
}

export function assertNoQuery(request: Request) {
  if (new URL(request.url).search) throw new PublicSiteError(400, "请使用原始咨询地址。")
}

export async function readPublicJson(request: Request, maxBytes: number) {
  assertNoQuery(request)
  if (request.headers.get("sec-fetch-site") === "cross-site") throw new PublicSiteError(403, "请从本页面提交。")
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new PublicSiteError(415, "请使用 JSON 提交。")
  }
  try {
    return await readAgentJson(request, maxBytes)
  } catch (error) {
    if (error instanceof AgentApiError && error.status === 413) throw new PublicSiteError(413, "提交的内容过长。")
    throw new PublicSiteError(400, "提交的内容格式有误。")
  }
}

export function publicFailure(error: unknown) {
  if (error instanceof PublicSiteError) return publicJson({ error: error.message }, error.status)
  console.error("[premium-public] request failed", error instanceof Error ? error.name : "unknown")
  return publicJson({ error: "服务暂时繁忙，请稍后再试。" }, 503)
}
