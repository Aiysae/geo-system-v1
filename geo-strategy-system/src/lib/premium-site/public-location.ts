import "server-only"
import { headers } from "next/headers"
import { customHostHeader, customSiteHeader } from "./domain-host"

export async function publicSiteLocation(siteId: string) {
  const requestHeaders = await headers()
  const custom = requestHeaders.get(customSiteHeader) === siteId
    ? requestHeaders.get(customHostHeader) : null
  return {
    base: custom ? "" : "/premium-public/" + siteId,
    origin: custom ? "https://" + custom : null,
  }
}
