import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto"
import { chmodSync, closeSync, existsSync, mkdirSync, openSync } from "node:fs"
import path from "node:path"
import { digest, OfficialError, subjectFor, videoCaptionLimit, videoLimit, type VideoGrant, type VerifiedIdentity } from "./provider"

export type Workspace = { owner: string; client: string; actor: string; team: string }
type DbValue = string | number | null
type Stmt = { get(...p: DbValue[]): DbRow | undefined; all(...p: DbValue[]): DbRow[]; run(...p: DbValue[]): {changes: number | bigint} }
type DbRow = Record<string, DbValue>
type DB = { exec(s: string): void; prepare(s: string): Stmt; close(): void }
function driver() {
  const [major,minor] = process.versions.node.split(".").map(Number)
  if (major < 22 || (major === 22 && minor < 13)) return undefined
  // Web installations on Node 20 keep the old publishing service; never import node:sqlite at module load.
  return (process as unknown as {getBuiltinModule?: (s: string) => {DatabaseSync?: new (file: string) => DB}|undefined}).getBuiltinModule?.("node:sqlite")?.DatabaseSync
}
export function runtimeSupported() { return Boolean(driver()) }
export const directory = () => path.join(process.env.GEO_OFFICIAL_AUTH_DATA_DIR || process.env.LOCAL_PUBLISHER_DATA_DIR ||
  (process.env.NODE_ENV === "production" ? "/var/lib/geo-system/local-publishing" : path.join(process.cwd(), ".data/local-publishing")), "official-auth")
const unaffected = () => new OfficialError("授权记录不存在、已失效或不属于当前操作", 409)
const sid = (s: Workspace) => [s.owner,s.client,s.actor,s.team]
const clientScope = "owner=? AND client=?"
const actorScope = clientScope+" AND actor=? AND team=?"
export const TTL = 10*60*1000
const queueTTL = 24*60*60*1000
const leaseTTL = 4*60*1000
export type Visibility = 0 | 1 | 2
type JobState = "queued" | "uploading" | "submitting" | "submitted" | "blocked" | "needs_review"
export type VideoJob = Workspace & {id:string; account:string; app:string; subject:string; lease:string; version:number; caption:string; visibility:Visibility; video:Buffer}
type GrantRow = {id:string;app:string;subject:string;owner:string;client:string;version:number;revision:number}
const seal = (key:Buffer, aad:string, data:Buffer) => {
  const iv=randomBytes(12), c=createCipheriv("aes-256-gcm",key,iv)
  c.setAAD(Buffer.from(aad))
  return Buffer.concat([iv,c.update(data),c.final(),c.getAuthTag()]).toString("base64")
}
const unseal = (key:Buffer,aad:string,value:string) => {
  const b=Buffer.from(value,"base64"),d=createDecipheriv("aes-256-gcm",key,b.subarray(0,12))
  d.setAAD(Buffer.from(aad));d.setAuthTag(b.subarray(-16))
  return Buffer.concat([d.update(b.subarray(12,-16)),d.final()])
}
const aadFor = (kind:string,...ids:DbValue[])=>JSON.stringify(["douyin",kind,...ids])
const nowISO=(value:DbValue)=>new Date(Number(value)).toISOString()
const mediaType=(b:Buffer)=>b.length>=16&&b.toString("ascii",4,8)==="ftyp"&&
  b.readUInt32BE(0)>=16&&b.readUInt32BE(0)<=b.length&&!["qt  ","avif","mif1","heic"].includes(b.toString("ascii",8,12))


export class IdentityStore {
  readonly db: DB
  private lastPrune = -Infinity
  constructor(dir: string, readonly clock: () => number = Date.now) {
    const Driver = driver()
    if (!Driver) throw new OfficialError("当前服务尚未启用官网授权存储", 503)
    mkdirSync(dir,{recursive:true,mode:0o700})
    const file = path.join(dir,"identities.sqlite")
    closeSync(openSync(file,"a",0o600)); chmodSync(file,0o600)
    this.db = new Driver(file)
    this.db.exec(`PRAGMA busy_timeout=2500; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS identities(id TEXT PRIMARY KEY,owner TEXT NOT NULL,client TEXT NOT NULL,app TEXT NOT NULL,subject TEXT NOT NULL,
        name TEXT NOT NULL,hint TEXT NOT NULL,verified INTEGER NOT NULL,version INTEGER NOT NULL DEFAULT 1,UNIQUE(app,subject));
      CREATE INDEX IF NOT EXISTS identities_client ON identities(owner,client);
      CREATE TABLE IF NOT EXISTS intents(id TEXT PRIMARY KEY,owner TEXT NOT NULL,client TEXT NOT NULL,actor TEXT NOT NULL,team TEXT NOT NULL,
        app TEXT NOT NULL,state_hash TEXT UNIQUE NOT NULL,expires INTEGER NOT NULL,status TEXT NOT NULL,target TEXT,version INTEGER,
        subject TEXT,name TEXT,hint TEXT,message TEXT);
      CREATE INDEX IF NOT EXISTS intents_actor ON intents(owner,client,actor,team);
      CREATE INDEX IF NOT EXISTS intents_expiry ON intents(expires);
      CREATE TABLE IF NOT EXISTS official_attempts(id TEXT PRIMARY KEY,provider TEXT NOT NULL,app TEXT NOT NULL,kind TEXT NOT NULL,
        started_ms INTEGER NOT NULL,expires_ms INTEGER NOT NULL,outcome TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS official_attempts_time ON official_attempts(started_ms);
      CREATE TABLE IF NOT EXISTS dy_intent_grants(intent TEXT PRIMARY KEY REFERENCES intents(id) ON DELETE CASCADE, blob TEXT);
      CREATE TABLE IF NOT EXISTS dy_grants(account TEXT PRIMARY KEY REFERENCES identities(id) ON DELETE CASCADE,
        blob TEXT NOT NULL, revision INTEGER NOT NULL, usable_until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS dy_jobs(id TEXT PRIMARY KEY,owner TEXT NOT NULL,client TEXT NOT NULL,actor TEXT NOT NULL,team TEXT NOT NULL,
        account TEXT NOT NULL,app TEXT NOT NULL,subject TEXT NOT NULL,account_version INTEGER NOT NULL,request_key TEXT NOT NULL,fingerprint TEXT NOT NULL,
        name TEXT NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,status TEXT NOT NULL,
        caption TEXT,visibility INTEGER NOT NULL,video TEXT,lease TEXT,lease_until INTEGER,error TEXT,receipt TEXT,
        UNIQUE(owner,client,request_key));
      CREATE INDEX IF NOT EXISTS dy_jobs_pick ON dy_jobs(app,status,created);
      CREATE INDEX IF NOT EXISTS dy_jobs_client ON dy_jobs(owner,client,created);
      CREATE INDEX IF NOT EXISTS dy_jobs_account ON dy_jobs(account,status);`)
    this.prune()
  }
  close() { this.db.close() }
  private prune(){
    const t=this.clock()
    if(t-this.lastPrune < 3_600_000) return
    this.db.prepare("DELETE FROM intents WHERE expires<=?").run(t)
    this.db.prepare("DELETE FROM official_attempts WHERE started_ms<?").run(t-90*86_400_000)
    this.db.prepare("DELETE FROM dy_jobs WHERE updated<? AND status IN ('submitted','blocked','needs_review')").run(t-90*86_400_000)
    this.lastPrune=t
  }
  private outcome(id:string,value:"confirmed"|"failed"|"denied"|"cancelled"){
    this.db.prepare("UPDATE official_attempts SET outcome=? WHERE id=? AND outcome='started'").run(value,id)
  }
  private txn<T>(fn:()=>T): T {
    this.db.exec("BEGIN IMMEDIATE")
    try { const v=fn(); this.db.exec("COMMIT"); return v } catch(e){this.db.exec("ROLLBACK");throw e}
  }
  list(s:Workspace, includeIntents:boolean, videoApp?:string) {
    this.prune()
    const accounts = this.db.prepare(`SELECT id,name,hint,verified,app,g.usable_until FROM identities LEFT JOIN dy_grants g ON g.account=identities.id WHERE ${clientScope} ORDER BY verified DESC,id`).all(s.owner,s.client).map(r=>({
      id:r.id,name:r.name,hint:r.hint,verifiedAt:new Date(Number(r.verified)).toISOString(),capability:r.app===videoApp&&Number(r.usable_until)>this.clock()?"video" as const:"identity" as const,
    }))
    const rows=includeIntents?this.db.prepare(`SELECT id,name,hint,target,status,message,expires,EXISTS(SELECT 1 FROM dy_intent_grants d WHERE d.intent=intents.id) AS video FROM intents WHERE ${actorScope} AND expires>? ORDER BY rowid DESC`).all(...sid(s),this.clock()):[]
    return {accounts,pending:rows.filter(r=>r.status==="pending").map(r=>({id:r.id,name:r.name,hint:r.hint,reauthId:r.target,...(r.video?{video:true}:{})})),
      attempts:rows.map(r=>({id:r.id,status:r.status==="exchanging"?"waiting":r.status,message:r.message||undefined,expiresAt:new Date(Number(r.expires)).toISOString()}))}
  }
  start(s:Workspace, app:string, target:string|null, video = false) {
    this.prune()
    return this.txn(()=>{
      const now=this.clock(), expires=now+TTL
      this.db.prepare("DELETE FROM intents WHERE expires<=?").run(now)
      const n=this.db.prepare(`SELECT count(*) AS n FROM intents WHERE ${actorScope}`).get(...sid(s))
      if(Number(n?.n)>=12) throw new OfficialError("同时授权请求过多，请先关闭旧请求或稍后再试",429)
      const binding=target?this.db.prepare(`SELECT app,version FROM identities WHERE id=? AND ${clientScope}`).get(target,s.owner,s.client):undefined
      if(target&&(!binding || binding.app!==app))throw unaffected()
      const state=randomBytes(32).toString("base64url"), requestId=randomUUID()
      this.db.prepare("INSERT INTO intents (id,owner,client,actor,team,app,state_hash,expires,status,target,version) VALUES (?,?,?,?,?,?,?,?,'waiting',?,?)")
        .run(requestId,...sid(s),app,digest(state),expires,target,binding?.version??null)
      if(video)this.db.prepare("INSERT INTO dy_intent_grants(intent) VALUES (?)").run(requestId)
      this.db.prepare("INSERT INTO official_attempts(id,provider,app,kind,started_ms,expires_ms,outcome) VALUES (?,'douyin',?,?,?,?,'started')").run(requestId,app,target?"reauth":"add",now,expires)
      return {state,requestId,expiresAt:new Date(expires).toISOString()}
    })
  }
  claim(state:string, app:string) {
    if(!/^[\w-]{43}$/.test(state))throw unaffected()
    const row=this.db.prepare("UPDATE intents SET status='exchanging' WHERE state_hash=? AND app=? AND expires>? AND status='waiting' RETURNING id,owner,client,actor,team")
      .get(digest(state),app,this.clock())
    if(!row)throw unaffected()
    const video=!!this.db.prepare("SELECT 1 FROM dy_intent_grants WHERE intent=?").get(row.id)
    return {id:String(row.id),owner:String(row.owner),client:String(row.client),actor:String(row.actor),team:String(row.team),...(video?{video:true}:{})}
  }
  fail(id:string,message:string,denied=false){
    this.txn(()=>{
      if(this.db.prepare("UPDATE intents SET status='failed',message=? WHERE id=? AND status='exchanging'").run(message,id).changes) {
        this.db.prepare("DELETE FROM dy_intent_grants WHERE intent=?").run(id)
        this.outcome(id,denied?"denied":"failed")
      }
    })
  }
  private eligible(row:DbRow,subject:string) {
    const existing=this.db.prepare("SELECT id,owner,client,version FROM identities WHERE app=? AND subject=?").get(row.app,subject)
    if(row.target && (!existing || existing.id!==row.target || existing.version!==row.version || existing.owner!==row.owner || existing.client!==row.client))
      throw new OfficialError("不是原账号或记录已变，请切回原账号重新授权",409)
    if(!row.target && existing) throw new OfficialError("该身份不能重复绑定。请切换账号，或从已有账号发起重授",409)
  }
  stage(id:string, v:VerifiedIdentity, video?:{key:Buffer;grant:VideoGrant}) {
    this.txn(()=>{
      const row=this.db.prepare("SELECT * FROM intents WHERE id=? AND status='exchanging' AND expires>?").get(id,this.clock())
      if(!row)throw unaffected()
      this.eligible(row,v.subject)
      const mustGrant=!!this.db.prepare("SELECT 1 FROM dy_intent_grants WHERE intent=?").get(id)
      if(mustGrant!==!!video||video&&subjectFor(String(row.app),video.grant.openId)!==v.subject)throw unaffected()
      if(video)this.db.prepare("UPDATE dy_intent_grants SET blob=? WHERE intent=?").run(
        seal(video.key,aadFor("intent",row.app,row.owner,row.client,id,v.subject),Buffer.from(JSON.stringify(video.grant))),id)
      this.db.prepare("UPDATE intents SET status='pending',subject=?,name=?,hint=? WHERE id=?").run(v.subject,v.name,v.hint,id)
    })
  }
  confirm(s:Workspace,id:string,app:string,key:Buffer|null=null) {
    try { this.txn(()=>{
      const row=this.db.prepare(`SELECT * FROM intents WHERE id=? AND ${actorScope} AND app=? AND status='pending' AND expires>?`).get(id,...sid(s),app,this.clock())
      if(!row || !row.subject)throw unaffected()
      this.eligible(row,String(row.subject))
      const pending=this.db.prepare("SELECT blob FROM dy_intent_grants WHERE intent=?").get(id)
      let grant:VideoGrant|undefined
      if(pending){
        if(!key||!pending.blob)throw unaffected()
        grant=JSON.parse(unseal(key,aadFor("intent",app,s.owner,s.client,id,row.subject),String(pending.blob)).toString("utf8"))
        if(!grant||subjectFor(app,grant.openId)!==row.subject||grant.accessUntil<=this.clock())throw unaffected()
      }
      const account=row.target?String(row.target):randomUUID()
      if(row.target) this.db.prepare("UPDATE identities SET name=?,hint=?,verified=?,version=version+1 WHERE id=?").run(row.name,row.hint,this.clock(),row.target)
      else {
        if(Number(this.db.prepare("SELECT count(*) AS n FROM identities WHERE owner=?").get(s.owner)?.n)>=100)throw new OfficialError("该工作区已达官网账号记录上限",409)
        this.db.prepare("INSERT INTO identities(id,owner,client,app,subject,name,hint,verified) VALUES (?,?,?,?,?,?,?,?)").run(account,s.owner,s.client,app,row.subject,row.name,row.hint,this.clock())
      }
      if(grant&&key)this.putGrant(key,{id:account,app,subject:String(row.subject),owner:s.owner,client:s.client},grant)
      this.db.prepare("DELETE FROM intents WHERE id=?").run(id)
      this.outcome(id,"confirmed")
    }) }catch(e){
      if(e instanceof OfficialError && e.status===409)this.txn(()=>{
        const changed=this.db.prepare(`UPDATE intents SET status='failed',message=? WHERE id=? AND ${actorScope} AND app=? AND status='pending' AND expires>?`).run(e.message,id,...sid(s),app,this.clock()).changes
        if(changed){
          this.db.prepare("DELETE FROM dy_intent_grants WHERE intent=?").run(id)
          this.outcome(id,"failed")
        }
      })
      throw e
    }
  }
  dismiss(s:Workspace,id:string) {
    this.txn(()=>{
      const row=this.db.prepare(`DELETE FROM intents WHERE id=? AND ${actorScope} RETURNING status,expires`).get(id,...sid(s))
      if(!row)throw unaffected()
      if(row.status!=="failed" && Number(row.expires)>this.clock())this.outcome(id,"cancelled")
    })
  }
  remove(s:Workspace,id:string) {
    this.txn(()=>{
      const row=this.db.prepare(`DELETE FROM identities WHERE id=? AND ${clientScope} RETURNING subject`).get(id,s.owner,s.client)
      if(!row)throw unaffected()
      this.db.prepare(`DELETE FROM intents WHERE ${clientScope} AND (target=? OR subject=?)`).run(s.owner,s.client,id,row.subject)
      this.db.prepare("UPDATE dy_jobs SET status='blocked',error='account_removed',updated=?,caption=NULL,video=NULL,lease=NULL,lease_until=NULL WHERE account=? AND status IN ('queued','uploading')").run(this.clock(),id)
    })
  }
  private grantAad(a:Omit<GrantRow,"version"|"revision">) { return aadFor("grant",a.app,a.owner,a.client,a.id,a.subject) }
  private putGrant(key:Buffer,a:Omit<GrantRow,"version"|"revision">,g:VideoGrant) {
    this.db.prepare(`INSERT INTO dy_grants(account,blob,revision,usable_until) VALUES (?,?,1,?)
      ON CONFLICT(account) DO UPDATE SET blob=excluded.blob,revision=dy_grants.revision+1,usable_until=excluded.usable_until`)
      .run(a.id,seal(key,this.grantAad(a),Buffer.from(JSON.stringify(g))),Math.max(g.accessUntil,g.refreshUntil))
  }
  cancelVideo(s:Workspace,id:string) {
    const changed=this.db.prepare(`UPDATE dy_jobs SET status='blocked',error='cancelled',updated=?,caption=NULL,video=NULL,lease=NULL,lease_until=NULL
      WHERE id=? AND owner=? AND client=? AND status IN ('queued','uploading')`).run(this.clock(),id,s.owner,s.client)
    if(!changed.changes)throw new OfficialError("投稿已进入平台处理、已结束或不属于当前客户",409)
  }
  videoStatus(s:Workspace) {
    return this.db.prepare("SELECT id,account,name,status,created,updated,error,receipt FROM dy_jobs WHERE owner=? AND client=? ORDER BY created DESC,id LIMIT 25")
      .all(s.owner,s.client).map(r=>({id:r.id,account:r.account,name:r.name,status:r.status,createdAt:nowISO(r.created),updatedAt:nowISO(r.updated),
        error:r.error,receipt:r.receipt}))
  }
  enqueueVideo(s:Workspace,app:string,key:Buffer,input:{account:string;requestKey:string;caption:string;visibility:Visibility;video:Buffer}) {
    this.prune()
    const {account,requestKey,caption,visibility,video}=input
    if(!mediaType(video)||video.length>videoLimit||Array.from(caption).length>videoCaptionLimit||!caption.trim()||![0,1,2].includes(visibility))
      throw new OfficialError("请选择不超过 16 MB 的 MP4，并填写 1–1000 字的文案",400)
    const fingerprint=createHash("sha256").update(JSON.stringify([app,account,caption,visibility])).update(video).digest("hex")
    return this.txn(()=>{
      const binding=this.db.prepare(`SELECT i.id,i.subject,i.version,i.name,g.usable_until FROM identities i LEFT JOIN dy_grants g ON g.account=i.id
        WHERE i.id=? AND i.owner=? AND i.client=? AND i.app=?`).get(account,s.owner,s.client,app)
      if(!binding)throw new OfficialError("该账号不属于此客户或此平台应用",404)
      const last=this.db.prepare("SELECT id,fingerprint FROM dy_jobs WHERE owner=? AND client=? AND request_key=?").get(s.owner,s.client,requestKey)
      if(last){
        if(last.fingerprint!==fingerprint)throw new OfficialError("原投稿请求的内容已变化，请重新确认",409)
        return {id:String(last.id)}
      }
      const now=this.clock()
      if(!binding.usable_until||Number(binding.usable_until)<=now)throw new OfficialError("此账号的发视频授权已失效，请先重新授权",409)
      const queue = this.db.prepare(`SELECT count(*) AS total, sum(CASE WHEN account=? THEN 1 ELSE 0 END) AS mine
        FROM dy_jobs WHERE status IN ('queued','uploading','submitting')`).get(account)
      if(Number(queue?.total)>=16||Number(queue?.mine)>=4)throw new OfficialError("投稿队列暂满，请稍后再试",429)
      const id=randomUUID()
      this.db.prepare(`INSERT INTO dy_jobs(id,owner,client,actor,team,account,app,subject,account_version,request_key,fingerprint,name,created,updated,status,caption,visibility,video)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'queued',?,?,?)`)
        .run(id,...sid(s),account,app,binding.subject,binding.version,requestKey,fingerprint,binding.name,now,now,
          seal(key,aadFor("caption",app,s.owner,s.client,account,id),Buffer.from(caption)),visibility,
          seal(key,aadFor("video",app,s.owner,s.client,account,id),video))
      return {id}
    })
  }
  claimVideo(app:string,key:Buffer):VideoJob|undefined {
    return this.txn(()=>{
      const now=this.clock()
      this.db.prepare(`UPDATE dy_jobs SET status=CASE WHEN status='submitting' THEN 'needs_review' ELSE 'blocked' END,updated=?,
        video=NULL,caption=NULL,lease=NULL,lease_until=NULL,error=CASE WHEN status='submitting' THEN 'unknown_submission' ELSE 'expired_queue' END
        WHERE (status='queued' AND created<=?) OR (status IN ('uploading','submitting') AND lease_until<=?)`).run(now,now-queueTTL,now)
      const head=this.db.prepare(`SELECT j.id FROM dy_jobs j WHERE j.app=? AND j.status='queued' AND NOT EXISTS
        (SELECT 1 FROM dy_jobs active WHERE active.account=j.account AND active.status IN ('uploading','submitting'))
        ORDER BY j.created,j.id LIMIT 1`).get(app)
      if(!head)return
      const lease=randomUUID()
      const r=this.db.prepare(`UPDATE dy_jobs SET status='uploading',updated=?,lease=?,lease_until=? WHERE id=? AND status='queued'
        RETURNING *`).get(now,lease,now+leaseTTL,head.id)
      if(!r)return
      const job={id:String(r.id),owner:String(r.owner),client:String(r.client),actor:String(r.actor),team:String(r.team),
        account:String(r.account),app,subject:String(r.subject),lease,version:Number(r.account_version),visibility:Number(r.visibility) as Visibility}
      try {
        return {...job,caption:unseal(key,aadFor("caption",r.app,r.owner,r.client,r.account,r.id),String(r.caption)).toString("utf8"),
          video:unseal(key,aadFor("video",r.app,r.owner,r.client,r.account,r.id),String(r.video))}
      } catch {
        this.finishVideo(job,"blocked","storage_key_mismatch")
      }
    })
  }
  videoGrant(j:Pick<VideoJob,"id"|"account"|"app"|"subject"|"owner"|"client"|"version"|"lease">,key:Buffer) {
    const r=this.db.prepare(`SELECT g.blob,g.revision FROM dy_grants g JOIN identities i ON i.id=g.account
      JOIN dy_jobs j ON i.id=j.account AND j.id=? AND j.lease=? AND j.lease_until>? AND j.status IN ('uploading','submitting')
      WHERE i.id=? AND i.owner=? AND i.client=? AND i.app=? AND i.subject=? AND i.version=?`).get(j.id,j.lease,this.clock(),j.account,j.owner,j.client,j.app,j.subject,j.version)
    if(!r)return null
    const grant:VideoGrant=JSON.parse(unseal(key,this.grantAad({id:j.account,app:j.app,owner:j.owner,client:j.client,subject:j.subject}),String(r.blob)).toString("utf8"))
    if(subjectFor(j.app,grant.openId)!==j.subject)return null
    return {grant,revision:Number(r.revision)}
  }
  refreshVideoGrant(j:VideoJob,key:Buffer,revision:number,g:VideoGrant) {
    if(subjectFor(j.app,g.openId)!==j.subject)return false
    return this.txn(()=>{
      const old=this.videoGrant(j,key)
      if(!old||old.revision!==revision)return false
      this.putGrant(key,{id:j.account,app:j.app,subject:j.subject,owner:j.owner,client:j.client},g)
      return true
    })
  }
  invalidateVideoGrant(j:VideoJob,key:Buffer,revision:number) {
    this.txn(()=>{
      if(this.videoGrant(j,key)?.revision===revision)this.db.prepare("DELETE FROM dy_grants WHERE account=?").run(j.account)
    })
  }
  beginSubmission(j:VideoJob, key:Buffer, revision:number) {
    return this.txn(()=>{
      if(this.videoGrant(j,key)?.revision!==revision)return false
      const now=this.clock()
      return Number(this.db.prepare("UPDATE dy_jobs SET status='submitting',updated=?,lease_until=?,video=NULL,caption=NULL WHERE id=? AND lease=? AND status='uploading' AND lease_until>?")
        .run(now,now+leaseTTL,j.id,j.lease,now).changes)===1
    })
  }
  finishVideo(j:Pick<VideoJob,"id"|"lease">,status:Extract<JobState,"submitted"|"blocked"|"needs_review">,error:string|null,receipt:string|null=null) {
    this.db.prepare(`UPDATE dy_jobs SET status=?,updated=?,error=?,receipt=?,video=NULL,caption=NULL,lease=NULL,lease_until=NULL
      WHERE id=? AND lease=? AND status IN ('uploading','submitting')`).run(status,this.clock(),error,receipt,j.id,j.lease)
  }
}
const cache=globalThis as typeof globalThis & {__geoOfficialIdentity?: IdentityStore}
export function existingStore(create:boolean) {
  if(cache.__geoOfficialIdentity)return cache.__geoOfficialIdentity
  const dir=directory()
  if(!create && !existsSync(path.join(dir,"identities.sqlite")))return null
  return cache.__geoOfficialIdentity=new IdentityStore(dir)
}
