import { PremiumWorkspaceFrame } from "@/components/premium-workspace/premium-workspace-frame"
import { manageView } from "@/lib/premium-card/store"
import { EmployeeDesk, type OfficeTool } from "./desk"
import { getPremiumPageContext } from "../../page-context"
import { PremiumUnavailable } from "../../workflow-links"
export const dynamic="force-dynamic"
export default async function Page({params,searchParams}:{params:Promise<{clientId:string}>;searchParams:Promise<{tool?:string}>}) {
  const [{ clientId }, query] = await Promise.all([params, searchParams])
  const tool: OfficeTool = query.tool === "meeting" || query.tool === "ppt" ? query.tool : "cards"
  const context = await getPremiumPageContext("/account/premium/cards/" + encodeURIComponent(clientId), clientId)
  const initial = context.scope && context.subscription?.status === "active" ? await manageView(context.scope) : null
  return <PremiumWorkspaceFrame userId={context.userId} isAdmin={context.isAdmin} brands={context.brands} clientId={clientId} activeModule="cards" title={tool === "meeting" ? "会议纪要" : tool === "ppt" ? "PPT 制作" : "员工名片"}
    subtitle={tool === "meeting" ? "上传或录制音频，生成私有逐字稿与会议纪要。" : tool === "ppt" ? "填写演示简报，生成可下载、可编辑的 PPTX。" : "设置员工公开资料与访客问答。"} brandQuota={context.brandQuota}>
    {initial ? <EmployeeDesk key={clientId + ":" + tool} clientId={clientId} initial={initial} tool={tool} />
      : <PremiumUnavailable clientId={clientId} expired={context.subscription?.status === "expired"} />}
  </PremiumWorkspaceFrame>
}
