// First-party integration-test adapter. The harness copies it only into the
// disposable vendor directory when the real, excluded SDK is unavailable.
'use strict';
const https=require('node:https');
function call(platform,path,body){
  const target=new URL(process.env.LOCAL_PUBLISHER_FIXTURE_URL||'invalid:');
  if(platform!=='CSDN'||target.protocol!=='http:'||target.hostname!=='127.0.0.1'||!target.port
    ||target.pathname!=='/'||target.username||target.password||target.search||target.hash)
    throw Error('Demo publisher fixture requires the local simulator');
  // sdk-child's fixture transport forces this fixed identity and path to the
  // loopback simulator; never load the fixture outside that child process.
  if(!Object.keys(require.cache).some(p=>p.endsWith(require('node:path').sep+'sdk-child.cjs')))
    throw Error('Demo publisher fixture must run inside sdk-child');
  return new Promise((resolve,reject)=>{
    const bytes=body===undefined?null:JSON.stringify(body);
    const req=https.request({hostname:'editor.csdn.net',protocol:'https:',path,
      method:bytes?'POST':'GET',headers:bytes?{'content-type':'application/json','content-length':Buffer.byteLength(bytes)}:{}},res=>{
      let text='';res.setEncoding('utf8');res.on('data',chunk=>{text+=chunk;});
      res.on('end',()=>{try{resolve({status:res.statusCode,body:JSON.parse(text)});}catch(err){reject(err);}});
      res.on('error',reject);
    });
    req.setTimeout(5000,()=>req.destroy(Error('Demo publisher fixture timed out')));
    req.on('error',reject);
    req.end(bytes);
  });
}
const profile='/blog-console-api/v1/user/info';
const write='/blog-console-api/v1/article/saveArticle';
const list='/blog-console-api/v1/article/list';
const ok=r=>r.status===200&&r.body.code===200;
module.exports={logger:{},PubConfig:{},Cloud:{
  async getPlatformUserInfo(platform){
    const r=await call(platform,profile);
    return ok(r)?{code:0,data:r.body.data}:{code:r.status,msg:r.body.msg};
  },
  async checkAuditStatus(platform,cfg,task,remoteId){
    const r=await call(platform,list);
    const row=ok(r)&&r.body.data?.list?.find(item=>String(item.articleId)===String(remoteId));
    if(row?.status==='2')return {auditStatus:4};
    if(row?.status!=='64')return {};
    // The GEO stage requires a receipt URL as well as a published status.
    // This local URL identifies the published row that the simulator just read.
    const receipt=new URL(list,process.env.LOCAL_PUBLISHER_FIXTURE_URL);
    receipt.searchParams.set('fixture_receipt',String(row.articleId));
    return {auditStatus:0,openUrl:receipt.href};
  },
  async pushLocalPublishTask(taskSet,emit){
    const p=taskSet.platform[0],data=taskSet.tasks[0].publishData;
    const article={title:data.title,content:data.content,status:2};
    const draft=await call(p.platformCode,write,article);
    if(!ok(draft)||!draft.body.data?.article_id)return draft.body.msg||'Demo draft rejected';
    const id=draft.body.data.article_id;
    if(data.pubType!==0){
      const published=await call(p.platformCode,write,{...article,article_id:id,status:64});
      if(!ok(published))return published.body.msg||'Demo publication rejected';
    }
    await emit({event:'publishResult',stageStatus:'success',publishId:String(id)});
  }
}};
