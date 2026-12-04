import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {snapshot,compare} from './reconcile.mjs'
test('read-only manifest detects drift but permits new accounts and receipts; secrets never enter it',()=>{
 const d=mkdtempSync(path.join(tmpdir(),'geo-manifest-')),f=path.join(d,'fixture.sqlite'),db=new DatabaseSync(f)
 try{
 db.exec("CREATE TABLE accounts(id,owner,platform,remote_id,session);CREATE TABLE tasks(id,owner,account_id,article_id,batch_id,mode,team_id,client_id,remote_id,state);INSERT INTO accounts VALUES('a','owner','X','remote','privateMarker');INSERT INTO tasks VALUES('t','owner','a','p','b','draft',NULL,'client',NULL,'queued')")
 const before=snapshot(f);assert.ok(!JSON.stringify(before).includes('privateMarker'))
 db.exec("INSERT INTO accounts VALUES('b','owner','X','other',NULL);UPDATE tasks SET state='draft',remote_id='receipt'")
 const done=snapshot(f);assert.equal(compare(before,done).ok,true)
 db.exec("UPDATE tasks SET account_id='b',remote_id=NULL,state='queued'; UPDATE accounts SET remote_id='replaced' WHERE id='a'")
 const changed=compare(done,snapshot(f));assert.deepEqual([changed.changedTargets,changed.changedBindings,changed.changedReceipts,changed.ok],[1,1,1,false])
 db.exec("DELETE FROM tasks;DELETE FROM accounts");const missing=compare(before,snapshot(f));assert.equal(missing.missingTasks,1);assert.equal(missing.missingAccounts,1)
 assert.throws(()=>compare({schema:1,accounts:[]},before))
 }finally{db.close();rmSync(d,{recursive:true,force:true})}
})
