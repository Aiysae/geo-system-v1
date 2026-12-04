/** Offline operator checklist; never contacts a provider, authenticates, enables rollout or signs a release. */
import {readFileSync,writeFileSync,realpathSync} from 'node:fs'
import {dirname,resolve,relative,isAbsolute,sep} from 'node:path'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
const require=createRequire(import.meta.url)
const catalog=[...require('../../integrations/local-publisher/vendor/content-platforms.json'),...require('../../integrations/local-publisher/platform-adapters/index.cjs').adapters]
const implemented={DouYin:['identity','submit_video'],WeiXinGongZhongHao:['identity','draft','publish']}
const globalChecks=['scopeApproval','migrationReconciled','webPwa','windowsSignedUpgrade','macSignedUpgrade','rollbackDrill','fullRollout','productSignoff','qaSignoff','opsHandoff']
export function template(){return {schema:1,version:'',environment:'production',global:{},platforms:catalog.map(({id,name})=>({id,name,status:'unreviewed',scopeEvidence:null,combinations:[],seamTests:null,metrics:null}))}}
const day=86400000
const n=v=>Number.isSafeInteger(v)&&v>=0
export function assess(m,hasEvidence,now=Date.now()){
  const errors=[];const trouble=(id,why)=>errors.push({id,why})
  if(m?.schema!==1 || typeof m?.version!=='string'||!m.version.trim()||m.environment!=='production') trouble('release','缺少正式环境/版本')
  for(const k of globalChecks) if(!hasEvidence(m?.global?.[k]))trouble(k,'缺少可核对的文件和摘要')
  const rows=Array.isArray(m?.platforms)?m.platforms:[],required=rows.filter(row=>row?.status==='required')
  if(!required.length)trouble('scope','没有已签定的必交能力，不允许空范围通过')
  if(rows.length!==catalog.length || new Set(rows.map(x=>x?.id)).size!==rows.length)trouble('scope','平台数或唯一性不符')
  for(const {id} of catalog){
    const row=rows.find(x=>x?.id===id)
    if(!row||!['required','manual','deferred'].includes(row.status)||!hasEvidence(row.scopeEvidence)){trouble(id,'范围未核定或无审批依据');continue}
    if(row.status!=='required')continue
    if(!Array.isArray(row.combinations)||!row.combinations.length)trouble(id,'缺少必交组合')
    for(const c of Array.isArray(row.combinations)?row.combinations:[]){
      if(!c||!implemented[id]?.includes(c.action)||!c.accountType?.trim()||!c.contentType?.trim()||(c.action==='submit_video'&&c.contentType!=='video/mp4')||!hasEvidence(c.productionReceipt))trouble(id,'功能未实现或缺少对应实号回执')
    }
    for(const k of ['multiAccount','isolation','wrongIdentity','consentCancel','revokeReconnect','limitsAndReplay'])if(!hasEvidence(row.seamTests?.[k]))trouble(id,k+' 未实测')
    const s=row.metrics
    if(!s||!hasEvidence(s.evidence)||!n(s.fullRolloutAt)||s.fullRolloutAt===0||!n(s.asOf)||s.asOf>now||s.asOf-s.fullRolloutAt<7*day||s.severeIncidents!==0){trouble(id,'时间窗/证据/重大问题不符合');continue}
    if(s.lowVolume===true){
      if(!hasEvidence(s.preapprovedLowVolumeProtocol)||!hasEvidence(s.allAccountsReview)||s.asOf-s.fullRolloutAt<30*day ||!n(s.eligibleAccounts)||s.eligibleAccounts<1||s.reviewedAccounts!==s.eligibleAccounts||s.unresolvedCases!==0)trouble(id,'预先批准的低流量全量复核未达标')
    }else{
      if(!n(s.requests)||s.requests<50||!n(s.confirmed)||s.confirmed>s.requests||s.confirmed/s.requests<.95)trouble(id,'有效授权请求不足或成功率低于95%')
      if(s.renewal==='supported'){
        if(!n(s.matureAccounts)||s.matureAccounts<50||!n(s.involuntaryReauth)||s.involuntaryReauth/s.matureAccounts>.02)trouble(id,'满七天样本不足或重授率超过2%')
      }else if(s.renewal!=='not_supported'||!hasEvidence(s.expiryAndReauth))trouble(id,'未提供续期能力或到期重授实测依据')
    }
  }
  return {reviewable:!errors.length,platforms:catalog.length,required:required.length,errors,meaning:'仅核对证据齐备及数值，不替代人工核验审批、回执、签名或生产发布。'}
}
export function evidenceReader(dir){
 const root=realpathSync(dir)
 return ref=>{try{
   if(!ref||typeof ref.file!=='string'||isAbsolute(ref.file)||!/^([a-f0-9]{64})$/.test(ref.sha256))return false
   const f=realpathSync(resolve(root,ref.file)),p=relative(root,f)
   if(!p||p==='..'||p.startsWith('..'+sep)||isAbsolute(p))return false
   const b=readFileSync(f);return b.length>0&&createHash('sha256').update(b).digest('hex')===ref.sha256
 }catch{return false}}
}
if(process.argv[1]&&pathToFileURL(realpathSync(process.argv[1])).href===import.meta.url){
 try{
  const [action,file]=process.argv.slice(2)
  if(action==='init'&&file){writeFileSync(file,JSON.stringify(template(),null,2)+'\n',{mode:0o600,flag:'wx'});console.log('已生成 '+catalog.length+' 个待核定入口；未标记任何平台已获批。')}
  else if(action==='check'&&file){const report=assess(JSON.parse(readFileSync(file)),evidenceReader(dirname(resolve(file))));console.log(JSON.stringify(report,null,2));if(!report.reviewable)process.exitCode=2}
  else throw Error('init <新记录.json> | check <已有记录.json>')
 }catch(e){console.error(e.message);process.exitCode=1}
}
