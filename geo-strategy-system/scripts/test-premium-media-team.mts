import assert from "node:assert/strict"
const imported = await import("../src/lib/premium/workspace-navigation") as typeof import("../src/lib/premium/workspace-navigation") & { default?: typeof import("../src/lib/premium/workspace-navigation") }
const { buildPremiumWorkspaceUrl } = imported.default || imported

assert.equal(buildPremiumWorkspaceUrl("media", "client-1", "team-1"), "/account/premium/client-1/media?teamId=team-1")
assert.equal(buildPremiumWorkspaceUrl("media", "client-1"), "/account/premium/client-1/media")
console.log("Team media navigation preserves the client and team scope")
