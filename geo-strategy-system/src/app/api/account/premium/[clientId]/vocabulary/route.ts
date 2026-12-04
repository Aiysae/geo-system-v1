import { mediaOwnerScope, mediaFailure } from "@/lib/premium-media/http"
import { readBrandKeywords, addBrandKeywords } from "@/lib/premium-insights/store"
import { INPUT_LIMIT, exportKeywords } from "@/lib/premium-insights/vocabulary"
import { AgentApiError, readAgentJson } from "@/lib/agent/api"

export const runtime = "nodejs"
type Context = { params: Promise<{ clientId: string }> }
const headers = { "Cache-Control": "private, no-store" }

export async function GET(req: Request, { params }: Context) {
  try {
    const rows = await readBrandKeywords(await mediaOwnerScope((await params).clientId))
    if (new URL(req.url).searchParams.get("export") === "csv") return new Response(exportKeywords(rows), {
      headers: { ...headers, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="brand-keywords.csv"' },
    })
    return Response.json({ entries: rows }, { headers })
  } catch (error) { return mediaFailure(error) }
}

export async function POST(req: Request, { params }: Context) {
  try {
    const scope = await mediaOwnerScope((await params).clientId)
    if (!req.headers.get("content-type")?.startsWith("application/json")) return Response.json({ error: "请提交 JSON 文件内容" }, { status: 415 })
    const body = await readAgentJson(req, INPUT_LIMIT * 2)
    if (typeof body?.text !== "string" || Buffer.byteLength(body.text) > INPUT_LIMIT) return Response.json({error: "需要 2 MB 以内的文本"}, {status: 400})
    return Response.json(await addBrandKeywords(scope, body.text), { headers })
  } catch (error) {
    if (error instanceof AgentApiError) return Response.json({error:"资料过大或格式有误，请拆分后重试"}, {status:error.status,headers})
    if (error instanceof SyntaxError) return Response.json({error:"文件内容格式有误"}, {status:400,headers})
    return mediaFailure(error)
  }
}
