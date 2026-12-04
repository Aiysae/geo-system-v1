import type { AudiencePersona } from "@/lib/audience-personas"
import type { GeoWorkflowRun, GeoWorkflowStep } from "@/lib/geo-workflow/types"

export type AssistantGeoRun = Pick<GeoWorkflowRun, "id" | "status" | "stage" | "progressPercent" | "completedScope" | "estimatedCredits" | "maxCredits" | "nextRunAt" | "outputRefs"> & {
  steps: Pick<GeoWorkflowStep, "id" | "label" | "status" | "message">[]
  detections: { label: string; mentions: number; slots: number }[]
  mandateUrl?: string
}

export type AssistantOutput = {
  id: string
  kind: "article" | "imageText"
  title: string
  markdown?: string
  images?: string[]
  audience?: string
  audiencePersonaId?: string
  ordinal?: number
  version?: number
  jobId?: string
  sourceId?: string
}

export type AssistantMaterial = { id: string; title: string; content: string; source?: string; selectable: boolean }
export type AssistantPersonaCard = Pick<AudiencePersona, "id" | "name" | "context" | "needs" | "criteria" | "source" | "avatar" | "portraitDataUrl"> & { status?: AudiencePersona["status"] }

export type AssistantLink = { label: string; href: string }

export type AssistantConversation = {
  messages: { id: string; role: "user" | "assistant"; text: string; fileInstruction?: string; selectedClient?: { id: string; name: string }; deletedClientId?: string; geoRunId?: string; links?: AssistantLink[]; outputIds?: string[]; downloadIds?: string[]; files?: string[]; materials?: AssistantMaterial[]; personas?: AssistantPersonaCard[] }[]
  status: "idle" | "waiting" | "running" | "failed"
  progress?: string
  outputs: AssistantOutput[]
  workflow?: AssistantGeoRun
  nativeRunning?: boolean
}
