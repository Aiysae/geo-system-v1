import "server-only"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { NextRequest } from "next/server"
import { runWithAgentActor } from "@/lib/agent/actor-context"
import { getBackgroundJobByRequest } from "@/lib/background-jobs"
import { acquireDistributedConcurrency } from "@/lib/distributed-concurrency"
import { requireKnowledgeImportAccess } from "@/lib/knowledge-import/access"
import { validateKnowledgeImportFiles } from "@/lib/knowledge-import/parser"
import { findKnowledgeImportByRequest, knowledgeImportFilesDirectory, readKnowledgeImportFile, type StoredKnowledgeImportRecord } from "@/lib/knowledge-import/store"
import { kv } from "@/lib/kv"
import { estimateFeatureCredits } from "@/lib/pricing"
import type { KnowledgeImportRecord } from "@/types/knowledge-import"
import { conversationId, loadConversation, type AssistantScope } from "./store"
import { ASSISTANT_UPLOAD_MAX_TOTAL_BYTES } from "./attachment-limits"

type FileInfo = { name: string; size: number; type: string; sha256: string }
type Batch = { files: FileInfo[]; created: number; conversation: string; attachmentId: string }
type Submission = Batch & {
  attempt: string
  requestId: string
  previousAttempts: string[]
  archived?: boolean
  originalRequestId: string
}
type Attachment = { id: string; files: { name: string; size: number }[]; estimatedCredits: number }
type Intake = {
  state: "running" | "review" | "completed"
  importId: string
  progress: string
  candidates: KnowledgeImportRecord["candidates"]
  approvedCount: number
}

const day = 24 * 60 * 60 * 1000
const root = () => path.join(knowledgeImportFilesDirectory(), ".assistant-uploads")
const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex")
function attachmentScopeKey(scope: AssistantScope) {
  return scope.threadId ? [conversationId(scope)] : [scope.userId, scope.ownerId, scope.teamId || "", scope.clientId]
}
function key(scope: AssistantScope, id: string) {
  if (!/^att_[a-f0-9]{64}$/.test(id)) throw new Error("资料附件编号无效")
  return digest(JSON.stringify([...attachmentScopeKey(scope), id]))
}
const submissionKey = (ref: string) => "geo:assistant:intake:" + ref
const dir = (ref: string) => path.join(root(), ref)
const isMissing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === "ENOENT"
async function writable(scope: AssistantScope) {
  const access = await requireKnowledgeImportAccess({ ...scope, action: "edit" })
  if (access.teamId !== scope.teamId || access.dataOwnerUserId !== scope.ownerId || access.billingUserId !== scope.billingUserId)
    throw Object.assign(new Error("企业资料的编辑权限已变更"), { name: "CLIENT_ACCESS_DENIED" })
}
async function withBatch<T>(ref: string, task: () => Promise<T>) {
  const release = await acquireDistributedConcurrency({ scope: "assistant-intake:" + ref, limit: 1, waitTimeoutMs: 10000, leaseSeconds: 360, label: "资料导入" })
  try { return await task() } finally { await release() }
}
async function stored(scope: AssistantScope, requestId: string) {
  const record = await findKnowledgeImportByRequest(scope.userId, requestId)
  if (record && (record.ownerUserId !== scope.userId || record.workspaceOwnerUserId !== scope.ownerId
    || record.teamId !== scope.teamId || record.clientId !== scope.clientId))
    throw Object.assign(new Error("导入记录不属于当前企业"), { name: "CLIENT_ACCESS_DENIED" })
  return record
}
async function approvedForExtraction(batch: Batch) {
  const state = await loadConversation(batch.conversation)
  return state?.status === "running" && state.material?.phase === "extract" && state.material.attachmentId === batch.attachmentId
}
async function staged(ref: string): Promise<Batch | null> {
  try {
    const data = JSON.parse(await fs.readFile(path.join(dir(ref), "batch.json"), "utf8")) as Batch
    return Date.now() - data.created < day || await approvedForExtraction(data) ? data : null
  } catch (error) { if (isMissing(error)) return null; throw error }
}
const missingUpload = () => new Error("资料附件不存在或已过期，请重新选择文件或粘贴资料。")
function describe(id: string, batch: Batch, latest?: KnowledgeImportRecord | null): Attachment {
  const reusesExtraction = latest && (
    ["extracting", "review", "committing", "completed"].includes(latest.status)
    || (latest.status === "queued" && latest.backgroundJobId)
  )
  return { id, files: batch.files.map(({ name, size }) => ({ name, size })), estimatedCredits: reusesExtraction ? 0 : estimateFeatureCredits("keywordExtract") }
}

async function removeExpiredDirectory(name: string) {
  const target = dir(name)
  const stat = await fs.stat(target).catch(error => { if (isMissing(error)) return null; throw error })
  if (!stat || Date.now() - stat.mtimeMs < day) return
  if (!name.startsWith("tmp-")) {
    const manifest = await fs.readFile(path.join(target, "batch.json"), "utf8").catch(error => { if (isMissing(error)) return ""; throw error })
    if (manifest && await approvedForExtraction(JSON.parse(manifest) as Batch)) return
  }
  await fs.rm(target, { recursive: true, force: true })
}
let lastSweep = 0
export async function pruneAssistantUploads() {
  const entries = await fs.readdir(root(), { withFileTypes: true }).catch(error => { if (isMissing(error)) return []; throw error })
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^(?:[a-f0-9]{64}|tmp-[\w-]+)$/.test(entry.name)) continue
    if (entry.name.startsWith("tmp-")) { await removeExpiredDirectory(entry.name); continue }
    const stat = await fs.stat(dir(entry.name)).catch(error => { if (isMissing(error)) return null; throw error })
    if (stat && Date.now() - stat.mtimeMs >= day) {
      // A concurrent re-upload can replace an expired directory. Recheck inside the same lock used to stage it.
      await withBatch(entry.name, () => removeExpiredDirectory(entry.name))
    }
  }
  lastSweep = Date.now()
}

export async function stageAssistantFiles(scope: AssistantScope, requestId: string, files: File[]): Promise<Attachment> {
  await writable(scope)
  if (!/^[\w-]{16,120}$/.test(requestId)) throw new Error("资料上传请求编号无效")
  validateKnowledgeImportFiles(files)
  if (files.reduce((total, file) => total + file.size, 0) > ASSISTANT_UPLOAD_MAX_TOTAL_BYTES)
    throw new Error("单次资料总大小不能超过 30MB，请分批上传。")
  const id = "att_" + digest(JSON.stringify([...attachmentScopeKey(scope), requestId]))
  const ref = key(scope, id)
  await fs.mkdir(root(), { recursive: true, mode: 0o700 })
  if (Date.now() - lastSweep >= 10 * 60 * 1000) await pruneAssistantUploads()
  return withBatch(ref, async () => {
    const pointer = await kv.get<Submission>(submissionKey(ref))
    const temporary = await staged(ref)
    const latest = pointer ? await stored(scope, pointer.requestId) : null
    const native = latest || (!temporary && pointer && pointer.originalRequestId !== pointer.requestId ? await stored(scope, pointer.originalRequestId) : null)
    const existing = pointer || temporary
    const tmp = await fs.mkdtemp(path.join(root(), "tmp-"))
    try {
      const metadata: FileInfo[] = []
      for (const [index, file] of files.entries()) {
        const content = Buffer.from(await file.arrayBuffer())
        metadata.push({ name: file.name, size: content.length, type: file.type, sha256: digest(content) })
        if (!temporary && !native) await fs.writeFile(path.join(tmp, String(index)), content, { mode: 0o600 })
      }
      if (existing) {
        if (JSON.stringify(existing.files) !== JSON.stringify(metadata)) throw new Error("该资料上传请求已用于其他文件")
        if (temporary || native) return describe(id, existing, latest)
      }
      const batch: Batch = { files: metadata, created: Date.now(), conversation: conversationId(scope), attachmentId: id }
      await fs.writeFile(path.join(tmp, "batch.json"), JSON.stringify(batch), { mode: 0o600 })
      // If the logical TTL expired between the sweep and the lock, replace the expired batch.
      if (!native && !temporary) await fs.rm(dir(ref), { recursive: true, force: true })
      await fs.rename(tmp, dir(ref))
      return describe(id, batch)
    } finally { await fs.rm(tmp, { recursive: true, force: true }) }
  })
}

export async function stageAssistantText(scope: AssistantScope, requestId: string, body: string) {
  if (!body.trim() || body.length > 90_000) throw new Error("粘贴资料需包含 1 至 90000 个字符")
  return stageAssistantFiles(scope, requestId, [new File([body], "粘贴资料.txt", { type: "text/plain" })])
}

export async function getAssistantAttachment(scope: AssistantScope, id: string) {
  await writable(scope)
  const ref = key(scope, id)
  const pointer = await kv.get<Submission>(submissionKey(ref))
  if (pointer) {
    const latest = await stored(scope, pointer.requestId)
    if (latest) return describe(id, pointer, latest)
    if (pointer.originalRequestId !== pointer.requestId && await stored(scope, pointer.originalRequestId)) return describe(id, pointer)
  }
  const temporary = await staged(ref)
  if (temporary) return describe(id, temporary)
  throw missingUpload()
}

function result(record: KnowledgeImportRecord): Intake {
  const state = record.status === "completed" ? "completed" : record.status === "review" || record.status === "committing" ? "review" : "running"
  return { state, importId: record.id, progress: record.stage, candidates: record.candidates, approvedCount: record.approvedCount }
}
function request(scope: AssistantScope, importId: string, suffix = "", init?: ConstructorParameters<typeof NextRequest>[1]) {
  const query = new URLSearchParams({ clientId: scope.clientId })
  if (scope.teamId) query.set("teamId", scope.teamId)
  return new NextRequest(`http://localhost/api/knowledge-base/imports/${importId}${suffix}?${query}`, init)
}
function asActor<T>(scope: AssistantScope, traceId: string, fn: () => Promise<T>) {
  return runWithAgentActor({ userId: scope.userId, tokenId: "workspace-assistant", traceId }, fn)
}
async function unpack(response: Response): Promise<KnowledgeImportRecord> {
  const body = await response.json()
  if (!response.ok || !body.import) throw new Error(body.error === "Insufficient credits" ? "积分余额不足" : body.error || "读取资料导入结果失败")
  return body.import
}
async function terminalError(scope: AssistantScope, record: StoredKnowledgeImportRecord) {
  const job = await getBackgroundJobByRequest(scope.userId, "knowledgeImport", record.requestId)
  const restart = job ? (job.status === "failed" || job.status === "cancelled") && job.creditsRefunded === true : !record.backgroundJobId
  return Object.assign(new Error(record.error || record.stage || "资料提炼未完成"), { retryWithNewRequest: restart })
}
async function submit(scope: AssistantScope, ref: string, submission: Submission, original: StoredKnowledgeImportRecord | null) {
  const form = new FormData()
  form.set("clientId", scope.clientId)
  form.set("requestId", submission.requestId)
  if (scope.teamId) form.set("teamId", scope.teamId)
  if (!original && !await staged(ref)) throw missingUpload()
  for (const [index, metadata] of submission.files.entries()) {
    const content = original
      ? (await readKnowledgeImportFile(original, original.files[index].id))?.buffer
      : await fs.readFile(path.join(dir(ref), String(index)))
    if (!content || digest(content) !== metadata.sha256) throw new Error("原始资料已失效，请重新上传")
    form.append("files", new File([new Uint8Array(content)], metadata.name, { type: metadata.type }))
  }
  const { POST } = await import("@/app/api/knowledge-base/imports/route")
  return unpack(await asActor(scope, submission.requestId, () => POST(
    new NextRequest("http://localhost/api/knowledge-base/imports", { method: "POST", body: form }),
  )))
}

// A submitted batch keeps the native import's original file archive as its retry source.
// The short-lived upload directory can then be removed, including after web/worker restarts.
export async function advanceAssistantIntake(scope: AssistantScope, id: string, attemptId = id, maxCredits = estimateFeatureCredits("keywordExtract")): Promise<Intake> {
  await writable(scope)
  if (!/^[\w-]{12,160}$/.test(attemptId)) throw new Error("导入任务编号无效")
  const ref = key(scope, id)
  function checkNewCharge() {
    if (!Number.isFinite(maxCredits) || estimateFeatureCredits("keywordExtract") > maxCredits) {
      throw new Error("现有提取结果已失效或费用已变化，请重新确认提取费用。")
    }
  }
  return withBatch(ref, async () => {
    let submission = await kv.get<Submission>(submissionKey(ref))
    let record = submission ? await stored(scope, submission.requestId) : null
    if (record?.status === "failed" || record?.status === "cancelled") {
      const failure = await terminalError(scope, record)
      if (!submission || submission.attempt === attemptId || submission.previousAttempts.includes(attemptId) || !failure.retryWithNewRequest) throw failure
      checkNewCharge()
      submission = { ...submission, attempt: attemptId, requestId: "intake_" + digest(JSON.stringify([ref, attemptId])), previousAttempts: [...submission.previousAttempts, submission.attempt] }
      record = null
      await kv.set(submissionKey(ref), submission)
    }
    if (!submission) {
      const batch = await staged(ref)
      if (!batch) throw missingUpload()
      const requestId = "intake_" + ref
      submission = { ...batch, attempt: attemptId, requestId, originalRequestId: requestId, previousAttempts: [] }
      // A parse failure that never creates a native import expires with its staged input.
      await kv.set(submissionKey(ref), submission, { ex: 2 * day / 1000 })
    }
    if (!record || (record.status === "queued" && !record.backgroundJobId)) {
      const acceptedJob = record && await getBackgroundJobByRequest(scope.userId, "knowledgeImport", submission.requestId)
      if (!acceptedJob) checkNewCharge()
      const source = record || await stored(scope, submission.originalRequestId)
      try {
        await submit(scope, ref, submission, source)
      } catch (error) {
        const failed = await stored(scope, submission.requestId)
        if (failed) {
          await kv.set(submissionKey(ref), { ...submission, archived: true })
          if (failed.status === "failed" || failed.status === "cancelled") throw await terminalError(scope, failed)
        }
        throw error
      }
      record = await stored(scope, submission.requestId)
      if (!record) throw new Error("未找到刚提交的资料提炼任务")
    }
    if (!submission.archived) await kv.set(submissionKey(ref), { ...submission, archived: true })
    await fs.rm(dir(ref), { recursive: true, force: true })
    if (record.status === "queued" || record.status === "extracting") {
      const { GET } = await import("@/app/api/knowledge-base/imports/[importId]/route")
      const visible = await unpack(await asActor(scope, submission.requestId, () => GET(request(scope, record!.id), { params: Promise.resolve({ importId: record!.id }) })))
      if (visible.status === "failed" || visible.status === "cancelled") throw await terminalError(scope, { ...record, ...visible })
      return result(visible)
    }
    return result(record)
  })
}

export async function commitAssistantIntake(scope: AssistantScope, id: string, selectedIds: string[]): Promise<Intake> {
  await writable(scope)
  const ref = key(scope, id)
  return withBatch(ref, async () => {
    const submission = await kv.get<Submission>(submissionKey(ref))
    const record = submission && await stored(scope, submission.requestId)
    if (!record) throw new Error("尚未找到这批资料的提炼结果")
    if (record.status === "completed") return result(record)
    if (record.status !== "review" && record.status !== "committing") throw new Error("资料还未准备好审核")
    const selection = new Set(selectedIds)
    const candidates = record.candidates.filter(candidate => selection.has(candidate.id) && candidate.selected
      && !candidate.duplicateOf && !candidate.conflictWith?.length && !candidate.issues?.length && candidate.title && candidate.content)
    if (!candidates.length || candidates.length !== selection.size) throw new Error("所选资料存在重复、冲突或待核实内容，请重新核对")
    const { POST } = await import("@/app/api/knowledge-base/imports/[importId]/commit/route")
    const visible = await unpack(await asActor(scope, submission.requestId, () => POST(
      request(scope, record.id, "/commit", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidates: candidates.map(({ id }) => ({ id, selected: true })) }) }),
      { params: Promise.resolve({ importId: record.id }) },
    )))
    return result(visible)
  })
}
