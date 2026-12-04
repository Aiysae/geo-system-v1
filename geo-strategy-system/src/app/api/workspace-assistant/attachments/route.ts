import { NextRequest, NextResponse } from "next/server"
import { requireUserId } from "@/lib/with-credits"
import { isKnowledgeImportAccessError } from "@/lib/knowledge-import/access"
import { ASSISTANT_UPLOAD_MAX_TOTAL_BYTES } from "@/lib/workspace-assistant/attachment-limits"
import { isOperationAccessError } from "@/lib/team-access"
import { filePurpose } from "@/lib/workspace-assistant/file-purpose"
import { saveBusinessAttachment, type OfficePart } from "@/lib/workspace-assistant/business-attachments"
import { assistantScope, assistantThreadId } from "@/lib/workspace-assistant/access"
import { stageAssistantFiles } from "@/lib/workspace-assistant/intake"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 300
const headers = { "Cache-Control": "private, no-store" }

export async function POST(request: NextRequest) {
  const auth = await requireUserId()
  if (!auth.ok) return auth.response
  if (request.headers.get("sec-fetch-site") === "cross-site") return NextResponse.json({error:"请从当前工作台上传文件。"}, {status:403,headers})
  if (Number(request.headers.get("content-length")) > ASSISTANT_UPLOAD_MAX_TOTAL_BYTES + 2 * 1024 * 1024)
    return NextResponse.json({ error: "单次资料总大小不能超过 30MB，请分批上传。" }, { status: 413, headers })
  try {
    const form = await request.formData()
    const threadId = assistantThreadId.parse(form.get("threadId") ?? undefined)
    const scope = await assistantScope(auth.userId, String(form.get("clientId") || ""), String(form.get("teamId") || "") || undefined, false, threadId)
    if (scope.readScope?.startsWith("client-portal:")) return NextResponse.json({ error: "该客户账号没有工作台上传权限。" }, { status: 403, headers })
    const files = form.getAll("files").filter((entry): entry is File => entry instanceof File)
    const requestId = String(form.get("requestId") || "")
    const instruction = String(form.get("message") || "")
    const partsRaw = form.get("officeParts")
    const parts: OfficePart[] = partsRaw ? JSON.parse(String(partsRaw)) : []
    if (!Array.isArray(parts) || parts.some(p => !p || typeof p.name !== "string" || typeof p.type !== "string")) throw new Error("办公文件标识格式有误。")
    const purpose = instruction ? filePurpose(instruction,parts.length ? parts : files) : "knowledge"
    const attachment = purpose === "knowledge" ? await stageAssistantFiles(scope,requestId,files)
      : await saveBusinessAttachment(scope,requestId,instruction,purpose,files,parts)
    return NextResponse.json({ attachment }, { headers })
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "上传资料失败" }, { status: isKnowledgeImportAccessError(error) || isOperationAccessError(error) ? 403 : 400, headers })
  }
}
