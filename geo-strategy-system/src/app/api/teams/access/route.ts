import { NextRequest, NextResponse } from "next/server"
import { getTeamWorkspaceAccess } from "@/lib/team-workspace-access"
import { requireUserId } from "@/lib/with-credits"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(request: NextRequest) {
  const auth = await requireUserId()
  if (!auth.ok) return auth.response
  const teamId = String(request.nextUrl.searchParams.get("teamId") || "").trim()
  const clientId = String(request.nextUrl.searchParams.get("clientId") || "").trim()
  if (!teamId || !clientId) {
    return noStore(NextResponse.json({ error: "团队和客户参数不完整" }, { status: 400 }))
  }
  try {
    const access = await getTeamWorkspaceAccess(auth.userId, teamId, clientId)
    return noStore(NextResponse.json({ access }))
  } catch (error) {
    return noStore(NextResponse.json({
      error: error instanceof Error ? error.message : "团队工作区权限读取失败",
    }, { status: 403 }))
  }
}

function noStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "private, no-store, max-age=0")
  return response
}
