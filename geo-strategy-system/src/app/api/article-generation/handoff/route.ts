import { createHash } from "node:crypto"
import { mediaOwnerScope } from "@/lib/premium-media/http"
import { MediaError } from "@/lib/premium-media/store"
import { getPremiumSubscription, PremiumStoreError } from "@/lib/premium/store"
import { publicJson, readPublicJson } from "@/lib/premium-public/http"
import { PublicSiteError } from "@/lib/premium-public/sites"
import { buildBackgroundSystemOutputRecord } from "@/lib/system-output/builders"
import { saveSystemOutputRecord } from "@/lib/system-output/store"
import { listWorkspaceClientSummaries } from "@/lib/workspace-store"
import { getSiteAccess } from "@/lib/premium-site/access"
import { siteWorkbenchOptions } from "@/lib/premium-site/permissions"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// Save the reviewed editor text as an immutable existing output record. This
// handoff does not generate, charge, submit an order, or publish anything.
export async function POST(request: Request) {
  try {
    const input = await readPublicJson(request, 250_000)
    if (typeof input.clientId !== "string" || !input.clientId.trim() || input.clientId.length > 200) {
      throw new PublicSiteError(400, "请选择当前企业。")
    }
    let scope: { ownerUserId: string; clientId: string }, actorUserId: string
    if (input.teamId !== undefined) {
      if (input.destination !== "site") throw new PublicSiteError(403, "团队稿件请从品牌官网交接入口进入。")
      const context = await getSiteAccess(input.clientId, input.teamId as string, "edit")
      if (!siteWorkbenchOptions(context.access).includeOutputs) {
        throw new PublicSiteError(403, "导入工作台成稿需要文章查看权限。")
      }
      scope = context.scope
      actorUserId = context.user.id
    } else {
      scope = await mediaOwnerScope(input.clientId)
      actorUserId = scope.ownerUserId
    }
    const subscription = await getPremiumSubscription(scope)
    if (subscription?.status !== "active") throw new PublicSiteError(403, "请先开通当前企业的高级版服务。")
    if (typeof input.title !== "string" || !input.title.trim() || input.title.trim().length > 180
      || typeof input.article !== "string" || !input.article.trim() || input.article.length > 60_000) {
      throw new PublicSiteError(400, "请填写 180 字以内的标题和 60,000 字以内的正文。")
    }
    const title = input.title.trim(), article = input.article.trim()
    const brand = (await listWorkspaceClientSummaries(scope.ownerUserId)).find(item => item.id === scope.clientId)!
    const digest = createHash("sha256").update(JSON.stringify([scope.clientId, title, article,
      ...(input.teamId !== undefined ? [input.teamId, actorUserId] : [])])).digest("hex")
    const now = new Date().toISOString()
    const record = buildBackgroundSystemOutputRecord({
      ownerUserId: scope.ownerUserId, actorUserId,
      clientId: scope.clientId, clientName: brand.name, taskId: "editor-handoff:" + digest,
      kind: "articleGeneration", request: { source: "reviewed_editor", clientId: scope.clientId },
      result: { title, article, source: "reviewed_editor" }, createdAt: now, completedAt: now,
    })
    record.source = "workspace_backfill"
    record.summary.title = title
    record.summary.description = "已保存的编辑定稿，待核对发布目标。"
    const saved = await saveSystemOutputRecord(scope.ownerUserId, record)
    return publicJson({ outputId: saved.record.id, updatedAt: saved.record.updatedAt })
  } catch (error) {
    if (error instanceof PublicSiteError || error instanceof MediaError || error instanceof PremiumStoreError) {
      return publicJson({ error: error.message }, error.status)
    }
    console.error("[article-handoff] save failed", error instanceof Error ? error.name : "unknown")
    return publicJson({ error: "稿件尚未保存，请留在本页重试。" }, 503)
  }
}
