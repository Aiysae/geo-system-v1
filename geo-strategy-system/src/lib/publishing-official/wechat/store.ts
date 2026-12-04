import { chmodSync, closeSync, existsSync, mkdirSync, openSync } from "node:fs"
import path from "node:path"
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto"
type SQLValue=string|number|null
type SQLRow=Record<string,SQLValue>
type Statement={get(...v:SQLValue[]):SQLRow|undefined;all(...v:SQLValue[]):SQLRow[];run(...v:SQLValue[]):{changes:number|bigint}}
type Database={exec(sql:string):void;prepare(sql:string):Statement;close():void}
type DatabaseCtor=new(file:string)=>Database
import { digest, OfficialError } from "../provider"
import { directory, runtimeSupported, type Workspace } from "../store"
import { scopeAllows, type Content, type Grant, type Mode, type WechatConfig, type WechatEvent } from "./protocol"

const scoped="owner=? AND client=?"
const actorScope=scoped+" AND actor=? AND team=?"
const actor=(s:Workspace)=>[s.owner,s.client,s.actor,s.team]
const reject=()=>new OfficialError("账号或申请不存在、已失效或不属此客户",409)
const expiry=10*60_000
const leaseMs=90_000
type Key={id:string;owner:string;client:string;actor:string;team:string}
type Binding={id:string;owner:string;client:string;subject:string;display:string;blob:string|null;revision:number;granted_at:number;until:number;scopes:string}
type Intent=Key&{expires:number;status:string;target:string|null;revision:number|null;blob:string|null;display:string|null;subject:string|null;observed:number|null}
export type Phase="upload"|"draft"|"submit"|"status"
export type Job=Key&{account:string;mode:Mode;digest:string;blob:string;title:string;display:string;due:number;next:number;status:string;phase:Phase;scope_label?:string;
  cover_id:string|null;draft_id:string|null;publish_id:string|null;receipt:string|null;fence:string|null;expires:number|null;sent:number;checks:number;message:string|null}
type Component={access:string;until:number}
type Transition=Partial<Pick<Job,"status"|"phase"|"cover_id"|"draft_id"|"publish_id"|"receipt"|"checks"|"next"|"message">>

function getDriver(){
  return (process as unknown as {getBuiltinModule?: (name:string)=>{DatabaseSync:DatabaseCtor}}).getBuiltinModule?.("node:sqlite")?.DatabaseSync
}
export class WechatStore{
  readonly db:Database
  private maintained=-Infinity
  constructor(dir:string,readonly cfg:WechatConfig,readonly clock:()=>number=Date.now){
    const Driver=getDriver()
    if(!runtimeSupported()||!Driver)throw new OfficialError("当前服务未启用官网分发存储",503)
    mkdirSync(dir,{recursive:true,mode:0o700})
    const f=path.join(dir,"wechat-delivery.sqlite")
    closeSync(openSync(f,"a",0o600));chmodSync(f,0o600)
    this.db=new Driver(f)
    this.db.exec("PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON; PRAGMA foreign_keys=ON;")
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS wc_secrets (app TEXT NOT NULL, name TEXT NOT NULL, at INTEGER NOT NULL, blob TEXT NOT NULL, PRIMARY KEY(app,name));"+
      "CREATE TABLE IF NOT EXISTS wc_locks (key TEXT PRIMARY KEY, owner TEXT NOT NULL, until INTEGER NOT NULL);"+
      "CREATE TABLE IF NOT EXISTS wc_intents (id TEXT PRIMARY KEY, app TEXT NOT NULL, owner TEXT NOT NULL, client TEXT NOT NULL, actor TEXT NOT NULL, team TEXT NOT NULL, hash TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL, status TEXT NOT NULL, target TEXT, revision INTEGER, subject TEXT, display TEXT, observed INTEGER, blob TEXT);"+
      "CREATE INDEX IF NOT EXISTS wc_intents_scope ON wc_intents(app,owner,client,actor,team,expires);"+
      "CREATE TABLE IF NOT EXISTS wc_bindings (id TEXT PRIMARY KEY, app TEXT NOT NULL, owner TEXT NOT NULL, client TEXT NOT NULL, subject TEXT NOT NULL, display TEXT NOT NULL, blob TEXT, revision INTEGER NOT NULL, granted_at INTEGER NOT NULL, until INTEGER NOT NULL, scopes TEXT NOT NULL, UNIQUE(app,subject));"+
      "CREATE INDEX IF NOT EXISTS wc_bindings_scope ON wc_bindings(app,owner,client);"+
      "CREATE TABLE IF NOT EXISTS wc_events (app TEXT NOT NULL, subject TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(app,subject));"+
      "CREATE TABLE IF NOT EXISTS wc_jobs (id TEXT PRIMARY KEY, app TEXT NOT NULL, owner TEXT NOT NULL, client TEXT NOT NULL, actor TEXT NOT NULL, team TEXT NOT NULL, account TEXT NOT NULL, request TEXT NOT NULL, digest TEXT NOT NULL, blob TEXT NOT NULL, title TEXT NOT NULL, display TEXT NOT NULL, mode TEXT NOT NULL, due INTEGER NOT NULL, next INTEGER NOT NULL, status TEXT NOT NULL, phase TEXT NOT NULL, cover_id TEXT, draft_id TEXT, publish_id TEXT, receipt TEXT, fence TEXT, expires INTEGER, sent INTEGER NOT NULL DEFAULT 0, checks INTEGER NOT NULL DEFAULT 0, message TEXT, created INTEGER NOT NULL, UNIQUE(app,owner,client,request));"+
      "CREATE INDEX IF NOT EXISTS wc_jobs_queue ON wc_jobs(app,status,next,account);"+
      "CREATE INDEX IF NOT EXISTS wc_jobs_scope ON wc_jobs(app,owner,client,created);")
  }
  private cleanup(){
    const now=this.clock()
    if(now-this.maintained<60_000)return
    this.db.prepare("DELETE FROM wc_intents WHERE app=? AND expires<=?").run(this.cfg.app,now)
    this.maintained=now
  }
  close(){this.db.close()}
  private seal(u:string,v:unknown){
    const iv=randomBytes(12),c=createCipheriv("aes-256-gcm",this.cfg.key,iv)
    c.setAAD(Buffer.from(this.cfg.app+"|"+u))
    return Buffer.concat([iv,c.update(JSON.stringify(v),"utf-8"),c.final(),c.getAuthTag()]).toString("base64")
  }
  private open<T>(u:string,value:string):T{
    const b=Buffer.from(value,"base64"), d=createDecipheriv("aes-256-gcm",this.cfg.key,b.subarray(0,12))
    d.setAAD(Buffer.from(this.cfg.app+"|"+u));d.setAuthTag(b.subarray(-16))
    return JSON.parse(Buffer.concat([d.update(b.subarray(12,-16)),d.final()]).toString()) as T
  }
  private tx<T>(f:()=>T):T{
    this.db.exec("BEGIN IMMEDIATE")
    try{const v=f();this.db.exec("COMMIT");return v}catch(e){this.db.exec("ROLLBACK");throw e}
  }
  private grantKey(id:string,owner:string,client:string){return JSON.stringify(["grant",id,owner,client])}
  private intentKey(v:Key){return JSON.stringify(["intent",v.id,...actor(v)])}
  private jobKey(v:Pick<Job,"id"|"owner"|"client"|"account">){return JSON.stringify(["job",v.id,v.owner,v.client,v.account])}
  private inactiveSince(subject:string){return Number(this.db.prepare("SELECT at FROM wc_events WHERE app=? AND subject=?").get(this.cfg.app,subject)?.at||0)}
  ticket(){
    const a=this.db.prepare("SELECT at,blob FROM wc_secrets WHERE app=? AND name='ticket'").get(this.cfg.app)
    return a&&Number(a.at)>this.clock()-11*3600_000?this.open<string>("ticket",String(a.blob)):null
  }
  component(){
    const a=this.db.prepare("SELECT blob FROM wc_secrets WHERE app=? AND name='component'").get(this.cfg.app)
    return a?this.open<Component>("component",String(a.blob)):null
  }
  saveComponent(v:Component){
    this.db.prepare("INSERT INTO wc_secrets VALUES (?,'component',?,?) ON CONFLICT(app,name) DO UPDATE SET at=excluded.at,blob=excluded.blob WHERE excluded.at>=wc_secrets.at")
      .run(this.cfg.app,v.until,this.seal("component",v))
  }
  forgetComponent(){
    this.db.prepare("DELETE FROM wc_secrets WHERE app=? AND name='component'").run(this.cfg.app)
  }
  lock(name:string){
    const id=randomUUID(),key=this.cfg.app+":"+name
    const n=this.db.prepare("INSERT INTO wc_locks VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET owner=excluded.owner,until=excluded.until WHERE wc_locks.until<=?")
      .run(key,id,this.clock()+leaseMs,this.clock()).changes
    return n?()=>this.db.prepare("DELETE FROM wc_locks WHERE key=? AND owner=?").run(key,id):null
  }
  event(e:WechatEvent){
    if(e.type==="ignore")return
    if(e.type==="ticket"){
      this.db.prepare("INSERT INTO wc_secrets VALUES (?,'ticket',?,?) ON CONFLICT(app,name) DO UPDATE SET at=excluded.at,blob=excluded.blob WHERE excluded.at>wc_secrets.at")
        .run(this.cfg.app,e.at,this.seal("ticket",e.ticket))
      return
    }
    this.tx(()=>{
      const subject=digest(this.cfg.app+"|"+e.remote)
      const n=this.db.prepare("INSERT INTO wc_events VALUES (?,?,?) ON CONFLICT(app,subject) DO UPDATE SET at=excluded.at WHERE excluded.at>wc_events.at").run(this.cfg.app,subject,e.at).changes
      if(!n)return
      this.db.prepare("UPDATE wc_bindings SET blob=NULL, scopes='[]', until=0 WHERE app=? AND subject=? AND granted_at<=?").run(this.cfg.app,subject,e.at)
      this.db.prepare("UPDATE wc_intents SET blob=NULL,status='failed' WHERE app=? AND subject=? AND observed<=?").run(this.cfg.app,subject,e.at)
      this.db.prepare("UPDATE wc_jobs SET status='waiting_auth',message='平台已变更该账号的授权' WHERE app=? AND status IN ('queued','submitted') AND account IN (SELECT id FROM wc_bindings WHERE app=? AND subject=? AND blob IS NULL)").run(this.cfg.app,this.cfg.app,subject)
    })
  }
  private binding(s:Pick<Workspace,"owner"|"client">,id:string){
    return this.db.prepare("SELECT * FROM wc_bindings WHERE app=? AND "+scoped+" AND id=?").get(this.cfg.app,s.owner,s.client,id) as unknown as Binding|undefined
  }
  authTarget(s:Workspace,id:string){
    const b=this.binding(s,id)
    if(!b)throw reject()
    // Only return a remote ID if we already have a grant. The callback still checks the original stored subject.
    return b.blob?this.open<Grant>(this.grantKey(b.id,b.owner,b.client),b.blob).remote:undefined
  }
  start(s:Workspace,target:string|null,ttl=expiry){
    return this.tx(()=>{
      const t=this.clock(), expires=t+Math.min(ttl,expiry),id=randomUUID(),state=randomBytes(32).toString("base64url")
      this.db.prepare("DELETE FROM wc_intents WHERE app=? AND expires<=?").run(this.cfg.app,t)
      const count=Number(this.db.prepare("SELECT count(*) AS n FROM wc_intents WHERE app=? AND "+actorScope).get(this.cfg.app,...actor(s))?.n)
      if(count>=8)throw new OfficialError("已有过多未结束请求，请先取消旧请求",429)
      const b=target?this.binding(s,target):undefined
      if(target&&!b)throw reject()
      this.db.prepare("INSERT INTO wc_intents(id,app,owner,client,actor,team,hash,expires,status,target,revision) VALUES(?,?,?,?,?,?,?,?,'waiting',?,?)")
        .run(id,this.cfg.app,...actor(s),digest(state),expires,target,b?.revision??null)
      return {requestId:id,state,expiresAt:new Date(expires).toISOString()}
    })
  }
  claim(state:string){
    if(!/^[A-Za-z0-9_-]{43}$/.test(state))throw reject()
    const a=this.db.prepare("UPDATE wc_intents SET status='exchanging' WHERE app=? AND hash=? AND status='waiting' AND expires>? RETURNING id,owner,client,actor,team")
      .get(this.cfg.app,digest(state),this.clock()) as unknown as Key|undefined
    if(!a)throw reject()
    return a
  }
  fail(id:string){this.db.prepare("UPDATE wc_intents SET status='failed',blob=NULL WHERE app=? AND id=? AND status='exchanging'").run(this.cfg.app,id)}
  private identity(q:Intent,subject:string){
    const b=this.db.prepare("SELECT * FROM wc_bindings WHERE app=? AND subject=?").get(this.cfg.app,subject) as unknown as Binding|undefined
    if(q.target){
      if(!b||b.id!==q.target||b.revision!==q.revision||b.owner!==q.owner||b.client!==q.client)throw new OfficialError("选择的不是原公众号，或该记录已变更",409)
    }else if(b)throw new OfficialError("该账号已有绑定，请切换账号或从原记录重授",409)
    return b
  }
  stage(id:string,g:Grant){
    this.tx(()=>{
      const q=this.db.prepare("SELECT * FROM wc_intents WHERE app=? AND id=? AND status='exchanging' AND expires>?")
        .get(this.cfg.app,id,this.clock()) as unknown as Intent|undefined
      if(!q||this.inactiveSince(g.subject)>=g.observed)throw reject()
      this.identity(q,g.subject)
      this.db.prepare("UPDATE wc_intents SET status='pending',subject=?,display=?,observed=?,blob=? WHERE app=? AND id=?")
        .run(g.subject,g.name,g.observed,this.seal(this.intentKey(q),g),this.cfg.app,id)
    })
  }
  confirm(s:Workspace,id:string){
    return this.tx(()=>{
      const q=this.db.prepare("SELECT * FROM wc_intents WHERE app=? AND "+actorScope+" AND id=? AND status='pending' AND expires>?").get(this.cfg.app,...actor(s),id,this.clock()) as unknown as Intent|undefined
      if(!q?.blob||!q.subject||!q.observed||this.inactiveSince(q.subject)>=q.observed)throw reject()
      const g=this.open<Grant>(this.intentKey(q),q.blob)
      const before=this.identity(q,g.subject)
      const account=q.target||randomUUID()
      const piece=this.seal(this.grantKey(account,s.owner,s.client),g)
      if(!before){
        if(Number(this.db.prepare("SELECT count(*) n FROM wc_bindings WHERE app=? AND owner=?").get(this.cfg.app,s.owner)?.n)>=100)throw new OfficialError("工作区官网账号超过上限",409)
        this.db.prepare("INSERT INTO wc_bindings(id,app,owner,client,subject,display,blob,revision,granted_at,until,scopes) VALUES (?,?,?,?,?,?,?,1,?,?,?)")
          .run(account,this.cfg.app,s.owner,s.client,g.subject,g.name,piece,g.observed,g.until,JSON.stringify(g.scopes))
      }else{
        this.db.prepare("UPDATE wc_bindings SET blob=?,revision=revision+1,granted_at=?,until=?,scopes=?,display=? WHERE id=?")
          .run(piece,g.observed,g.until,JSON.stringify(g.scopes),g.name,account)
        const pending=this.db.prepare("SELECT id,mode FROM wc_jobs WHERE app=? AND account=? AND status='waiting_auth'").all(this.cfg.app,account)
        for(const job of pending)if(scopeAllows(this.cfg,g.scopes,job.mode as Mode))
          this.db.prepare("UPDATE wc_jobs SET status=CASE WHEN phase='status' THEN 'submitted' ELSE 'queued' END,next=MAX(due,?),message='已恢复该账号的授权' WHERE id=?")
            .run(this.clock(),job.id)
      }
      this.db.prepare("DELETE FROM wc_intents WHERE id=?").run(id)
      return account
    })
  }
  cancelIntent(s:Workspace,id:string){
    if(!this.db.prepare("DELETE FROM wc_intents WHERE app=? AND "+actorScope+" AND id=?").run(this.cfg.app,...actor(s),id).changes)throw reject()
  }
  remove(s:Workspace,id:string){
    this.tx(()=>{
      const b=this.binding(s,id);if(!b)throw reject()
      // Retain only a local tombstone and receipts. Restore requires a fresh, verified same-account authorization.
      this.db.prepare("UPDATE wc_bindings SET blob=NULL,scopes='[]',until=0,revision=revision+1 WHERE id=?").run(id)
      this.db.prepare("DELETE FROM wc_intents WHERE app=? AND (target=? OR subject=?)").run(this.cfg.app,id,b.subject)
      this.db.prepare("UPDATE wc_jobs SET status='cancelled',blob='',message='账号已解除授权，未提交的任务已取消' WHERE app=? AND account=? AND status IN ('queued','waiting_auth') AND phase<>'status'").run(this.cfg.app,id)
      this.db.prepare("UPDATE wc_jobs SET status='waiting_auth',message='账号已解除授权，待恢复后核对原提交' WHERE app=? AND account=? AND status='submitted'").run(this.cfg.app,id)
    })
  }
  private capability(b:Binding){
    if(!b.blob)return "reauth"
    const scopes=JSON.parse(b.scopes) as number[]
    return scopeAllows(this.cfg,scopes,"publish")?"publish":scopeAllows(this.cfg,scopes,"draft")?"draft":"identity"
  }
  view(s:Workspace,canManage:boolean){
    this.cleanup()
    const rows=this.db.prepare("SELECT * FROM wc_bindings WHERE app=? AND "+scoped+" ORDER BY granted_at DESC,id").all(this.cfg.app,s.owner,s.client) as unknown as Binding[]
    const requests=canManage?this.db.prepare("SELECT id,status,display,target,subject FROM wc_intents WHERE app=? AND "+actorScope+" AND expires>? ORDER BY rowid DESC").all(this.cfg.app,...actor(s),this.clock()):[]
    const jobs=this.db.prepare("SELECT id,account,mode,title,display,due,status,receipt,CASE WHEN phase='status' THEN publish_id ELSE NULL END AS submitted,message FROM wc_jobs WHERE app=? AND "+scoped+" ORDER BY created DESC LIMIT 35").all(this.cfg.app,s.owner,s.client)
    return {accounts:rows.map(b=>({id:b.id,name:b.display,hint:b.subject.slice(-8).toUpperCase(),capability:this.capability(b)})),
      attempts:requests.map(x=>({id:x.id,status:x.status==="exchanging"?"waiting":x.status,name:x.display,hint:typeof x.subject==="string"?x.subject.slice(-8).toUpperCase():null,target:x.target})),jobs}
  }
  enqueue(s:Workspace,v:{account:string;key:string;mode:Mode;at?:number;content:Content}){
    return this.tx(()=>{
      const fingerprint=digest(JSON.stringify([v.account,v.mode,v.at??null,v.content]))
      const existing=this.db.prepare("SELECT id,digest FROM wc_jobs WHERE app=? AND "+scoped+" AND request=?").get(this.cfg.app,s.owner,s.client,v.key)
      if(existing){if(existing.digest!==fingerprint)throw new OfficialError("提交编号已用于别的内容，请刷新任务列表",409);return String(existing.id)}
      const duplicate=this.db.prepare("SELECT id FROM wc_jobs WHERE app=? AND "+scoped+" AND digest=? AND status NOT IN ('failed','cancelled') ORDER BY created DESC LIMIT 1")
        .get(this.cfg.app,s.owner,s.client,fingerprint)
      if(duplicate)return String(duplicate.id)
      const b=this.binding(s,v.account), now=this.clock(),due=v.at??now
      if(!b?.blob||!scopeAllows(this.cfg,JSON.parse(b.scopes),v.mode))throw new OfficialError("此公众号未获当前操作权限，请确认账号授权",409)
      if(v.at!==undefined&&(due<now-15_000||due>now+30*86_400_000))throw new OfficialError("定时需在未来 30 天之内")
      const jobs=this.db.prepare("SELECT count(*) n FROM wc_jobs WHERE app=? AND "+scoped+" AND status IN ('queued','running','waiting_auth','submitted','needs_review')").get(this.cfg.app,s.owner,s.client)
      if(Number(jobs?.n)>=100)throw new OfficialError("此客户已有过多未结任务",429)
      const id=randomUUID(),blob=this.seal(this.jobKey({id,owner:s.owner,client:s.client,account:b.id}),v.content)
      this.db.prepare("INSERT INTO wc_jobs(id,app,owner,client,actor,team,account,request,digest,blob,title,display,mode,due,next,status,phase,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'queued','upload',?)")
        .run(id,this.cfg.app,...actor(s),b.id,v.key,fingerprint,blob,v.content.title,b.display,v.mode,due,due,now)
      return id
    })
  }
  cancelJob(s:Workspace,id:string){
    if(!this.db.prepare("UPDATE wc_jobs SET status='cancelled',blob='',message='已取消，未执行新的平台提交' WHERE app=? AND "+scoped+" AND id=? AND status IN ('queued','waiting_auth') AND publish_id IS NULL")
      .run(this.cfg.app,s.owner,s.client,id).changes)throw new OfficialError("任务已开始提交或不存在，不能取消",409)
  }
  claimJob(enabled:(client:string,owner:string)=>boolean){
    const t=this.clock()
    this.cleanup()
    return this.tx(()=>{
      this.db.prepare("UPDATE wc_jobs SET status=CASE WHEN phase='status' THEN 'submitted' WHEN sent=1 THEN 'needs_review' ELSE 'queued' END,fence=NULL,expires=NULL,message=CASE WHEN sent=1 AND phase<>'status' THEN '中断时正在等待平台回执；已暂停，不能自动重发' ELSE message END WHERE app=? AND status='running' AND expires<=?")
        .run(this.cfg.app,t)
      const options=this.db.prepare("SELECT j.* FROM wc_jobs j WHERE j.app=? AND j.status IN ('queued','submitted') AND j.next<=? AND NOT EXISTS(SELECT 1 FROM wc_jobs r WHERE r.app=j.app AND r.account=j.account AND r.status='running') ORDER BY j.next,j.created")
        .all(this.cfg.app,t) as unknown as Job[]
      const q=options.find(j=>enabled(j.client,j.owner))
      if(!q)return null
      const fence=randomUUID()
      this.db.prepare("UPDATE wc_jobs SET status='running',fence=?,expires=?,sent=0 WHERE id=?").run(fence,t+leaseMs,q.id)
      return {...q,status:"running",fence,expires:t+leaseMs,sent:0}
    })
  }
  content(j:Job){return this.open<Content>(this.jobKey(j),j.blob)}
  grant(j:Job){
    const b=this.binding(j,j.account)
    if(!b?.blob||!scopeAllows(this.cfg,JSON.parse(b.scopes),j.mode))return null
    return {rev:b.revision,value:this.open<Grant>(this.grantKey(b.id,b.owner,b.client),b.blob)}
  }
  freshGrant(j:Job,rev:number,g:Grant){
    return !!this.db.prepare("UPDATE wc_bindings SET blob=?,until=? WHERE id=? AND app=? AND owner=? AND client=? AND revision=? AND blob IS NOT NULL")
      .run(this.seal(this.grantKey(j.account,j.owner,j.client),g),g.until,j.account,this.cfg.app,j.owner,j.client,rev).changes
  }
  invalidate(j:Job,rev:number){
    this.db.prepare("UPDATE wc_bindings SET blob=NULL,until=0,scopes='[]' WHERE id=? AND app=? AND revision=?").run(j.account,this.cfg.app,rev)
  }
  authorizeSend(j:Job,rev:number){
    return this.tx(()=>{
      const b=this.binding(j,j.account)
      if(!b?.blob||b.revision!==rev||b.until<=this.clock()||!scopeAllows(this.cfg,JSON.parse(b.scopes),j.mode))return false
      return !!this.db.prepare("UPDATE wc_jobs SET sent=1 WHERE id=? AND fence=? AND status='running' AND expires>? AND sent=0")
        .run(j.id,j.fence,this.clock()).changes
    })
  }
  finish(j:Job,v:Transition){
    const next={...j,...v}
    const retain=["queued","waiting_auth"].includes(next.status)&&next.phase!=="status"
    return !!this.db.prepare("UPDATE wc_jobs SET status=?,phase=?,cover_id=?,draft_id=?,publish_id=?,receipt=?,checks=?,next=?,message=?,blob=?,sent=0,fence=NULL,expires=NULL WHERE id=? AND fence=? AND status='running'")
      .run(next.status,next.phase,next.cover_id,next.draft_id,next.publish_id,next.receipt,next.checks,next.next,next.message,retain?j.blob:"",j.id,j.fence).changes
  }
}
const cache=globalThis as typeof globalThis&{__geoWechatStore?:{store:WechatStore;identity:string}}
export function getWechatStore(cfg:WechatConfig,create=true){
  const dir=directory(),identity=cfg.app+"|"+dir+"|"+digest(cfg.key.toString("hex"))+"|"+cfg.categories.join(",")
  if(!create&&!existsSync(path.join(dir,"wechat-delivery.sqlite")))return null
  if(cache.__geoWechatStore?.identity===identity)return cache.__geoWechatStore.store
  if(cache.__geoWechatStore)throw new OfficialError("授权配置已变化，请受控重启服务",503)
  return (cache.__geoWechatStore={identity,store:new WechatStore(dir,cfg)}).store
}
