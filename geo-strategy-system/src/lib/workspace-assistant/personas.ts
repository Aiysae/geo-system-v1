import "server-only"

import {
  MAX_AUDIENCE_PERSONAS, suggestAudiencePersonas, type AudiencePersona,
} from "@/lib/audience-personas"
import { belongsToKnowledgeSubject, normalizeClientKnowledgeBase } from "@/lib/client-knowledge-base"
import { requireKnowledgeImportAccess } from "@/lib/knowledge-import/access"
import { getWorkspaceKnowledgeImport } from "@/lib/knowledge-import/store"
import { resolveOperationAccess } from "@/lib/team-access"
import { getWorkspaceClientSections, mutateWorkspaceClientLatest } from "@/lib/workspace-store"
import type { Client } from "@/types"
import type { ClientKnowledgeBase, GeoKnowledgeAsset } from "@/types/geo-methodology"
import type { AssistantScope } from "./store"

export type AssistantPersonaCandidate = AudiencePersona & { existing?: boolean }

function key(name: string) {
  return name.normalize("NFKC").toLowerCase().replace(/\s+/gu, "")
}
async function checkScope(scope: AssistantScope, action: "view" | "edit") {
  const access = await requireKnowledgeImportAccess({ ...scope, action })
  if (access.dataOwnerUserId !== scope.ownerId || access.teamId !== scope.teamId) {
    throw Object.assign(new Error("企业资料权限已变化，请重新打开当前企业。"), { name: "CLIENT_ACCESS_DENIED" })
  }
}

// Prefer the actual saved card over regenerating an old name, role, or portrait from source material.
export function buildAssistantPersonaCandidates(kb: ClientKnowledgeBase, assets?: GeoKnowledgeAsset[], strategyAudience = ""): AssistantPersonaCandidate[] {
  const saved = kb.audiencePersonas || []
  const proposed = suggestAudiencePersonas({
    ...kb, audiencePersonas: [], assets: assets ?? kb.assets, audiences: assets ? [] : kb.audiences,
  }, assets ? "" : strategyAudience)
  const candidates = new Map<string, AssistantPersonaCandidate>()
  for (const card of proposed) {
    const matchingId = saved.find(item => item.id === card.id)
    const matches = matchingId ? [matchingId] : saved.filter(item => key(item.name) === key(card.name))
    if (matches.length) {
      for (const match of matches) candidates.set(match.id, { ...match, existing: true })
    } else {
      candidates.set(card.id, card)
    }
  }
  if (!assets) for (const item of saved) candidates.set(item.id, { ...item, existing: true })
  return [...candidates.values()]
}

/** Return currently usable facts in this import. The same selection is shared by the portrait and article steps. */
export async function getAssistantImportAssets(scope: AssistantScope, importId: string, kb: ClientKnowledgeBase): Promise<GeoKnowledgeAsset[]> {
  await checkScope(scope, "view")
  const record = await getWorkspaceKnowledgeImport(importId, scope.ownerId, scope.clientId)
  if (!record || record.teamId !== scope.teamId || !["completed", "review"].includes(record.status)) {
    throw new Error("本批资料没有可核对的入库结果。")
  }
  // Repeated documents can point at an existing approved fact instead of creating a new asset.
  // Check the current asset as well: another editor may have changed it since extraction.
  const duplicates = new Map(record.candidates.filter(item => item.duplicateOf && !item.issues?.length && !item.conflictWith?.length)
    .map(item => [item.duplicateOf, item]))
  return kb.assets.filter(asset => {
    if (!["provided", "reviewed", "verified", "sourceLinked"].includes(asset.status) || asset.kind === "competitor" || !belongsToKnowledgeSubject(asset, kb)) return false
    if (record.status === "completed" && asset.importJobId === importId) return true
    const prior = duplicates.get(asset.id)
    return prior && asset.kind === prior.kind && asset.title.trim() === prior.title.trim()
      && asset.content.trim() === prior.content.trim()
  })
}

export async function loadAssistantPersonaCandidates(scope: AssistantScope, importId?: string): Promise<AssistantPersonaCandidate[]> {
  await checkScope(scope, "view")
  // Keyword strategy is a separately granted module; KB access alone does not grant access to its audience.
  const strategyAccess = !importId && await resolveOperationAccess({ ...scope, module: "keyword", action: "view" })
  const withStrategy = strategyAccess && strategyAccess.ok && strategyAccess.access.dataOwnerUserId === scope.ownerId && strategyAccess.access.teamId === scope.teamId
  const snapshot = await getWorkspaceClientSections(scope.ownerId, scope.clientId, withStrategy ? ["knowledgeBase", "keywordStrategy"] : ["knowledgeBase"])
  if (!snapshot) throw new Error("当前企业资料不存在。")
  const core = snapshot.sections.core as Partial<Client>
  const kb = normalizeClientKnowledgeBase(snapshot.sections.knowledgeBase?.knowledgeBase, {
    subjectName: core.ourBrand || core.name, subjectType: core.subjectType || "brand", aliases: core.brandAliases,
  })
  if (importId) {
    return buildAssistantPersonaCandidates(kb, await getAssistantImportAssets(scope, importId, kb))
  }
  const strategy = snapshot.sections.keywordStrategy?.keywordStrategy as Client["keywordStrategy"]
  return buildAssistantPersonaCandidates(kb, undefined, strategy?.extractedProfile?.audience || strategy?.audience || strategy?.strategyPlan?.profile?.audience)
}

function sameCard(a: AudiencePersona, b: AudiencePersona) {
  return a.name === b.name && a.context === b.context && a.needs === b.needs && a.criteria === b.criteria
    && a.source === b.source && a.avatar === b.avatar && a.portraitDataUrl === b.portraitDataUrl
}

export function mergeAssistantPersonaSelection(current: AudiencePersona[], selected: AssistantPersonaCandidate[], status: AudiencePersona["status"]) {
  const cards = [...current]
  const result: AudiencePersona[] = []
  let changed = false
  for (const preview of selected) {
    const index = cards.findIndex(item => item.id === preview.id)
    if (index < 0) {
      if (preview.existing || cards.some(item => key(item.name) === key(preview.name))) {
        throw new Error(`画像“${preview.name}”已在其他位置变更，请重新整理后再确认。`)
      }
      if (cards.length >= MAX_AUDIENCE_PERSONAS) throw new Error(`本企业最多可保存 ${MAX_AUDIENCE_PERSONAS} 张画像。`)
      const { id, name, context, needs, criteria, source, avatar, portraitDataUrl } = preview
      const added: AudiencePersona = { id, name, context, needs, criteria, source, avatar, status, ...(portraitDataUrl ? { portraitDataUrl } : {}) }
      cards.push(added)
      result.push(added)
      changed = true
    } else {
      const existing = cards[index]
      if (!sameCard(existing, preview)) throw new Error(`画像“${preview.name}”已被编辑，请重新整理后核对最新内容。`)
      if (status === "confirmed" && existing.status === "draft") {
        // A concurrent downgrade of an existing confirmed card must not be silently undone.
        if (preview.existing && preview.status === "confirmed") throw new Error(`画像“${preview.name}”的确认状态已改变，请重新整理。`)
        cards[index] = { ...existing, status: "confirmed" }
        changed = true
      }
      result.push(cards[index])
    }
  }
  return { cards, result, changed }
}

/** The candidate array is the server's stored review snapshot, never a client-supplied card body. */
export async function saveAssistantPersonaSelection(scope: AssistantScope, candidates: AssistantPersonaCandidate[], ids: string[], status: AudiencePersona["status"]): Promise<AudiencePersona[]> {
  await checkScope(scope, "edit")
  const byId = new Map(candidates.map(item => [item.id, item]))
  if (!ids.length) throw new Error("请先选定本轮需要保存的画像。")
  const selected = [...new Set(ids)].map(id => {
    const card = byId.get(id)
    if (!card) throw new Error("所选画像不在本轮候选中。")
    return card
  })
  let saved: AudiencePersona[] = []
  const synced = await mutateWorkspaceClientLatest({ userId: scope.ownerId, clientId: scope.clientId, mutate: client => {
    const kb = normalizeClientKnowledgeBase(client.knowledgeBase, {
      subjectName: client.ourBrand || client.name, subjectType: client.subjectType || "brand", aliases: client.brandAliases,
    })
    const { cards, result, changed } = mergeAssistantPersonaSelection(kb.audiencePersonas || [], selected, status)
    saved = result
    if (!changed) return null
    const knowledgeBase = { ...kb, ...client.knowledgeBase, revision: kb.revision + 1, updatedAt: new Date().toISOString(), audiencePersonas: cards }
    return { patch: { knowledgeBase } }
  } })
  if (!synced) throw new Error("当前企业资料不存在。")
  return saved
}
