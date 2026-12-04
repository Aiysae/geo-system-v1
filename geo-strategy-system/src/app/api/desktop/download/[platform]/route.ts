import { NextResponse } from "next/server"
import { getDesktopDownload } from "@/lib/desktop-downloads"

import { verifiedDesktopVersion } from "@/lib/desktop-public-release"

export const dynamic = "force-dynamic"
export const revalidate = 0

export async function GET(
  _request: Request,
  context: { params: Promise<{ platform: string }> },
) {
  const { platform } = await context.params
  const native=platform==="windows"||platform==="mac"
  const official=new URL(_request.url).searchParams.get("channel")==="stable"
  const version=official&&native?await verifiedDesktopVersion():undefined
  if(official&&native&&!version)return NextResponse.json({error:"未找到已核验的正式安装包，请返回桌面端页面。"}, {status:503})
  const download = getDesktopDownload(platform,version||undefined)
  if (!download) {
    return NextResponse.json({ error: "暂不支持该系统" }, { status: 404 })
  }

  return NextResponse.redirect(download.url, {
    status: 302,
    headers: {
      "Cache-Control": "no-store, max-age=0",
    },
  })
}
