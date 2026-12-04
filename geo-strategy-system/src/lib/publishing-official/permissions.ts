import type { OperationAccessContext } from "../team-access"

// Editing routine execution feedback must not confer control of a client's online identities.
export function canManageOfficial(a:OperationAccessContext) {
  return a.mode !== "client" && a.permissionKeys.includes("feedback.edit") && a.permissionKeys.includes("client.manage")
}
