/** Server-side rollout policy. This never grants identity, workspace access or platform scopes. */
export function officialRolloutEnabled(provider: string, clientId: string, ownerId?: string, config = process.env.GEO_OFFICIAL_ROLLOUT): boolean {
  if (!config || config.length > 131072 || !provider || !clientId || !ownerId) return false
  try {
    const policies: unknown = JSON.parse(config)
    if (!policies || typeof policies !== "object" || Array.isArray(policies) || !Object.hasOwn(policies, provider)) return false
    const rule = (policies as Record<string, unknown>)[provider]
    if (!rule || typeof rule !== "object" || Array.isArray(rule) || !("mode" in rule)) return false
    if (rule.mode === "all") return Object.keys(rule).length === 1
    if (rule.mode !== "pilot" || !("clients" in rule) || !Array.isArray(rule.clients) || Object.keys(rule).length !== 2) return false
    return rule.clients.some((entry: unknown) => !!entry && typeof entry === "object" && "ownerId" in entry && "clientId" in entry && entry.ownerId === ownerId && entry.clientId === clientId)
  } catch { return false }
}
