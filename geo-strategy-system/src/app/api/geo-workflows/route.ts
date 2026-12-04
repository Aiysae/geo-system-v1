import { NextRequest, NextResponse } from "next/server"
import { requireUserId } from "@/lib/with-credits"
import { isOperationAccessError } from "@/lib/team-access"
import { createWorkflow, listWorkflows, previewWorkflow, publicWorkflowRun } from "@/lib/geo-workflow/service"
import type { GeoWorkflowInput } from "@/lib/geo-workflow/types"
export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60
const headers = {"Cache-Control":"private, no-store, max-age=0"}
export async function GET(request:NextRequest) {
 const auth=await requireUserId();if(!auth.ok)return auth.response
 try {
   const clientId=request.nextUrl.searchParams.get("clientId") || "",teamId=request.nextUrl.searchParams.get("teamId") || undefined
   if(!clientId)return NextResponse.json({error:"请选择客户"},{status:400,headers})
   return NextResponse.json({runs:(await listWorkflows(auth.userId,clientId,teamId)).map(publicWorkflowRun)},{headers})
 }catch(error){return failure(error)}
}
export async function POST(request:NextRequest) {
 const auth=await requireUserId();if(!auth.ok)return auth.response
 try {
   const raw=await request.text();if(Buffer.byteLength(raw)>1024*1024)return NextResponse.json({error:"工作流配置超过大小限制"},{status:413,headers})
   const input=JSON.parse(raw) as GeoWorkflowInput
   if(input.dryRun)return NextResponse.json({preview:await previewWorkflow(auth.userId,input)},{headers})
   const result=await createWorkflow(auth.userId,input)
   return NextResponse.json({...result,run:publicWorkflowRun(result.run)},{status:result.reused?200:202,headers})
 }catch(error){return failure(error)}
}
function failure(error:unknown) {
 return NextResponse.json({error:error instanceof Error?error.message:"工作流请求失败"},{status:isOperationAccessError(error)?403:400,headers})
}
