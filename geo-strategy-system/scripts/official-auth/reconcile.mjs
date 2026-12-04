/** Compare the immutable parts of existing publishing records around a rollout.
 * This tool never selects session columns, changes user records, nor authenticates to any platform.
 * Use SQLite online backup for an actual encrypted backup; this manifest is NOT a backup.
 */
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { readFileSync,writeFileSync,realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
const key=(...parts)=>createHash('sha256').update(JSON.stringify(parts)).digest('hex')
export function snapshot(path) {
  const db=new DatabaseSync(realpathSync(path),{readOnly:true})
  try{
    db.exec('PRAGMA query_only=ON; BEGIN')
    const accounts={},tasks={}
    for(const row of db.prepare('SELECT id,owner,platform,remote_id FROM accounts ORDER BY id').iterate()){
      accounts[key('a',row.id)]={binding:key(row.owner,row.platform),identity:row.remote_id?key(row.platform,row.remote_id):null}
    }
    for(const row of db.prepare('SELECT id,owner,account_id,article_id,batch_id,mode,team_id,client_id,remote_id,state FROM tasks ORDER BY id').iterate()){
      tasks[key('t',row.id)]={target:key(row.owner,row.account_id,row.article_id,row.batch_id,row.mode,row.team_id,row.client_id),receipt:row.remote_id?key(row.remote_id):null,final:['published','draft'].includes(row.state)?row.state:null}
    }
    db.exec('COMMIT');return {schema:1,accounts,tasks}
  }finally{db.close()}
}
function validate(m){
  if (!m || m.schema!==1) throw Error('不支持的快照格式')
  for(const [kind,cols] of [['accounts',['binding','identity']],['tasks',['target','receipt','final']]]){
    const set=m[kind]
    if(!set||typeof set!=='object'||Array.isArray(set))throw Error('快照结构不完整')
    for(const [id,v] of Object.entries(set)){
      if(!/^[0-9a-f]{64}$/.test(id)||!v||typeof v!=='object') throw Error('记录格式不正确')
      for(const [i,k] of cols.entries()){
        if(!Object.hasOwn(v,k)||!(k==='final'?[null,'draft','published'].includes(v[k]):(i>0&&v[k]===null)||typeof v[k]==='string'&&/^[0-9a-f]{64}$/.test(v[k]))) throw Error('记录字段不完整')
      }
    }
  }
}
export function compare(before,after){
  validate(before);validate(after)
  const result={ok:true,accountsBefore:Object.keys(before.accounts).length,tasksBefore:Object.keys(before.tasks).length,missingAccounts:0,changedBindings:0,missingTasks:0,changedTargets:0,changedReceipts:0}
  for(const [id,v] of Object.entries(before.accounts)){
    const n=after.accounts[id]
    if(!n) result.missingAccounts++;else if(n.binding!==v.binding||(v.identity!==null&&n.identity!==v.identity))result.changedBindings++
  }
  for(const [id,v] of Object.entries(before.tasks)){
    const n=after.tasks[id]
    if(!n)result.missingTasks++;else{
      if(n.target!==v.target)result.changedTargets++
      if((v.receipt!==null&&n.receipt!==v.receipt)||(v.final!==null&&n.final!==v.final))result.changedReceipts++
    }
  }
  result.ok=!['missingAccounts','changedBindings','missingTasks','changedTargets','changedReceipts'].some(k=>result[k]>0)
  return result
}
if(process.argv[1]&&pathToFileURL(realpathSync(process.argv[1])).href===import.meta.url){
  try{
    const [action,l,r]=process.argv.slice(2)
    if(!l||!r||process.argv.length!==5)throw Error('snapshot <publishing.sqlite> <新快照.json> | compare <迁前.json> <迁后.json>')
    if(action==='snapshot'){const s=snapshot(l);writeFileSync(r,JSON.stringify(s)+'\n',{mode:0o600,flag:'wx'});console.log(JSON.stringify({accounts:Object.keys(s.accounts).length,tasks:Object.keys(s.tasks).length}))}
    else if(action==='compare'){const result=compare(JSON.parse(readFileSync(l)),JSON.parse(readFileSync(r)));console.log(JSON.stringify(result));if(!result.ok)process.exitCode=2}
    else throw Error('未知操作')
  }catch(e){console.error(e.message);process.exitCode=1}
}
