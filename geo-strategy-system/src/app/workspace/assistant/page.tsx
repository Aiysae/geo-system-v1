import type { Metadata } from "next"
import { notFound, redirect } from "next/navigation"
import { canUseWorkspaceAssistant } from "@/lib/workspace-assistant/permissions"
import { buildWorkspaceResultUrl } from "@/lib/workspace-navigation"
import { getInitialWorkspaceSession } from "@/lib/workspace-session"
import { getWorkspaceClientSections } from "@/lib/workspace-store"

export const dynamic = "force-dynamic"
export const metadata: Metadata = {
  title: "途途 · 势途 GEO",
  robots: { index: false, follow: false },
}

export default async function AssistantPage({ searchParams }: {
  searchParams: Promise<{ clientId?: string | string[]; teamId?: string | string[] }>
}) {
  const query = await searchParams
  if (Array.isArray(query.clientId) || Array.isArray(query.teamId)) notFound()
  const clientId = query.clientId?.trim()
  const teamId = query.teamId?.trim()
  if ((clientId && clientId.length > 128) || (teamId && teamId.length > 128)) notFound()
  const params = new URLSearchParams()
  if (clientId) params.set("clientId", clientId)
  if (teamId) params.set("teamId", teamId)
  const path = "/workspace/assistant" + (params.size ? "?" + params.toString() : "")
  const { user, access } = await getInitialWorkspaceSession(path, { clientId, teamId })
  if (user.mustChangePassword) redirect(`/forgot-password?email=${encodeURIComponent(user.email)}&managed=1`)
  if (!canUseWorkspaceAssistant(access)) notFound()
  if (access.mode === "client") {
    if (teamId || !access.clientId || (clientId && clientId !== access.clientId)) notFound()
    redirect(buildWorkspaceResultUrl({ clientId: access.clientId, view: "assistant" }))
  }
  if (!clientId) redirect(buildWorkspaceResultUrl({ teamId: access.teamId, view: "assistant" }))

  const ownerId = access.mode === "team" ? access.dataOwnerUserId : user.id
  if (!ownerId) notFound()
  const client = await getWorkspaceClientSections(ownerId, clientId, ["core"])
  if (!client) notFound()
  redirect(buildWorkspaceResultUrl({ clientId, teamId: access.teamId, view: "assistant" }))
}
