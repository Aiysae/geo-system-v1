"use client"

import { ModuleBadge } from "@/components/ui/module-icon"
import PublishingPlanPanel from "@/components/client-feedback/publishing-plan-panel"
import { GeoWorkflowEntry } from "@/components/geo-workflow/workflow-entry"
import type { Client } from "@/types"

/**
 * The publishing plan on its own: it needs no strategy report or question
 * pool. When there is a strategy, its platform advice feeds the suggestions;
 * otherwise they come from the latest detection.
 */
export default function PublishingPlanModule({ client, teamId }: { client: Client; teamId?: string }) {
  return (
    <div className="geo-module-surface">
      <div className="geo-module-header">
        <div className="flex w-full flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <ModuleBadge module="plan" />
            <div className="min-w-0">
              <div className="geo-module-title">发布规划</div>
              <div className="geo-module-description truncate">当前客户：{client.name}</div>
            </div>
          </div>
          <GeoWorkflowEntry client={client} teamId={teamId} />
        </div>
      </div>
      <main className="px-3 py-4 sm:px-5 lg:px-6">
        <PublishingPlanPanel key={`publishing-plan-${client.id}`} client={client} />
      </main>
    </div>
  )
}
