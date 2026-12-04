import test from 'node:test'
import assert from 'node:assert/strict'
import {template,assess} from './release-check.mjs'
const yes=x=>x==='hasEvidence', now=Date.now(),ref='hasEvidence', day=86400000
const good=()=>{
 const m=template();m.version='synthetic-test';Object.assign(m.global,Object.fromEntries(['scopeApproval','migrationReconciled','webPwa','windowsSignedUpgrade','macSignedUpgrade','rollbackDrill','fullRollout','productSignoff','qaSignoff','opsHandoff'].map(k=>[k,ref])))
 m.platforms.forEach(x=>Object.assign(x,{status:'deferred',scopeEvidence:ref}))
 const row=m.platforms.find(x=>x.id==='DouYin')
 Object.assign(row,{status:'required',combinations:[{accountType:'mock',contentType:'identity',action:'identity',productionReceipt:ref}],seamTests:Object.fromEntries(['multiAccount','isolation','wrongIdentity','consentCancel','revokeReconnect','limitsAndReplay'].map(k=>[k,ref])),metrics:{fullRolloutAt:now-8*day,asOf:now,evidence:ref,severeIncidents:0,requests:50,confirmed:48,matureAccounts:50,involuntaryReauth:1,renewal:'supported'}})
 return {m,row}
}
test('empty actual inventory cannot pass',()=>{const m=template();assert.equal(m.platforms.length,44);assert.equal(assess(m,yes).reviewable,false)})
test('numeric and capability gates are enforceable',()=>{
 const {m,row}=good();assert.equal(assess(m,yes).reviewable,true);row.metrics.confirmed=47;assert.equal(assess(m,yes).reviewable,false);row.metrics.confirmed=50;row.combinations[0].action='publish';assert.equal(assess(m,yes).reviewable,false)
})
test('Douyin video submission requires MP4 and its own receipt; publish status remains unsupported',()=>{
 const {m,row}=good();
 Object.assign(row.combinations[0],{action:'submit_video',contentType:'video/mp4'})
 assert.equal(assess(m,yes).reviewable,true)
 row.combinations[0].productionReceipt=null;assert.equal(assess(m,yes).reviewable,false)
 row.combinations[0].productionReceipt=ref;row.combinations[0].contentType='image'
 assert.equal(assess(m,yes).reviewable,false)
})
test('no early signoff or wrong posting; low volume is not a loophole',()=>{
 const {m,row}=good();row.metrics.fullRolloutAt=now;assert.equal(assess(m,yes).reviewable,false);row.metrics.fullRolloutAt=now-35*day;row.metrics.lowVolume=true;assert.equal(assess(m,yes).reviewable,false);Object.assign(row.metrics,{preapprovedLowVolumeProtocol:ref,allAccountsReview:ref,eligibleAccounts:6,reviewedAccounts:6,unresolvedCases:0});assert.equal(assess(m,yes).reviewable,true);row.metrics.severeIncidents=1;assert.equal(assess(m,yes).reviewable,false)
})
test('checks actual evidence file bytes, rejects broken/out-of-root references', async()=>{
 const {evidenceReader}=await import('./release-check.mjs'),fs=await import('node:fs'),p=await import('node:path'),os=await import('node:os'),{createHash}=await import('node:crypto')
 const d=fs.mkdtempSync(p.join(os.tmpdir(),'geo-evidence-')),v='redacted receipt',sha256=createHash('sha256').update(v).digest('hex')
 try{fs.mkdirSync(p.join(d,'scope'));fs.writeFileSync(p.join(d,'scope','result'),v);fs.writeFileSync(p.join(d,'elsewhere'),v);const has=evidenceReader(p.join(d,'scope'));assert.equal(has({file:'result',sha256}),true);assert.equal(has({file:'../elsewhere',sha256}),false);assert.equal(has({file:'result',sha256:'0'.repeat(64)}),false)}finally{fs.rmSync(d,{recursive:true,force:true})}
})
