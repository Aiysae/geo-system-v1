import { NextRequest, NextResponse } from "next/server"
import { z } from "zod/v4"
import { requireUserId } from "@/lib/with-credits"
import { hitRateLimit } from "@/lib/rate-limit"
import { isOperationAccessError } from "@/lib/team-access"
import { assistantScope, assistantThreadId } from "@/lib/workspace-assistant/access"
import { directoryScope } from "@/lib/workspace-assistant/client-directory"
import { readAssistant, sendAssistantMessage } from "@/lib/workspace-assistant/service"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
const headers = { "Cache-Control": "private, no-store" }
const context = z.object({ clientId: z.string().trim().max(160).default(""), teamId: z.string().trim().min(1).max(160).optional(), threadId: assistantThreadId })
const turn = context.extend({
  message: z.string().trim().min(1).max(92500),
  attachmentId: z.string().min(1).max(160).optional(),
  requestId: z.string().regex(/^[A-Za-z0-9_-]{16,120}$/),
  replyTo: z.string().max(120).optional(),
})
async function requestScope(userId: string, { clientId, teamId, threadId }: z.infer<typeof context>) {
  return clientId ? assistantScope(userId, clientId, teamId, false, threadId)
    : { ...await directoryScope(userId, teamId), threadId }
}

function failed(error: unknown) {
  return NextResponse.json({ error: error instanceof Error ? error.message : "助手暂时未响应" }, { status: isOperationAccessError(error) ? 403 : 400, headers })
}
export async function GET(request: NextRequest) {
  const auth = await requireUserId()
  if (!auth.ok) return auth.response
  try {
    const scope = await requestScope(auth.userId, context.parse(Object.fromEntries(request.nextUrl.searchParams)))
    return NextResponse.json({ conversation: await readAssistant(scope) }, { headers })
  } catch (error) { return failed(error) }
}
export async function POST(request: NextRequest) {
  const auth = await requireUserId()
  if (!auth.ok) return auth.response
  try {
    const body = turn.safeParse(await request.json())
    if (!body.success) return NextResponse.json({ error: "请填写有效的指令或粘贴资料。" }, { status: 400, headers })
    const { message, requestId, replyTo, attachmentId } = body.data
    const scope = await requestScope(auth.userId, body.data)
    if (!(await hitRateLimit("workspace-assistant", auth.userId, 40, 60)).ok) {
      return NextResponse.json({ error: "消息发送较快，请稍后再试。" }, { status: 429, headers })
    }
    return NextResponse.json({ conversation: await sendAssistantMessage(scope, message, requestId, replyTo, attachmentId) }, { headers })
  } catch (error) { return failed(error) }
}
