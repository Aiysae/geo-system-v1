import { NextRequest, NextResponse } from "next/server"
import { requireUserId } from "@/lib/with-credits"
import { isOperationAccessError } from "@/lib/team-access"
import { getWorkflow, updateWorkflow, publicWorkflowRun } from "@/lib/geo-workflow/service"
export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60
const headers={"Cache-Control":"private, no-store, max-age=0"}
type Context={params:Promise<{runId:string}>}
export async function GET(_request:NextRequest,context:Context) {
 const auth=await requireUserId();if(!auth.ok)return auth.response
 try{const {runId}=await context.params;const run=await getWorkflow(auth.userId,runId);return NextResponse.json(run?{run:publicWorkflowRun(run)}:{error:"工作流不存在"},{status:run?200:404,headers})}catch(error){return failure(error)}
}
export async function PATCH(request:NextRequest,context:Context) {
 const auth=await requireUserId();if(!auth.ok)return auth.response
 try{const {runId}=await context.params;const {action}=await request.json();return NextResponse.json({run:publicWorkflowRun(await updateWorkflow(auth.userId,runId,action))},{headers})}catch(error){return failure(error)}
}
function failure(error:unknown){return NextResponse.json({error:error instanceof Error?error.message:"工作流操作失败"},{status:isOperationAccessError(error)?403:400,headers})}
