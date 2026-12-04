import { getInitialWorkspaceSession } from "@/lib/workspace-session"
import { parseWorkspaceNavigation } from "@/lib/workspace-navigation"
import PublishingWorkspace from "@/components/publishing/publishing-workspace"
export const dynamic = "force-dynamic"
export const metadata = { title: "账号与文章分发 | 势途 GEO" }
export default async function PublishingPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const input = await searchParams
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(input)) {
    const first = Array.isArray(value) ? value[0] : value
    if (first) params.set(key, first)
  }
  const navigation = parseWorkspaceNavigation(params)
  const session = await getInitialWorkspaceSession("/publishing?" + params.toString(), navigation)
  return <PublishingWorkspace initialNavigation={navigation} initialSession={session} initialTab={params.get("tab") || "accounts"} />
}
