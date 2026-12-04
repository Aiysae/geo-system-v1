import { NextRequest, NextResponse } from "next/server"
import {
  CLIENT_ACCOUNT_ALLOWED_PATCH_FIELDS,
  resolveWorkspaceAccess,
  type ClientAccountLink,
} from "@/lib/client-accounts"
import { filterClientWorkspacePenetration } from "@/lib/penetration/history-access"
import { requireOperationAccess } from "@/lib/team-access"
import { hasTeamPermission } from "@/lib/team-permissions"
import { workspacePermissionRequirements } from "@/lib/team-workspace-permissions"
import { requireUserId } from "@/lib/with-credits"
import {
  SignedWorkspaceError,
  WorkspaceConflictError,
  deleteWorkspaceClient,
  getWorkspaceClientSections,
  listWorkspaceClients,
  patchWorkspaceClient,
} from "@/lib/workspace-store"
import {
  filterClientPatch,
  filterUnsetFields,
  isOlderDetectionResult,
  normalizeWorkspaceSections,
  normalizeWorkspaceVersions,
  sectionsForClientPatch,
  splitClientData,
  type WorkspaceSection,
  WorkspaceValidationError,
} from "@/lib/workspace-sync"
import type { Client } from "@/types"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const revalidate = 0

const MAX_BODY_BYTES = 25 * 1024 * 1024

const SECTION_MODULE: Record<WorkspaceSection, Parameters<typeof requireOperationAccess>[0]["module"]> = {
  core: "client",
  penetration: "penetration",
  research: "research",
  diagnosis: "diagnosis",
  difficulty: "difficulty",
  knowledgeBase: "client",
  keywordStrategy: "keyword",
  articleGeneration: "article",
  jobs: "client",
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ clientId: string }> },
) {
  const auth = await requireUserId()
  if (!auth.ok) return auth.response
  try {
    const { clientId } = await context.params
    const teamId = String(request.nextUrl.searchParams.get("teamId") || "").trim()
    const requestedSections = normalizeWorkspaceSections(
      String(request.nextUrl.searchParams.get("sections") || "core")
        .split(",")
        .map(item => item.trim())
        .filter(Boolean),
    )
    const access = await resolveWorkspaceAccess(auth.userId, clientId)
    if (!access.ok) {
      return noStore(NextResponse.json(
        { error: access.message, code: access.code },
        { status: 403 },
      ))
    }
    let ownerUserId = auth.userId
    if (teamId && access.mode !== "client") {
      const requiredModules = Array.from(new Set(
        requestedSections.map(section => SECTION_MODULE[section]),
      ))
      const accesses = await Promise.all(requiredModules.map(module => (
        requireOperationAccess({
          userId: auth.userId,
          teamId,
          clientId,
          module,
          action: "view",
        })
      )))
      ownerUserId = accesses[0]?.dataOwnerUserId || auth.userId
    } else {
      if (access.mode === "client") {
        // Client accounts may read the linked customer's existing module data.
        // PATCH remains restricted below, so this does not grant execution or edit access.
        const needsPenetrationView = requestedSections.includes("penetration")
        if (
          needsPenetrationView
          && !hasTeamPermission(access.link.permissionKeys, "penetration", "view")
        ) {
          return noStore(NextResponse.json({
            error: "当前客户账号未开通疑问句检测报告权限",
            code: "CLIENT_ACCOUNT_PERMISSION_DENIED",
          }, { status: 403 }))
        }
      }
      ownerUserId = access.ownerUserId
    }
    const snapshot = await getWorkspaceClientSections(
      ownerUserId,
      clientId,
      requestedSections,
    )
    if (!snapshot) {
      return noStore(NextResponse.json({ error: "客户不存在" }, { status: 404 }))
    }
    if (access.mode === "client" && snapshot.sections.penetration) {
      snapshot.sections.penetration = {
        penetration: await filterClientWorkspacePenetration(
          access.link,
          snapshot.sections.penetration.penetration as Client["penetration"],
        ),
      }
    }
    return noStore(NextResponse.json({ snapshot }))
  } catch (error) {
    if (error instanceof Error && (
      error.name.startsWith("TEAM_")
      || error.name.startsWith("CLIENT_")
      || /权限|无权|只读/.test(error.message)
    )) {
      return noStore(NextResponse.json({ error: error.message, code: error.name }, { status: 403 }))
    }
    console.error("[workspace-client] section read failed", error)
    return noStore(NextResponse.json({ error: "客户模块读取失败" }, { status: 503 }))
  }
}

async function dropsStaleDetectionResult(
  ownerUserId: string,
  clientId: string,
  patch: Partial<Client>,
): Promise<boolean> {
  const incoming = patch.penetration?.generatedAt
  if (!incoming) return false
  const current = (await listWorkspaceClients(ownerUserId))
    .find(record => record.client.id === clientId)?.client.penetration?.generatedAt
  if (!isOlderDetectionResult(incoming, current)) return false
  delete patch.penetration
  return true
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ clientId: string }> },
) {
  const auth = await requireUserId()
  if (!auth.ok) return auth.response
  if (Number(request.headers.get("content-length") || 0) > MAX_BODY_BYTES) {
    return noStore(NextResponse.json({ error: "客户数据超过单次同步限制" }, { status: 413 }))
  }

  let clientAccountLink: ClientAccountLink | null = null
  try {
    const { clientId } = await context.params
    const teamId = String(request.nextUrl.searchParams.get("teamId") || "").trim()
    const body = await request.json() as {
      patch?: unknown
      unsetFields?: unknown
      expectedVersions?: unknown
      force?: unknown
    }
    if (Buffer.byteLength(JSON.stringify(body)) > MAX_BODY_BYTES) {
      throw new WorkspaceValidationError("客户数据超过单次同步限制")
    }
    const patch = filterClientPatch(body.patch)
    const unsetFields = filterUnsetFields(body.unsetFields)

    let ownerUserId = auth.userId
    let clientAccountMode = false
    let clientAccountCanEditPenetration = false
    if (teamId) {
      const viewAccess = await requireOperationAccess({
        userId: auth.userId,
        teamId,
        clientId,
        module: "client",
        action: "view",
      })
      if (viewAccess.mode !== "team") throw new Error("当前客户不属于团队空间")
      ownerUserId = viewAccess.dataOwnerUserId
      const current = (await listWorkspaceClients(ownerUserId))
        .find(record => record.client.id === clientId)?.client
      const requirements = workspacePermissionRequirements({
        patch,
        unsetFields,
        current,
      })
      await Promise.all(requirements.map(requirement => (
        requireOperationAccess({
          userId: auth.userId,
          teamId,
          clientId,
          module: requirement.module,
          action: requirement.action,
        })
      )))
    } else {
      const access = await resolveWorkspaceAccess(auth.userId, clientId)
      if (!access.ok) {
        return noStore(NextResponse.json(
          { error: access.message, code: access.code },
          { status: 403 },
        ))
      }
      ownerUserId = access.ownerUserId
      clientAccountMode = access.mode === "client"
      clientAccountLink = access.mode === "client" ? access.link : null
      clientAccountCanEditPenetration = access.mode === "client"
        && hasTeamPermission(access.link.permissionKeys, "penetration", "edit")
    }

    if (clientAccountMode) {
      if (!clientAccountCanEditPenetration) {
        return noStore(NextResponse.json({
          error: "当前客户账号没有修改检测问题的权限",
          code: "CLIENT_ACCOUNT_PERMISSION_DENIED",
        }, { status: 403 }))
      }
      const disallowed = [...Object.keys(patch), ...unsetFields]
        .filter(field => !CLIENT_ACCOUNT_ALLOWED_PATCH_FIELDS.has(String(field)))
      if (disallowed.length > 0) {
        return noStore(NextResponse.json({
          error: "客户专属账号只能修改疑问句、检测模型和渗透率检测结果",
          code: "CLIENT_ACCOUNT_READ_ONLY",
          fields: disallowed,
        }, { status: 403 }))
      }
    }

    // A page still holding an older detection result must not replace a newer
    // one, even after choosing to overwrite the cloud in a conflict: the old
    // copy undid a re-run the user had applied. The page gets the newer one back.
    const staleResult = await dropsStaleDetectionResult(ownerUserId, clientId, patch)

    const synced = await patchWorkspaceClient({
      userId: ownerUserId,
      clientId,
      patch,
      unsetFields,
      expectedVersions: normalizeWorkspaceVersions(body.expectedVersions),
      force: body.force === true,
    })
    if (!synced) {
      return noStore(NextResponse.json({ error: "客户不存在" }, { status: 404 }))
    }
    const changedSections = normalizeWorkspaceSections([
      "core",
      ...sectionsForClientPatch(patch, unsetFields),
      ...(staleResult ? ["penetration" as const] : []),
    ])
    const sections = splitClientData(synced.client)
    if (clientAccountLink && changedSections.includes("penetration")) {
      sections.penetration = {
        penetration: await filterClientWorkspacePenetration(clientAccountLink, synced.client.penetration),
      }
    }
    return noStore(NextResponse.json({
      snapshot: {
        clientId,
        sections: Object.fromEntries(
          changedSections.map(section => [section, sections[section]]),
        ),
        versions: synced.versions,
        loadedSections: changedSections,
      },
    }))
  } catch (error) {
    if (error instanceof WorkspaceConflictError) {
      const current = clientAccountLink
        ? {
            ...error.current,
            client: {
              ...error.current.client,
              penetration: await filterClientWorkspacePenetration(clientAccountLink, error.current.client.penetration),
            },
          }
        : error.current
      return noStore(NextResponse.json({
        error: error.message,
        code: "WORKSPACE_CONFLICT",
        conflictingSections: error.conflictingSections,
        current,
      }, { status: 409 }))
    }
    if (error instanceof WorkspaceValidationError || error instanceof SyntaxError) {
      return noStore(NextResponse.json({ error: error.message }, { status: 400 }))
    }
    if (error instanceof Error && (
      error.name.startsWith("TEAM_")
      || error.name.startsWith("CLIENT_")
      || /权限|无权|只读|不属于团队/.test(error.message)
    )) {
      return noStore(NextResponse.json({ error: error.message, code: error.name }, { status: 403 }))
    }
    console.error("[workspace-client] patch failed", error)
    return noStore(NextResponse.json({ error: "云端保存失败，请稍后重试" }, { status: 503 }))
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ clientId: string }> },
) {
  const auth = await requireUserId()
  if (!auth.ok) return auth.response
  const teamId = String(request.nextUrl.searchParams.get("teamId") || "").trim()
  if (teamId) {
    return noStore(NextResponse.json({
      error: "共享客户只能由档案所属账号在“我的主页”中取消共享，不能在团队空间删除",
      code: "TEAM_CLIENT_DELETE_DENIED",
    }, { status: 403 }))
  }
  const { clientId } = await context.params
  const access = await resolveWorkspaceAccess(auth.userId, clientId)
  if (!access.ok || access.mode === "client") {
    return noStore(NextResponse.json(
      {
        error: access.ok
          ? "客户专属账号不能删除客户"
          : access.message,
        code: "CLIENT_ACCOUNT_READ_ONLY",
      },
      { status: 403 },
    ))
  }
  try {
    const deleted = await deleteWorkspaceClient(access.ownerUserId, clientId)
    if (!deleted) {
      return noStore(NextResponse.json({ error: "客户不存在" }, { status: 404 }))
    }
    return noStore(NextResponse.json({ ok: true }))
  } catch (error) {
    if (error instanceof SignedWorkspaceError) {
      return noStore(NextResponse.json({ error: error.message, code: "SIGNED_WORKSPACE" }, { status: 409 }))
    }
    console.error("[workspace-client] delete failed", error)
    return noStore(NextResponse.json({ error: "删除客户失败" }, { status: 503 }))
  }
}

function noStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
  response.headers.set("Pragma", "no-cache")
  return response
}
