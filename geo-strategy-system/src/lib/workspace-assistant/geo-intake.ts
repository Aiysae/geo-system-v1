import "server-only"
import { normalizeClientKnowledgeBase } from "@/lib/client-knowledge-base"
import { getWorkspaceClientSections } from "@/lib/workspace-store"
import type { Client } from "@/types"
import type { AssistantScope } from "./store"

export function asksForGeoAttachment(text: string) {
  const instruction = text.replace(/“[^”]*”|「[^」]*」|《[^》]*》|"[^"]*"/gu, "")
  return /(?:这份|这批|这段|这些|这个|上传的?|粘贴的?)(?:企业|客户|品牌|产品)?(?:资料|材料|文档|文件)|附件/u.test(instruction)
}

export async function hasReviewedGeoMaterials(scope: AssistantScope, importIds: string[]) {
  const snapshot = await getWorkspaceClientSections(scope.ownerId, scope.clientId, ["knowledgeBase"])
  if (!snapshot) return false
  const core = snapshot.sections.core as Partial<Client>
  const kb = normalizeClientKnowledgeBase(snapshot.sections.knowledgeBase?.knowledgeBase, {
    subjectName: core.ourBrand || core.name, subjectType: core.subjectType || "brand", aliases: core.brandAliases,
  })
  // V2 only records a GEO import after the native commit. Re-check it against the current enterprise,
  // including competitor facts that can inform GEO strategy as well as the company's own facts.
  return importIds.every(id => kb.assets.some(asset => asset.importJobId === id &&
    ["provided", "sourceLinked", "reviewed", "verified"].includes(asset.status) && asset.content.trim()))
}
