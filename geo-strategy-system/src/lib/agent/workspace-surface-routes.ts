import "server-only"

import { PREMIUM_ACTION_CREDITS } from "@/lib/premium/pricing"
import type { AgentActionContext } from "@/types/agent"
import type { BusinessAgentAction } from "./business-actions"
import type { BusinessAgentRoute } from "./business-action-routes"
import { hasAgentScope } from "./scopes"

export async function workspaceSurfaceRoute(action: BusinessAgentAction, input: Record<string, unknown>, auth: AgentActionContext): Promise<BusinessAgentRoute | undefined> {
  const clientId = String(input.clientId)
  const base = "/api/account/premium/" + encodeURIComponent(clientId)
  const client = { params: Promise.resolve({ clientId }) }
  if (action.startsWith("brand.vocabulary.")) {
    const route = await import("@/app/api/account/premium/[clientId]/vocabulary/route")
    const path = base + "/vocabulary"
    if (action === "brand.vocabulary.import")
      return { path, handler: req => route.POST(req, client), payload: { text: input.text } }
    if (action === "brand.vocabulary.export")
      return { path, method: "GET", handler: async req => {
        const res = await route.GET(req, client)
        if (!res.ok) return res
        return Response.json({ text: "品牌词库 CSV 已准备好。", links: [{ label: "下载品牌词库 CSV", href: path + "?export=csv" }] })
      } }
    return { path, method: "GET", handler: req => route.GET(req, client) }
  }
  if (action.startsWith("office.")) {
    const route = await import("@/app/api/account/premium/[clientId]/cards/[[...action]]/route")
    const path = base + "/cards"
    const params = (...segments: string[]) => ({ params: Promise.resolve({ clientId, action: segments }) })
    const download = (id: string) => path + "/files/" + encodeURIComponent(id)
    if (action === "office.list")
      return { path, method: "GET", handler: async req => {
        const res = await route.GET(req, params())
        if (!res.ok) return res
        const data: import("@/lib/premium-card/types").ManageView = await res.json()
        const choices = [
          ...data.files.map(f => ({ id: f.id, label: f.title, field: "fileId" })),
          ...data.files.filter(f => f.kind === "recording").map(f => ({ id: f.id, label: f.title, field: "recordingId" })),
          ...data.jobs.map(j => ({ id: j.requestId, label: j.title, field: "jobRequestId" })),
        ]
        return Response.json({ choices, cards: data.cards, files: data.files, jobs: data.jobs, sources: data.sources.map(({ assetId, title, version }) => ({ assetId, title, version })) })
      } }
    if (action === "office.card.save")
      return { path, method: "PUT", handler: req => route.PUT(req, params()), payload: input._cardProfile as Record<string, unknown> }
    if (action === "office.file.delete")
      return { path: download(String(input.fileId)), method: "DELETE", handler: req => route.DELETE(req, params("files", String(input.fileId))) }
    if (action === "office.file.download") {
      const id = String(input.fileId)
      return { path: download(id), method: "GET", handler: async () => {
        const { getFile, manager } = await import("@/lib/premium-card/store")
        const { ownerScope } = await import("@/lib/premium-card/http")
        const scope = await ownerScope(clientId)
        await manager(scope)
        const file = await getFile(scope, id)
        return Response.json({ text: "文件已准备好。", links: [{ label: file.title, href: download(file.id) }] })
      } }
    }
    if (action === "office.job.get") {
      const requestId = String(input.jobRequestId)
      return { path: path + "/jobs/" + encodeURIComponent(requestId), method: "GET", handler: async req => {
        const res = await route.GET(req, params("jobs", requestId))
        if (!res.ok) return res
        const job = await res.json()
        return Response.json({ ...job, text: job.phase, links: job.fileId && hasAgentScope(auth.token.scopes, "article.export")
          ? [{ label: "下载办公成果", href: download(job.fileId) }] : [] })
      } }
    }
    const presentation = action === "office.presentation.create"
    return { path: path + "/jobs", handler: req => route.POST(req, params("jobs")), payload: { requestId: input.requestId, title: input.title,
      confirmCredits: PREMIUM_ACTION_CREDITS.get(presentation ? "employee_presentation" : "employee_meeting"),
      ...(presentation ? { kind: "presentation", brief: input.brief } : { kind: "meeting", recordingId: input.recordingId }) } }
  }
  if (!action.startsWith("site.")) return
  const query = new URLSearchParams()
  if (input.teamId) query.set("teamId", String(input.teamId))
  if (input.siteId) query.set("siteId", String(input.siteId))
  const suffix = query.size ? "?" + query : ""
  const path = base + "/site"
  if (action === "site.settings.get" || action === "site.settings.save") {
    const route = await import("@/app/api/premium-public/manage/[clientId]/route")
    const url = "/api/premium-public/manage/" + encodeURIComponent(clientId) + suffix
    return action === "site.settings.get" ? { path: url, method: "GET", handler: req => route.GET(req, client) }
      : { path: url, method: "PUT", handler: req => route.PUT(req, client), payload: { revision: input.revision, enabled: input.enabled,
        displayName: input.displayName, contact: input.contact, approvedSources: input.approvedSources } }
  }
  if (action === "site.satellites.list" || action === "site.satellites.sync") {
    const route = await import("@/app/api/account/premium/[clientId]/site/satellites/route")
    const url = path + "/satellites" + suffix
    return action === "site.satellites.list" ? { path: url, method: "GET", handler: req => route.GET(req, client) }
      : { path: url, handler: req => route.POST(req, client), payload: { action: "sync", version: input.version } }
  }
  if (action === "site.images.match") {
    const route = await import("@/app/api/account/premium/[clientId]/site/auto-images/route")
    return { path: path + "/auto-images" + suffix, handler: req => route.POST(req, client), payload: { version: input.version } }
  }
  if (action === "site.lead.update" || action.startsWith("site.domain.")) {
    const route = await import("@/app/api/account/premium/[clientId]/site/route")
    const operation = action === "site.domain.bind" ? "domainBind" : action === "site.domain.remove" ? "domainRemove" : "domainVerify"
    return { path: path + suffix, handler: async req => {
      const res = await route.POST(req, client)
      if (!res.ok) return res
      if (action === "site.lead.update") return Response.json({ok:true, leadId:input.leadId, stage:input.stage})
      if (action === "site.domain.remove") return res
      const { domain } = await res.json()
      const choices = [{id:domain.id,label:domain.hostname,field:"bindingId"}]
      if (action === "site.domain.verify") return Response.json({domain, choices,
        text:domain.hostname + (domain.verifiedAt ? " 的 DNS 验证已通过。" : " 的 DNS 验证未通过，请检查 TXT 记录并等待 DNS 生效后重试。")})
      const { domainTxtName, domainTxtValue, domainDnsTarget } = await import("@/lib/premium-site/domains")
      const target = domainDnsTarget()
      const text = "请在域名服务商控制台添加 TXT 记录，主机名 " + domainTxtName(domain.hostname) + "，值 " + domainTxtValue(domain.token)
        + (target ? "。再将 " + domain.hostname + " 的 CNAME 指向 " + target : "") + "。保存后可让我验证域名。"
      return Response.json({ domain: { id: domain.id, hostname: domain.hostname, verifiedAt: domain.verifiedAt }, choices, text })
    }, payload: action === "site.lead.update"
      ? { action: "leadStage", id: input.leadId, stage: input.stage }
      : { action: operation, hostname: input.hostname, bindingId: input.bindingId } }
  }
}
