import { ModuleIcon } from "@/components/ui/module-icon"
import Link from "next/link"
import { PremiumWorkspaceFrame } from "@/components/premium-workspace/premium-workspace-frame"
import { PremiumPublicManageForm } from "@/app/premium-public/manage-brand-form"
import { buildWorkspaceResultUrl } from "@/lib/workspace-navigation"
import { getPremiumPageContext } from "../../page-context"
import { PremiumUnavailable } from "../../workflow-links"

export const dynamic = "force-dynamic"

export default async function PremiumBrandPage({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params
  const context = await getPremiumPageContext(`/account/premium/${encodeURIComponent(clientId)}/brand`, clientId)
  return <PremiumWorkspaceFrame userId={context.userId} isAdmin={context.isAdmin} brands={context.brands} clientId={clientId} activeModule="brand" title="企业资料"
    subtitle="添加企业、产品与案例资料，按用途决定哪些内容可对外使用。" brandQuota={context.brandQuota}>
    <div className="space-y-5">
      <section className="geo-panel p-5">
        <h2 className="geo-panel-title flex items-center gap-2"><ModuleIcon module="knowledge" className="h-5 w-5 shrink-0" />企业资料库</h2>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">导入后核对并保存，写文章和制定策略时即可复用。入库与对外公开分别确认，私有文件不会自动公开。</p>
        <div className="mt-4 flex flex-wrap items-center gap-4">
          <Link href={buildWorkspaceResultUrl({ clientId, module: "article", view: "knowledge-base" })}
            className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:bg-primary/90"><ModuleIcon module="knowledge" className="h-4 w-4" />添加或管理资料</Link>
          <Link href={buildWorkspaceResultUrl({ clientId, module: "article", view: "audience-personas" })}
            className="inline-flex min-h-10 items-center text-sm font-medium text-primary hover:underline">管理客群画像</Link>
        </div>
      </section>
      {context.subscription?.status === "active" ? <PremiumPublicManageForm clientId={clientId} />
        : <PremiumUnavailable clientId={clientId} expired={context.subscription?.status === "expired"} />}
    </div>
  </PremiumWorkspaceFrame>
}
