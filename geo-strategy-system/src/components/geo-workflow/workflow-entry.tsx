"use client"

import dynamic from "next/dynamic"
import { useCallback, useEffect, useState } from "react"
import { ArrowRight, LoaderCircle, Workflow } from "lucide-react"
import { WORKSPACE_NAVIGATION_EVENT } from "@/lib/workspace-navigation"
import type { Client } from "@/types"

const WorkflowPanel = dynamic(() => import("./workflow-panel"), {
  loading: () => <div role="status" className="fixed bottom-6 right-6 z-50 flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700 shadow-lg"><LoaderCircle className="h-4 w-4 animate-spin" />正在打开自动执行</div>,
})

export function GeoWorkflowEntry({ client, teamId, compact = false }: {
  client: Client
  teamId?: string
  compact?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [runId, setRunId] = useState<string>()
  const close = useCallback(() => setOpen(false), [])

  useEffect(() => {
    const check = (value: string) => {
      const url = new URL(value, window.location.origin)
      if (url.pathname !== "/workspace" || url.searchParams.get("view") !== "automation") return
      if (url.searchParams.get("clientId") !== client.id || (url.searchParams.get("teamId") || undefined) !== teamId) return
      setRunId(url.searchParams.get("jobId") || undefined)
      setOpen(true)
    }
    const navigate = (event: Event) => {
      const url = (event as CustomEvent<{ url?: string }>).detail?.url
      if (url) check(url)
    }
    const pop = () => check(window.location.href)
    check(window.location.href)
    window.addEventListener(WORKSPACE_NAVIGATION_EVENT, navigate)
    window.addEventListener("popstate", pop)
    return () => {
      window.removeEventListener(WORKSPACE_NAVIGATION_EVENT, navigate)
      window.removeEventListener("popstate", pop)
    }
  }, [client.id, teamId])

  return <>
    <button type="button" onClick={() => { setRunId(undefined); setOpen(true) }} className={compact
      ? "inline-flex min-h-10 items-center gap-2 font-medium text-[#0958D9] hover:underline"
      : "inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg bg-[#0958D9] px-4 py-2 text-sm font-medium text-white hover:bg-[#084ab7]"}>
      <Workflow className="h-4 w-4" />自动执行与托管<ArrowRight className="h-4 w-4" />
    </button>
    {open ? <WorkflowPanel key={`${client.id}:${teamId || ""}:${runId || "new"}`} client={client} teamId={teamId} initialRunId={runId} onClose={close} /> : null}
  </>
}
