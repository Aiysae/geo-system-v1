import "server-only"
import fs from "node:fs/promises"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { Pool } from "pg"
import { postgresJson } from "@/lib/postgres-json"
import type { GeoWorkflowRun } from "./types"

export const GEO_WORKFLOW_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS geo_workflow_runs_v1 (
 id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, actor_user_id TEXT NOT NULL,
 client_id TEXT NOT NULL, request_id TEXT NOT NULL, data JSONB NOT NULL,
 created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL,
 UNIQUE(actor_user_id, request_id)
);
CREATE INDEX IF NOT EXISTS geo_workflow_runs_v1_client_idx ON geo_workflow_runs_v1(owner_user_id,client_id,created_at DESC);
`
const state = globalThis as typeof globalThis & {
 __geoWorkflowPool?: Pool; __geoWorkflowSchema?: Promise<void>; __geoWorkflowFileQueue?: Promise<unknown>
}
const backend = () => process.env.GEO_WORKFLOW_STORE === "file" ? "file" : process.env.DATABASE_URL ? "postgres" : "file"
function pool() {
 if (!state.__geoWorkflowPool) state.__geoWorkflowPool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3,
   ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: false } : undefined })
 return state.__geoWorkflowPool
}
export async function ensureGeoWorkflowSchema() {
 if (backend() !== "postgres") return
 state.__geoWorkflowSchema ||= pool().query(GEO_WORKFLOW_SCHEMA_SQL).then(() => undefined).catch(error => { state.__geoWorkflowSchema = undefined; throw error })
 await state.__geoWorkflowSchema
}
const file = () => process.env.GEO_WORKFLOW_FILE || (process.env.NODE_ENV === "production" ? "/var/lib/geo-system/geo-workflows.json" : path.join(process.cwd(), ".data/geo-workflows.json"))
async function fileState<T>(action: (runs: Record<string, GeoWorkflowRun>) => T | Promise<T>, write = false): Promise<T> {
 const operation = (state.__geoWorkflowFileQueue || Promise.resolve()).catch(() => undefined).then(async () => {
   // Both the web process and local worker may update the same file.
   await fs.mkdir(path.dirname(file()), { recursive: true })
   const lock=`${file()}.lock`
   let acquired=false
   for(let attempt=0;attempt<100;attempt++) {
     try{await fs.mkdir(lock);acquired=true;break}catch(error){
       if((error as NodeJS.ErrnoException).code!=="EEXIST")throw error
       const stat=await fs.stat(lock).catch(()=>null)
       if(stat&&Date.now()-stat.mtimeMs>30000)await fs.rmdir(lock).catch(()=>undefined)
       await new Promise(resolve=>setTimeout(resolve,50))
     }
   }
   if(!acquired)throw new Error("工作流存储繁忙，请稍后重试")
   try {
   let runs: Record<string, GeoWorkflowRun> = {}
   try { runs = JSON.parse(await fs.readFile(file(), "utf8")) } catch (error) {
     if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
   }
   const result = await action(runs)
   if (write) {
     await fs.mkdir(path.dirname(file()), { recursive: true })
     const temporary = `${file()}.${process.pid}.${randomUUID()}.tmp`
     await fs.writeFile(temporary, JSON.stringify(runs), { mode: 0o600 })
     await fs.rename(temporary, file())
   }
   return structuredClone(result)
   } finally { await fs.rmdir(lock).catch(()=>undefined) }
 })
 state.__geoWorkflowFileQueue = operation.then(() => undefined, () => undefined)
 return operation
}
export async function createStoredWorkflow(run: GeoWorkflowRun): Promise<{ run: GeoWorkflowRun; reused: boolean }> {
 if (backend() === "file") return fileState(runs => {
   const existing = Object.values(runs).find(value => value.actorUserId === run.actorUserId && value.requestId === run.requestId)
   if (existing) return { run: existing, reused: true }
   runs[run.id] = run
   return { run, reused: false }
 }, true)
 await ensureGeoWorkflowSchema()
 const inserted = await pool().query(`INSERT INTO geo_workflow_runs_v1(id,owner_user_id,actor_user_id,client_id,request_id,data,created_at,updated_at)
 VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$7) ON CONFLICT(actor_user_id,request_id) DO NOTHING RETURNING data`,
 [run.id,run.ownerUserId,run.actorUserId,run.clientId,run.requestId,postgresJson(run),run.createdAt])
 if (inserted.rows[0]) return { run: inserted.rows[0].data, reused: false }
 const existing = await pool().query("SELECT data FROM geo_workflow_runs_v1 WHERE actor_user_id=$1 AND request_id=$2", [run.actorUserId,run.requestId])
 return { run: existing.rows[0].data, reused: true }
}
export async function getStoredWorkflow(id: string): Promise<GeoWorkflowRun | null> {
 if (backend() === "file") return fileState(runs => runs[id] || null)
 await ensureGeoWorkflowSchema()
 const result = await pool().query("SELECT data FROM geo_workflow_runs_v1 WHERE id=$1", [id])
 return result.rows[0]?.data || null
}
type WorkflowListScope = {
 teamId?: string
 actorUserId?: string
 from?: string
 until?: string
 before?: Pick<GeoWorkflowRun,"createdAt" | "id">
 limit?: number
}
export async function listStoredWorkflows(ownerUserId: string, clientId: string, scope?: WorkflowListScope): Promise<GeoWorkflowRun[]> {
 const limit = Math.min(100, Math.max(1, scope?.limit || 100))
 if (backend() === "file") return fileState(runs => Object.values(runs)
   .filter(run => run.ownerUserId === ownerUserId && run.clientId === clientId && (!scope || (
     run.teamId === scope.teamId && (!scope.actorUserId || run.actorUserId === scope.actorUserId)
     && (!scope.from || Date.parse(run.createdAt) >= Date.parse(scope.from))
     && (!scope.until || Date.parse(run.createdAt) < Date.parse(scope.until))
     && (!scope.before || run.createdAt < scope.before.createdAt || (run.createdAt === scope.before.createdAt && run.id < scope.before.id))
   )))
   .sort((a,b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)).slice(0,limit))
 await ensureGeoWorkflowSchema()
 const result = await pool().query(`SELECT data FROM geo_workflow_runs_v1
   WHERE owner_user_id=$1 AND client_id=$2
   AND (NOT $3::boolean OR data->>'teamId' IS NOT DISTINCT FROM $4::text)
   AND ($5::text IS NULL OR actor_user_id=$5)
   AND ($6::timestamptz IS NULL OR created_at >= $6)
   AND ($7::timestamptz IS NULL OR created_at < $7)
   AND ($8::timestamptz IS NULL OR (created_at,id) < ($8::timestamptz,$9::text))
   ORDER BY created_at DESC, id DESC LIMIT $10`,
 [ownerUserId,clientId,Boolean(scope),scope?.teamId,scope?.actorUserId,scope?.from,scope?.until,scope?.before?.createdAt,scope?.before?.id,limit])
 return result.rows.map(row => row.data)
}
export async function listPendingWorkflows(): Promise<GeoWorkflowRun[]> {
 const pending = ["queued", "running", "waiting", "cancelling"]
 const recoverable = ["paused", "blocked", "failed"]
 if (backend() === "file") return fileState(runs => Object.values(runs).filter(run => pending.includes(run.status) || (run.mandate && recoverable.includes(run.status))))
 await ensureGeoWorkflowSchema()
 const result = await pool().query("SELECT data FROM geo_workflow_runs_v1 WHERE data->>'status'=ANY($1::text[]) OR (data ? 'mandate' AND data->>'status'=ANY($2::text[])) ORDER BY updated_at LIMIT 1000", [pending, recoverable])
 return result.rows.map(row => row.data)
}
export async function mutateWorkflow<T>(id: string, action: (run: GeoWorkflowRun) => T): Promise<{ run: GeoWorkflowRun; result: T } | null> {
 if (backend() === "file") return fileState(runs => {
   const run = runs[id]; if (!run) return null
   const result = action(run); run.updatedAt = new Date().toISOString()
   return { run, result }
 }, true)
 await ensureGeoWorkflowSchema()
 const db = await pool().connect()
 try {
   await db.query("BEGIN")
   const selected = await db.query("SELECT data FROM geo_workflow_runs_v1 WHERE id=$1 FOR UPDATE", [id])
   if (!selected.rows[0]) { await db.query("ROLLBACK"); return null }
   const run = selected.rows[0].data as GeoWorkflowRun
   const result = action(run); run.updatedAt = new Date().toISOString()
   await db.query("UPDATE geo_workflow_runs_v1 SET data=$2::jsonb,updated_at=$3 WHERE id=$1", [id,postgresJson(run),run.updatedAt])
   await db.query("COMMIT")
   return { run, result }
 } catch (error) { await db.query("ROLLBACK").catch(() => undefined); throw error }
 finally { db.release() }
}
export async function closeGeoWorkflowStore() {
 await state.__geoWorkflowPool?.end(); state.__geoWorkflowPool = undefined; state.__geoWorkflowSchema = undefined
}
