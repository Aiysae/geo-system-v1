import { NextResponse } from "next/server"
import { verifiedDesktopFeedAsset } from "@/lib/desktop-public-release"

export const dynamic="force-dynamic"
export async function GET(_req:Request,{params}:{params:Promise<{name:string}>}){
  const {name}=await params
  const url=await verifiedDesktopFeedAsset(name)
  const headers={"Cache-Control":"no-store, max-age=0"}
  return url ? NextResponse.redirect(url,{status:302,headers}) : new NextResponse(null,{status:404,headers})
}
