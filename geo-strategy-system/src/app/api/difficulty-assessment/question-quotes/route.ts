import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { requireUserId } from "@/lib/with-credits"
import { isOperationAccessError, requireOperationAccess } from "@/lib/team-access"
import { priceBasis } from "@/lib/difficulty/quote-presentation"
import { customerBriefHtml, customerPriceCsv } from "@/lib/difficulty/quote-brief-html"
import { draftSchema, actualSchema } from "@/lib/difficulty/question-quote"
import {
  checkQuote,
  internalAccess,
  priceQuote,
  customerDisplay,
  releaseQuote,
  QuoteError,
  readVersion,
  seedQuote,
  lastActual,
  recordActual,
} from "@/lib/difficulty/question-quote-service"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
const headers = { "Cache-Control": "private, no-store" }
const json = (o: unknown, status = 200) => NextResponse.json(o, { status, headers })
const pricing = z
  .object({
    action: z.enum(["preview", "save"]),
    clientId: z.string().min(1).max(160),
    expected: z.number().int().min(0),
    draft: draftSchema,
  })
  .strict()
const costs = z
  .object({
    action: z.literal("actual"),
    clientId: z.string().min(1).max(160),
    version: z.number().int().positive(),
    expected: z.number().int().min(0),
    actual: actualSchema,
  })
  .strict()
const sharing = z
  .object({
    action: z.literal("release"),
    clientId: z.string().min(1).max(160),
    version: z.number().int().min(0),
    basis: z.enum(["solo", "bundle"]),
  })
  .strict()
const input = z.union([pricing, costs, sharing])
function failure(e: unknown) {
  if (e instanceof QuoteError) return json({ error: e.message }, e.status)
  if (isOperationAccessError(e)) return json({ error: "没有此客户或模块的访问权限" }, 403)
  if (e instanceof z.ZodError) return json({ error: e.issues[0]?.message || "输入有误" }, 400)
  if (e instanceof SyntaxError) return json({ error: "请求不是有效的 JSON" }, 400)
  console.error("[question-quotes]", e instanceof Error ? e.name : "error")
  return json({ error: "逐题报价暂时不可用，请稍后重试。" }, 500)
}
export async function GET(req: NextRequest) {
  try {
    const user = await requireUserId()
    if (!user.ok) return user.response
    const q = req.nextUrl.searchParams,
      id = q.get("clientId") || "",
      op = q.get("action") || "open"
    if (!id || id.length > 160 || !["open", "version", "export", "check", "actual", "display"].includes(op))
      return json({ error: "客户或操作无效" }, 400)
    const a = await requireOperationAccess({
      userId: user.userId,
      clientId: id,
      // This document is released to an existing client panel. All private quotation APIs keep their difficulty permission gates.
      module: op === "display" ? "client" : "difficulty",
      action: op === "export" ? "export" : "view",
    })
    if (op === "display") return json(await customerDisplay(a))
    internalAccess(a)
    if (op === "open") return json(await seedQuote(a))
    const rev = Number(q.get("version"))
    if (!Number.isSafeInteger(rev) || rev < 1) return json({ error: "版本无效" }, 400)
    const snap = await readVersion(a, rev)
    if (!snap) return json({ error: "本客户无此报价版本" }, 404)
    if (op === "actual") return json({ receipt: await lastActual(a, snap, q.get("rowId") || "") })
    if (op === "export" && q.get("format") === "brief") {
      const disposition = q.get("download") === "1" ? "attachment" : "inline"
      return new NextResponse(customerBriefHtml(snap, undefined, priceBasis(q.get("basis"))), {
        headers: {
          ...headers,
          "Content-Type": "text/html; charset=utf-8",
          "Content-Disposition": disposition + '; filename="GEO-proposal-v' + rev + '.html"',
          "Content-Security-Policy":
            "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
        },
      })
    }
    if (op === "export")
      return new NextResponse(customerPriceCsv(snap, priceBasis(q.get("basis"))), {
        headers: {
          ...headers,
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="GEO-quote-v' + rev + '.csv"',
        },
      })
    return json(op === "check" ? await checkQuote(a, snap) : snap)
  } catch (e) {
    return failure(e)
  }
}
export async function POST(req: NextRequest) {
  try {
    const user = await requireUserId()
    if (!user.ok) return user.response
    if (Number(req.headers.get("content-length")) > 450000) return json({ error: "请求过大" }, 413)
    const raw = await req.text()
    if (raw.length > 450000) return json({ error: "请求过大" }, 413)
    const body = input.parse(JSON.parse(raw))
    const a = await requireOperationAccess({
      userId: user.userId,
      clientId: body.clientId,
      module: "difficulty",
      action: body.action === "actual" ? "edit" : "execute",
    })
    internalAccess(a)
    if (body.action === "release") return json(await releaseQuote(a, body.version, body.basis))
    if (body.action === "actual") {
      const snap = await readVersion(a, body.version)
      if (!snap) return json({ error: "找不到报价版本" }, 404)
      return json(await recordActual(a, snap, body.expected, body.actual))
    }
    return json(await priceQuote(a, body.draft, body.expected, body.action === "save"))
  } catch (e) {
    return failure(e)
  }
}
