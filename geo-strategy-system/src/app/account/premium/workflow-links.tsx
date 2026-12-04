import Link from "next/link"
import { ModuleIcon } from "@/components/ui/module-icon"
import { buildWorkspaceResultUrl } from "@/lib/workspace-navigation"

// Kept for existing page imports; cross-module navigation now lives in the sidebar.
export const PremiumWorkflowLinks: (props: {
  clientId: string
  current: "brand" | "media" | "site" | "quota"
}) => null = () => null

export function PremiumUnavailable({ clientId, teamId, expired = false }: { clientId?: string; teamId?: string; expired?: boolean }) {
  return <section className="geo-panel p-5">
    <h2 className="geo-panel-title flex items-center gap-2"><ModuleIcon module={clientId ? "quota" : "brand"} className="h-5 w-5 shrink-0" />{clientId ? expired ? "该品牌服务已到期" : "该品牌尚未开通高级版" : "先创建一个品牌"}</h2>
    <p className="mt-2 text-sm text-muted-foreground">{clientId
      ? "可继续使用原工作台。签约服务与品牌额度请联系运营确认。"
      : "在工作台创建品牌后，即可按品牌管理资料、文章和发布记录。"}</p>
    <Link className="mt-4 inline-block text-sm font-medium text-primary hover:underline" href={buildWorkspaceResultUrl({ clientId, teamId, module: "article" })}>
      返回品牌工作台
    </Link>
  </section>
}
