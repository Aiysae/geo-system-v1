import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import type { GeoWorkflowPreview } from "../../src/lib/geo-workflow/types"
import type { Fixture } from "./harness.mjs"

export async function checkGeoPublishCatalogs(f: Fixture) {
  const { createTeam, saveTeamMember, saveTeamClientShare } = await import("../../src/lib/team-store")
  const { ALL_TEAM_PERMISSIONS } = await import("../../src/lib/team-permissions")
  const { assistantScope } = await import("../../src/lib/workspace-assistant/access")
  const { listGeoPublishTargets, resolveGeoPublishTargets } = await import("../../src/lib/workspace-assistant/geo-targets")
  const clientId = f.scope.clientId
  const team = await createTeam({ ownerUserId: f.admin.id, name: "发布目录验收团队" })
  const teamId = team.id
  const member = { teamId, userId: f.member.id, role: "member" as const, operatorUserId: f.admin.id }
  await saveTeamMember({ ...member, permissionKeys: ALL_TEAM_PERMISSIONS })
  await saveTeamMember({ ...member, userId: f.owner.id, permissionKeys: ALL_TEAM_PERMISSIONS })
  await saveTeamClientShare({ teamId, clientId, clientOwnerUserId: f.owner.id, clientName: "隔离探针", operatorUserId: f.owner.id })
  const scope = await assistantScope(f.member.id, clientId, teamId, true)
  assert.equal(scope.ownerId, f.owner.id)
  assert.equal(scope.billingUserId, f.admin.id)
  const channel = (kind: "news" | "commercial") => f.api("/api/admin/premium/media", { cookie: f.adminCookie,
    body: { action: "channel", kind, name: "对话验收" + kind, hostname: "press.workflow.fixture.invalid" } }).then(r => r.data.channel)
  const news = await channel("news"), commercial = await channel("commercial")
  const available = await listGeoPublishTargets(scope, "news")
  assert.ok(available.some(target => target.id === news.id))
  assert.ok(!available.some(target => target.id === commercial.id))
  assert.ok(!(await listGeoPublishTargets(scope, "owned")).some(account => account.id === f.account.id))
  assert.ok(resolveGeoPublishTargets([commercial.id], available).ok === false)
  const source = { clientId, teamId, requestId: randomUUID(), knowledge: { mode: "reuse" }, questions: ["采购探针前应该核对哪些材料？"],
    models: ["qwen"], platforms: ["zhihu"], articleCount: 1, publishMode: "news", publishAuthorized: true,
    mediaIds: [news.id], maxNewsPublishes: 1, maxCredits: 100, dryRun: true }
  const initial = await f.wallet()
  const preview: GeoWorkflowPreview = (await f.api("/api/geo-workflows", { cookie: f.memberCookie, body: source })).data.preview
  assert.ok(preview.canStart, preview.warnings.join("；"))
  assert.equal(preview.billing, "wallet")
  assert.equal(preview.newsPublishes, 1)
  assert.deepEqual(await f.wallet(), initial)
  // This local order exercises the same route the workflow worker uses. It has no media supplier connection.
  const route = `/api/account/premium/${clientId}/media?teamId=${teamId}`
  const body = { requestKey: randomUUID(), confirmed: true, title: "测试稿", body: "隔离验收的测试稿。", kind: "news", channelIds: [news.id] }
  const placed = (await f.api(route, { cookie: f.memberCookie, body })).data
  assert.equal((await f.api(route, { cookie: f.memberCookie, body })).data.orderId, placed.orderId)
  assert.equal((await f.wallet()).news.held, initial.news.held + 1)
  const order = (await f.api(route + "&order=" + placed.orderId, { cookie: f.memberCookie })).data.order
  assert.equal(order.items.length, 1)
  const receipt = (await f.api("/api/admin/premium/media", { cookie: f.adminCookie, body: { action: "receipts",
    rows: [{ itemId: order.items[0].id, state: "rejected", verified: true, note: "隔离验收退稿" }] } })).data
  assert.equal(receipt.results[0].ok, true)
  assert.deepEqual(await f.wallet(), initial)
  await saveTeamMember({ ...member, permissionKeys: ["client.view", "article.view", "feedback.view"] })
  await assert.rejects(listGeoPublishTargets(scope, "news"), /权限|授权/u)
  await assert.rejects(listGeoPublishTargets(scope, "owned"), /权限|授权/u)
  return { sharedBrandNews: true, teamContentBilling: preview.billing, commercialExcluded: true, foreignAccountsExcluded: true,
    oneReservation: true, rejectionRestoredQuota: true, deniedAfterPermissionChange: true }
}
