/** Capture matured authorization cohorts. Reads counters only, no raw account/grant/subject. */
import {DatabaseSync} from 'node:sqlite'
import {realpathSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
export function capture(file,since,now=Date.now()){
  if(!Number.isSafeInteger(since)||since<now-90*86400000||since>=now)throw Error('须在过去 90 天保留窗口内指定更早的起点')
  const db=new DatabaseSync(realpathSync(file),{readOnly:true})
  try{
    db.exec('PRAGMA query_only=ON')
    const items=db.prepare("SELECT provider,app,kind,outcome,expires_ms<=? AS mature,count(*) AS n FROM official_attempts WHERE started_ms>=? AND started_ms<=? GROUP BY provider,app,kind,outcome,mature ORDER BY provider,app,kind").all(now,since,now)
    const groups=new Map()
    for(const rec of items){
      const key=JSON.stringify([rec.provider,rec.app,rec.kind]);const v=groups.get(key)||{provider:rec.provider,appDigest:rec.app,kind:rec.kind,confirmed:0,failed:0,expiredWithoutConfirmation:0,cancelled:0,denied:0,awaitMaturity:0}
      if(!rec.mature)v.awaitMaturity+=rec.n
      else if(['confirmed','failed','cancelled','denied'].includes(rec.outcome))v[rec.outcome]+=rec.n
      else if(rec.outcome==='started')v.expiredWithoutConfirmation+=rec.n
      else throw Error('不认识的授权结果，不得忽略')
      groups.set(key,v)
    }
    return {since:new Date(since).toISOString(),asOf:new Date(now).toISOString(),rows:[...groups.values()].map(v=>{const n=v.confirmed+v.failed+v.expiredWithoutConfirmation;return {...v,effectiveRequests:n,completionRatio:n?v.confirmed/n:null}}),scope:'按应用和新增/重授分开；只纳入已过授权确认时限的请求。掉线率、真实平台许可和发布成功率不从本台账推导。'}
  }finally{db.close()}
}
if(process.argv[1]&&pathToFileURL(realpathSync(process.argv[1])).href===import.meta.url){
 try{const [f,iso]=process.argv.slice(2);if(!f||!iso)throw Error('metrics.mjs <identities.sqlite> <起始 UTC ISO 时间>');console.log(JSON.stringify(capture(f,Date.parse(iso)),null,2))}catch(e){console.error(e.message);process.exitCode=1}
}
