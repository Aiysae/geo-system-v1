"use client"

import { useCallback,useEffect,useRef,useState } from "react"
import { ArrowUpRight,FileText,Link2,Plus,RefreshCw } from "lucide-react"
import s from "./wechat-dispatch-panel.module.css"

type Client={id:string;name:string;teamId?:string}
type Account={id:string;name:string;hint:string;capability:"identity"|"draft"|"publish"|"reauth"}
type Attempt={id:string;name?:string;hint?:string;status:"waiting"|"failed"|"pending";target?:string}
type Job={id:string;account:string;title:string;display:string;mode:"draft"|"publish";due:number;status:string;receipt?:string;submitted?:string;message?:string}
type Snapshot={enabled:boolean;canManage:boolean;writes:boolean;accounts:Account[];attempts:Attempt[];jobs:Job[]}
type Link={url:string;requestId:string;expiresAt:string}
const endpoint="/api/publishing-official/wechat"
const caps={identity:"仅验证身份",draft:"可存草稿",publish:"可存草稿／发布",reauth:"需要重新授权"}
const states:Record<string,string>={queued:"等待执行",running:"处理中",waiting_auth:"需要重授",submitted:"已提交 · 待确认",draft:"已存草稿",published:"已发布",failed:"未成功",needs_review:"需要核对",cancelled:"已取消"}
const activity=new Set(["queued","running","submitted"])
const time=(n:number)=>new Intl.DateTimeFormat("zh-CN",{timeZone:"Asia/Shanghai",dateStyle:"short",timeStyle:"short"}).format(n)
async function readJson<T>(u:string,init?:RequestInit):Promise<T>{
  const r=await fetch(u,{...init,cache:"no-store",credentials:"same-origin"})
  const data=await r.json().catch(()=>null)
  if(!r.ok||!data)throw new Error(data?.error||"暂时无法连接分发服务")
  return data as T
}
function realAuthorization(u:string){
  try{
    const x=new URL(u),cb=new URL(x.searchParams.get("redirect_uri")||""),scopes=(x.searchParams.get("category_id_list")||"").split("|")
    return x.origin==="https://mp.weixin.qq.com"&&x.pathname==="/cgi-bin/componentloginpage"&&!x.username&&!x.password&&!x.hash&&x.searchParams.get("auth_type")==="1"&&
      cb.origin===window.location.origin&&cb.protocol==="https:"&&cb.pathname===endpoint+"/callback"&&[...cb.searchParams.keys()].join(",")==="state"&&
      /^[A-Za-z0-9_-]{43}$/.test(cb.searchParams.get("state")||"")&&!!scopes.length&&scopes.every(a=>["7","11","100"].includes(a))
  }catch{return false}
}
export default function WechatDispatchPanel({client}:{client:Client}){
  const [view,setView]=useState<Snapshot|null>(null),[error,setError]=useState(""),[info,setInfo]=useState("")
  const [link,setLink]=useState<Link|null>(null),[busy,setBusy]=useState(false),[removing,setRemoving]=useState("")
  const [account,setAccount]=useState(""),[compose,setCompose]=useState(false),[mode,setMode]=useState<"draft"|"publish">("draft")
  const [title,setTitle]=useState(""),[body,setBody]=useState(""),[cover,setCover]=useState<File|null>(null),[date,setDate]=useState(""),[confirm,setConfirm]=useState(false)
  const life=useRef(false),op=useRef(false),readSeq=useRef(0),idem=useRef<string|null>(null)
  const reload=useCallback(async()=>{
    const n=++readSeq.current
    const q=new URLSearchParams({clientId:client.id})
    if(client.teamId)q.set("teamId",client.teamId)
    try{
      const v=await readJson<Snapshot>(endpoint+"?"+q)
      if(!life.current||n!==readSeq.current)return
      setView(v);setLink(prev=>prev&&v.attempts.some(a=>a.id===prev.requestId&&a.status==="waiting")?prev:null)
    }catch(e){if(life.current&&n===readSeq.current)setError(String((e as Error).message))}
  },[client.id,client.teamId])
  useEffect(()=>{
    life.current=true
    const update=()=>{if(!document.hidden&&!op.current)void reload()}
    const handle=setTimeout(update,0)
    window.addEventListener("focus",update)
    return()=>{life.current=false;clearTimeout(handle);window.removeEventListener("focus",update)}
  },[reload])
  const moving=view?.attempts.some(a=>a.status==="waiting")||view?.jobs.some(j=>activity.has(j.status))
  useEffect(()=>{
    if(!moving)return
    const t=setInterval(()=>{if(!document.hidden&&!op.current)void reload()},3500)
    return()=>clearInterval(t)
  },[moving,reload])
  const target=view?.accounts.find(a=>a.id===account)
  const permissible=(mode==="publish"&&target?.capability==="publish")||(mode==="draft"&&(target?.capability==="draft"||target?.capability==="publish"))
  const change=()=>{idem.current=null;setConfirm(false)}
  async function action(v:Record<string,unknown>){
    if(op.current||!view?.canManage)return
    op.current=true;setBusy(true);setError("");setInfo("");++readSeq.current
    try{
      const d=await readJson<Link|{ok:boolean;jobId?:string}>(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({...v,clientId:client.id,teamId:client.teamId})})
      if(!life.current)return
      if("url" in d){
        if(!realAuthorization(d.url))throw new Error("无法核对官网授权地址，请重新发起")
        setLink(d)
        // Old packaged clients may not know this provider; the ordinary fallback is a user-clickable HTTPS link.
        if(window.shituDesktop?.openOfficialAuthorization){
          try{const opened=await window.shituDesktop.openOfficialAuthorization(d.url);if(!opened&&life.current)setInfo("请点下方链接，用浏览器继续授权。")}catch{if(life.current)setInfo("请点下方链接，用浏览器继续授权。")}
        }else{window.open(d.url,"_blank","noopener,noreferrer")}
      }else if(v.action==="enqueue"){
        idem.current=null;setConfirm(false);setCompose(false);setTitle("");setBody("");setCover(null);setDate("")
        setInfo("任务已入队。平台确认前不会显示已发布。")
      }else if(v.action==="confirm"){setInfo("已确认公众号，可继续添加另一个。")}
      else if(v.action==="remove"){setRemoving("");setInfo("已停用该公众号，历史记录会保留。可到微信公众平台撤销服务商权限。")}
      if(life.current)await reload()
    }catch(e){if(life.current){setError((e as Error).message);if(v.action==="enqueue")await reload()}}
    finally{op.current=false;if(life.current)setBusy(false)}
  }
  async function send(){
    if(!confirm||!cover||!permissible||busy||op.current||!view?.writes||!title.trim()||!body.trim())return
    if(cover.size>1_048_576||!["image/png","image/jpeg"].includes(cover.type)){setError("封面请选 1 MB 内的 PNG 或 JPEG");return}
    const at=date?Date.parse(date+":00+08:00"):undefined
    if(at!==undefined&&!Number.isFinite(at)){setError("请选择有效的北京时间");return}
    const flash=cover, snapshot={id:account,mode,at,title,body}
    op.current=true;setBusy(true);++readSeq.current
    let raw:string
    try{
      raw=await new Promise<string>((resolve,reject)=>{
        const reader=new FileReader();reader.onerror=()=>reject(new Error("无法读取封面"));reader.onload=()=>resolve(String(reader.result).split(",")[1]||"");reader.readAsDataURL(flash)
      })
    }catch(e){if(life.current)setError((e as Error).message);return}
    finally{op.current=false;if(life.current)setBusy(false)}
    if(!life.current)return
    idem.current??=crypto.randomUUID()
    await action({action:"enqueue",id:snapshot.id,mode:snapshot.mode,at:snapshot.at,key:idem.current,confirmed:true,content:{title:snapshot.title,body:snapshot.body,cover:{mime:flash.type,data:raw}}})
  }
  return <section className={s.module} aria-label="公众号官方分发">
    <div className={s.heading}>
      <div><strong>微信公众号</strong><span>官网授权 · 按账号分发</span></div>
      {view?.enabled&&view.canManage&&<button type="button" className={s.primary} disabled={busy} onClick={()=>void action({action:"start"})}><Plus size={15}/>{view.accounts.length?"继续添加公众号":"添加公众号"}</button>}
    </div>
    {error&&<p role="alert" className={s.error}>{error} <button type="button" disabled={busy} onClick={()=>{setError("");void reload()}}>刷新</button></p>}
    {info&&<p role="status" className={s.info}>{info}</p>}
    {!view&&!error&&<p className={s.muted}>读取公众号能力…</p>}
    {view&&!view.enabled&&<p className={s.muted}>此客户尚未开通微信公众号官方接入。</p>}
    {view?.enabled&&!view.writes&&<p className={s.muted}>可管理授权；公众号分发暂未开放。</p>}
    {!!view?.attempts.length&&<div className={s.stack}>{view.attempts.map(a=><div key={a.id} className={s.row}>
      <div><b>{a.status==="pending"?(a.target?"核对重新授权的公众号":"确认 "+(a.name||"公众号")):a.status==="failed"?"授权未完成":"等待微信扫码"}</b>
        {a.status==="pending"&&<small>{a.name} · {a.hint} · 所属：{client.name}</small>}</div>
      <div className={s.actions}>
        {a.status==="waiting"&&link?.requestId===a.id&&<a href={link.url} target="_blank" rel="noopener noreferrer">打开微信官网<ArrowUpRight size={14}/></a>}
        {a.status==="pending"&&<button type="button" className={s.primary} disabled={busy||!view.enabled} onClick={()=>void action({action:"confirm",id:a.id})}>确认绑定</button>}
        <button type="button" disabled={busy} onClick={()=>void action({action:"dismiss",id:a.id})}>{a.status==="pending"?"不是这个号":"关闭"}</button>
      </div>
    </div>)}</div>}
    {!!view?.accounts.length&&<div className={s.stack}>{view.accounts.map(a=><div className={s.row} key={a.id}>
      <div className={s.name}><Link2 size={16} aria-hidden="true"/><div><b>{a.name}</b><small>{a.hint} · {caps[a.capability]}</small></div></div>
      {view.canManage&&<div className={s.actions}>{removing===a.id?<>
        <button type="button" disabled={busy} onClick={()=>void action({action:"remove",id:a.id})}>确认停用</button><button type="button" disabled={busy} onClick={()=>setRemoving("")}>保留</button>
      </>:<>
        {view.writes&&(a.capability==="publish"||a.capability==="draft")&&<button type="button" disabled={busy} className={s.primary} onClick={()=>{change();setAccount(a.id);setMode("draft");setCompose(true)}}><FileText size={14}/>分发</button>}
        {view.enabled&&<button type="button" disabled={busy} onClick={()=>void action({action:"start",id:a.id})}><RefreshCw size={13}/>重授</button>}
        <button type="button" disabled={busy} onClick={()=>setRemoving(a.id)}>停用</button>
      </>}</div>}
    </div>)}</div>}
    {view?.writes&&target&&compose&&<form className={s.compose} onSubmit={e=>{e.preventDefault();void send()}}>
      <div className={s.heading}><div><strong>公众号图文</strong><span>{client.name} · {target.name} · {target.hint}</span></div><button type="button" disabled={busy} onClick={()=>{change();setCompose(false)}}>收起</button></div>
      <fieldset disabled={busy}>
        <label>分发账号<select aria-label="分发账号" value={account} onChange={e=>{change();setMode("draft");setAccount(e.target.value)}}>{view.accounts.filter(a=>a.capability==="publish"||a.capability==="draft").map(a=><option key={a.id} value={a.id}>{a.name} · {a.hint}</option>)}</select></label>
        <label>操作<select aria-label="操作" value={mode} onChange={e=>{change();setMode(e.target.value as Job["mode"])}}><option value="draft">存为草稿</option><option value="publish" disabled={target.capability!=="publish"}>正式发布</option></select></label>
        <label>标题<input type="text" value={title} required maxLength={32} onChange={e=>{change();setTitle(e.target.value)}}/></label>
        <label>正文<textarea rows={5} value={body} required maxLength={12000} onChange={e=>{change();setBody(e.target.value)}}/></label>
        <label>封面（PNG / JPEG，1 MB 内）<input aria-label="封面" type="file" accept="image/png,image/jpeg" required onChange={e=>{change();setCover(e.target.files?.[0]||null)}}/></label>
        <label>定时（北京时间，可留空）<input type="datetime-local" value={date} onChange={e=>{change();setDate(e.target.value)}}/></label>
        <label className={s.check}><input type="checkbox" required checked={confirm} onChange={e=>setConfirm(e.target.checked)}/>确认将本稿{mode==="draft"?"存到":"发布到"}「{target.name} · {target.hint}」</label>
        <button type="submit" disabled={!confirm||!permissible||!cover} className={s.primary}>{busy?"正在提交…":"确认入队"}</button>
      </fieldset>
    </form>}
    {!!view?.jobs.length&&<div className={s.results}>
      <div className={s.heading}><div><strong>分发结果</strong><span>逐账号记录</span></div><button type="button" onClick={()=>void reload()} disabled={busy}><RefreshCw size={14}/>刷新</button></div>
      {view.jobs.map(j=><article className={s.row} key={j.id}><div><b>{j.title}</b><small>{j.display} · {time(j.due)} · {j.mode==="draft"?"草稿":"发布"}</small><small>{j.message}{j.receipt?" · 平台编号 "+j.receipt:j.submitted?" · 提交号 "+j.submitted:""}</small></div>
        <div className={s.actions}><span className={s.status} data-status={j.status}>{states[j.status]||"待核对"}</span>
        {j.status==="needs_review"&&<a href="https://mp.weixin.qq.com/" target="_blank" rel="noopener noreferrer">去平台核对<ArrowUpRight size={13}/></a>}
        {view.canManage&&["queued","waiting_auth"].includes(j.status)&&!j.submitted&&<button disabled={busy} type="button" onClick={()=>void action({action:"cancelJob",id:j.id})}>取消</button>}</div>
      </article>)}
    </div>}
  </section>
}
