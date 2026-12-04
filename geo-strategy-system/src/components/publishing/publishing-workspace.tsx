"use client"

import { WorkspaceSessionGate, type InitialWorkspaceSession } from "@/components/auth/authenticated-app-shell"
import type { WorkspaceNavigationTarget } from "@/lib/workspace-navigation"
import PublishingConsole from "./publishing-console"

export default function PublishingWorkspace({ initialNavigation, initialSession, initialTab }: {
  initialNavigation?: WorkspaceNavigationTarget
  initialSession?: InitialWorkspaceSession
  initialTab?: string
}) {
  return (
    <WorkspaceSessionGate key={`${initialSession?.user.id || ""}:${initialNavigation?.teamId || ""}:${initialNavigation?.clientId || ""}`} initialNavigation={initialNavigation} initialSession={initialSession} redirectPath="/publishing" launchOnboarding={false}>
      {({ access, notifiers }) => <PublishingConsole access={access} notifiers={notifiers} initialTab={initialTab} initialClientId={initialNavigation?.clientId} />}
    </WorkspaceSessionGate>
  )
}
