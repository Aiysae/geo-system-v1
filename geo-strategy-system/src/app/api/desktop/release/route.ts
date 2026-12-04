import { NextResponse } from "next/server"
import { verifiedDesktopVersion } from "@/lib/desktop-public-release"

export const dynamic="force-dynamic"
export async function GET(){
  return NextResponse.json({version:await verifiedDesktopVersion()},{headers:{"Cache-Control":"private, no-store"}})
}
