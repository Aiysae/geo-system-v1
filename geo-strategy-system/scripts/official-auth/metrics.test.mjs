import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {capture} from './metrics.mjs'
test('denial and cancel excluded; failure and expired abandoned attempts count, active attempts and apps separate',()=>{
 const dir=mkdtempSync(join(tmpdir(),'auth-cohorts-')),f=join(dir,'counters.sqlite'),db=new DatabaseSync(f),now=Date.now()
 try{
 db.exec('CREATE TABLE official_attempts(provider,app,kind,outcome,started_ms INTEGER,expires_ms INTEGER)')
 const insert=db.prepare('INSERT INTO official_attempts VALUES(?,?,?,?,?,?)')
 for(const o of ['confirmed','failed','started','cancelled','denied'])insert.run('douyin','app1','add',o,now-1000,now-10)
 insert.run('douyin','app1','add','started',now-1,now+2000);insert.run('douyin','app2','reauth','cancelled',now-1000,now-5)
 const {rows}=capture(f,now-2000,now)
 assert.equal(rows.length,2);assert.equal(rows[0].effectiveRequests,3);assert.equal(rows[0].completionRatio,1/3);assert.equal(rows[0].awaitMaturity,1);assert.equal(rows[1].completionRatio,null)
 assert.throws(()=>capture(f,now+1,now))
 }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})
