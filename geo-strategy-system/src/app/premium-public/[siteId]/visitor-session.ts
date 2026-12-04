"use client"
const opening = new Map<string, Promise<Response>>()
export function openVisitorSession(siteId: string) {
  let session = opening.get(siteId)
  if (!session) {
    session = fetch("/api/premium-public/sites/" + siteId, { cache: "no-store" }).finally(() =>
      opening.delete(siteId),
    )
    opening.set(siteId, session)
  }
  return session.then((response) => response.clone())
}
