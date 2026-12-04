"use client"

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react"
import { ArrowUpRight, Check, ChevronDown, Link2, Plus, RefreshCw, ShieldCheck, Video, Send } from "lucide-react"
import { manualPublishingSites } from "@/lib/publishing-manual-sites"
import type { WorkspaceAccountAccess } from "@/types"
import s from "./official-account-panel.module.css"
import WechatDispatchPanel from "./wechat-dispatch-panel"

type Client = { id: string; name: string; teamId?: string }
type Identity = { id: string; name: string; hint: string }
type Account = Identity & { capability: "identity" | "video"; verifiedAt: string }
type Pending = Identity & { reauthId: string | null; video?: boolean }
type Attempt = { id: string; status: "waiting" | "pending" | "failed"; message?: string }
type Snapshot = {
  provider: "douyin"; enabled: boolean; canManage: boolean; writes?: boolean
  accounts: Account[]; pending: Pending[]; attempts: Attempt[]; jobs?: VideoJob[]
}
type Link = { url: string; requestId: string; expiresAt: string }
type VideoJob = { id: string; name: string; status: "queued" | "uploading" | "submitting" | "submitted" | "blocked" | "needs_review"; error: string | null }
const videoStatus = {
  queued: "等待提交", uploading: "上传中", submitting: "提交中", submitted: "已提交抖音",
  blocked: "未提交", needs_review: "结果待核对",
}
const videoWarnings: Record<string,string> = {
  reauth:"请重新授权此账号后再提交", access_changed:"账号或操作权限已变更", expired_queue:"本次任务已结束，可重新发起",
  upload_not_completed:"未能上传文件，未向抖音发起投稿", rejected:"抖音未接受投稿，请检查素材或账号状态",
  unavailable:"发视频能力暂不可用", cancelled:"已取消", account_removed:"账号已解除关联", storage_key_mismatch:"暂时不能读取投稿素材",
}
type Action = "start" | "confirm" | "dismiss" | "remove"
const endpoint = "/api/publishing-official"
const keyOf = (client: Client) => JSON.stringify([client.teamId || "", client.id])

async function jsonRequest<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, { ...init, cache: "no-store", credentials: "same-origin" })
  const result = await response.json().catch(() => null)
  if (!response.ok || !result) throw new Error(result?.error || "无法读取授权服务，请稍后重试。")
  return result as T
}

// Limit links to this provider's actual authorization endpoint, including in the browser fallback.
function isOfficialUrl(value: string): boolean {
  try {
    const url = new URL(value)
    const redirect = new URL(url.searchParams.get("redirect_uri") || "")
    const expected = ["client_key", "redirect_uri", "response_type", "scope", "state"]
    if ([...url.searchParams.keys()].length !== expected.length || !expected.every(name => url.searchParams.getAll(name).length === 1)) return false
    if (redirect.protocol !== "https:" || redirect.username || redirect.password || redirect.href !== redirect.origin + "/api/publishing-official/callback") return false
    return url.origin === "https://open.douyin.com" && !url.username && !url.password && !url.hash
      && url.pathname === "/platform/oauth/connect/" && url.searchParams.get("response_type") === "code"
      && !!url.searchParams.get("client_key") && !!url.searchParams.get("state")
      && ["user_info","user_info,video.create.bind"].includes(url.searchParams.get("scope") || "")
  } catch { return false }
}
const errorText = (error: unknown) => error instanceof Error ? error.message : "操作未完成，请重试。"

export default function OfficialAccountPanel({ access, initialClientId }: {
  access: WorkspaceAccountAccess; initialClientId?: string
}) {
  const [clients, setClients] = useState<Client[] | null>(null)
  const [error, setError] = useState("")
  const [load, setLoad] = useState(0)
  const [chosen, setChosen] = useState("")
  const [provider, setProvider] = useState<"douyin" | "wechat">("douyin")
  const { mode, teamId, clientId } = access
  useEffect(() => {
    const controller = new AbortController()
    jsonRequest<{ clients: Client[] }>("/api/account/clients", { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return
        const available = result.clients.filter(c => mode === "team" ? c.teamId === teamId
          : mode === "client" ? c.id === clientId && (!teamId || c.teamId === teamId) : !c.teamId)
        setClients(available)
        const contextual = available.find(c => c.id === initialClientId) || (available.length === 1 ? available[0] : undefined)
        setChosen(contextual ? keyOf(contextual) : "")
        setError("")
      })
      .catch(reason => { if (!controller.signal.aborted) { setClients(null); setError(errorText(reason)) } })
    return () => controller.abort()
  }, [mode, teamId, clientId, initialClientId, load])
  const selected = clients?.find(c => keyOf(c) === chosen)
  return <section className={s.panel} aria-label="官网授权账号">
    <header className={s.header}>
      <span className={s.icon}><ShieldCheck size={20} aria-hidden="true" /></span>
      <div><h2>官网授权账号</h2><p>在平台自己的登录页完成授权，回到这里确认归属。</p></div>
      {clients && clients.length > 0 && <label className={s.client}>所属客户
        <span><select aria-label="官网授权所属客户" value={chosen} onChange={e => setChosen(e.target.value)}>
          <option value="">请选择客户</option>
          {clients.map(c => <option key={keyOf(c)} value={keyOf(c)}>{c.name}</option>)}
        </select><ChevronDown size={13} aria-hidden="true" /></span>
      </label>}
    </header>
    {error ? <div role="alert" className={s.callout}>{error} <button onClick={() => setLoad(v => v + 1)}>重试</button></div>
      : !clients ? <p role="status" className={s.empty}>正在读取可用客户…</p>
      : !selected ? <p className={s.empty}>{clients.length ? "选择所属客户后，查看或添加账号。" : "当前工作区没有可关联的客户。"}</p>
      : <div className={s.providerPane}>
        <div className={s.providerSwitch} role="group" aria-label="官网平台">
          <button type="button" aria-pressed={provider==="douyin"} onClick={()=>setProvider("douyin")}>抖音</button>
          <button type="button" aria-pressed={provider==="wechat"} onClick={()=>setProvider("wechat")}>微信公众号</button>
        </div>
        {provider==="douyin"?<ClientBindings key={keyOf(selected)} client={selected}/>:<WechatDispatchPanel key={keyOf(selected)} client={selected}/>}
      </div>}
    <ManualSites />
  </section>
}

function ManualSites() {
  const [selected, setSelected] = useState("")
  const sites = manualPublishingSites()
  const site = sites.find(item => item.id === selected)
  return <details className={s.manual}>
    <summary>手动去平台官网</summary>
    <div><select value={selected} aria-label="选择平台官网" onChange={event => setSelected(event.target.value)}>
      <option value="">选择平台</option>
      {sites.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select>
    {site?.url ? <a href={site.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">前往{site.name}官网 <ArrowUpRight size={14}/></a>
      : site ? <span>暂无已核实的官网入口</span> : null}</div>
    <small>此入口只打开官网，不会绑定账号。</small>
  </details>
}

function ClientBindings({ client }: { client: Client }) {
  const [state, setState] = useState<Snapshot | null>(null)
  const [problem, setProblem] = useState("")
  const [notice, setNotice] = useState("")
  const [launch, setLaunch] = useState<Link | null>(null)
  const [busy, setBusy] = useState(false)
  const [removeId, setRemoveId] = useState("")
  const [composeId, setComposeId] = useState("")
  const composeAccount=state?.accounts.find(a=>a.id===composeId&&a.capability==="video")
  const query=useCallback(()=>{
    const q=new URLSearchParams({clientId:client.id})
    if(client.teamId)q.set("teamId",client.teamId)
    return q
  },[client.id,client.teamId])
  const currentLink = useRef<Link | null>(null)
  const alive = useRef(false), mutation = useRef(false), lastRead = useRef(0)
  const read = useCallback(async () => {
    const readId = ++lastRead.current
    const q = query()
    try {
      const result = await jsonRequest<Snapshot>(endpoint + "?" + q)
      if (alive.current && readId === lastRead.current) {
        setState(result)
        const link = currentLink.current
        if (link && !result.attempts?.some(a => a.id === link.requestId) && !result.pending.some(a => a.id === link.requestId)) {
          if (Date.parse(link.expiresAt) <= Date.now()) setNotice("这次授权已过期，请重新发起。")
          currentLink.current = null
        }
        setLaunch(current => current && result.attempts?.some(a => a.id === current.requestId && a.status === "waiting") ? current : null)
        setProblem("")
      }
    } catch (reason) {
      if (alive.current && readId === lastRead.current) {
        setProblem(errorText(reason)); setState(null); setLaunch(null)
      }
    }
  }, [query])
  useEffect(() => {
    alive.current = true
    let active = true
    void Promise.resolve().then(() => { if (active) return read() })
    const onFocus = () => { if (!mutation.current) void read() }
    window.addEventListener("focus", onFocus)
    return () => { active = false; alive.current = false; window.removeEventListener("focus", onFocus) }
  }, [read])
  const waiting = !!launch || !!state?.attempts?.some(a => a.status === "waiting")
  const posting=!!state?.jobs?.some(j=>["queued","uploading","submitting"].includes(j.status))
  useEffect(() => {
    if (!waiting&&!posting) return
    const timer = window.setInterval(() => { if (!document.hidden && !mutation.current) void read() }, 2400)
    return () => window.clearInterval(timer)
  }, [waiting, posting, read])

  const act = async (action: Action, id?: string, video?: true) => {
    if (!state?.canManage || mutation.current || (action === "start" && !state.enabled)) return
    ++lastRead.current; mutation.current = true; setBusy(true); setNotice(""); setProblem("")
    const bridge = window.shituDesktop as (typeof window.shituDesktop & { openOfficialAuthorization?: (url: string) => Promise<boolean> })
    // Open synchronously during the click so browsers don't suppress an asynchronous popup.
    let tab: Window | null = null, navigated=false
    if(action==="start"&&!bridge?.openOfficialAuthorization){
      try{tab=window.open("about:blank","_blank");if(tab){tab.opener=null;tab.document.title="打开抖音官网"}}catch{tab?.close();tab=null}
    }
    try {
      const result = await jsonRequest<Link | { ok: boolean }>(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, clientId: client.id, teamId: client.teamId, id, video }),
      })
      if (!alive.current) return
      if (action === "start") {
        if (!("url" in result) || !isOfficialUrl(result.url)) throw new Error("授权地址无法核实，请重新发起。")
        currentLink.current = result
        setLaunch(result)
        if (bridge?.openOfficialAuthorization) {
          let opened = false
          try { opened = await bridge.openOfficialAuthorization(result.url) } catch { /* Keep the direct link available. */ }
          if (!opened && alive.current) setNotice("可点下方链接手动打开官网。")
        } else if(tab&&!tab.closed) {
          try{tab.location.replace(result.url);navigated=true}catch{setNotice("可点下方链接手动打开官网。")}
        } else {
          setNotice("可点下方链接手动打开官网。")
        }
      } else {
        currentLink.current = null; setLaunch(null); setRemoveId("")
        setNotice(action === "confirm" ? "已确认账号归属，可继续添加同平台账号。" : action === "remove" ? "已解除此账号与该客户的关联。" : "已取消这次授权请求。")
      }
      if (alive.current) await read()
    } catch (reason) {
      if (alive.current) {
        await read()
        if (alive.current) setProblem(errorText(reason))
      }
    } finally {
      if(tab&&!navigated&&!tab.closed)tab.close()
      mutation.current = false
      if (alive.current) setBusy(false)
    }
  }
  const cancelVideo = async (id:string) => {
    if(mutation.current||!state?.canManage)return
    ++lastRead.current;mutation.current=true;setBusy(true);setNotice("");setProblem("")
    try{
      const params=query();params.set("jobId",id)
      await jsonRequest(endpoint+"/douyin/video?"+params,{method:"DELETE"})
      if(alive.current)await read()
    }catch(reason){if(alive.current){await read();setProblem(errorText(reason))}}
    finally{mutation.current=false;if(alive.current)setBusy(false)}
  }
  const attempts = state?.attempts?.filter(a => a.status !== "pending" && !state.pending.some(p => p.id === a.id)) || []
  return <div className={s.body}>
    {problem && <div className={s.callout} role="alert">{problem} <button onClick={() => void read()} disabled={busy}>刷新</button></div>}
    {notice && <p role="status" className={s.notice}><Check size={14} aria-hidden="true"/>{notice}</p>}
    {!state && !problem && <p role="status" className={s.empty}>正在读取官网账号…</p>}
    {state && <>
      <div className={s.toolbar}>
        <div><strong>抖音</strong><span className={s.scope}>{state.writes?"官网绑定与视频投稿":"仅验证账号身份"}</span></div>
        {state.enabled && state.canManage && <button className={s.primary} disabled={busy || waiting || !!state.pending.length} onClick={() => void act("start")}>
          <Plus size={15}/>{state.accounts.length ? "继续添加抖音账号" : "添加抖音账号"}
        </button>}
      </div>
      {!state.enabled && <p className={s.empty}>抖音官网授权暂未启用。</p>}
      {!state.canManage && <p className={s.empty}>你可以查看该客户的已绑定账号。</p>}
      {attempts.map(a => <div key={a.id} className={s.request} aria-live="polite">
        <span><b>{a.status === "failed" ? "本次授权未完成" : "等待官网授权"}</b>
          <small>{a.message || (a.status === "waiting" ? "完成官网验证后，返回这里核对账号。" : "可重新发起授权。")}</small>
        </span>
        <div>{launch?.requestId === a.id && a.status === "waiting" &&
          <a href={launch.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">打开抖音官网<ArrowUpRight size={14}/></a>}
          {state.canManage && <button disabled={busy} onClick={() => void act("dismiss", a.id)}>{a.status === "failed" ? "清除提示" : "取消本次授权"}</button>}
        </div>
      </div>)}
      {state.pending.map(p => <div key={p.id} className={s.request}>
        <span><b>{p.reauthId ? "确认重新授权" : "确认账号归属"}</b><small>将「{p.name || "抖音账号"} · {p.hint}」关联至「{client.name}」{p.video?"，并保留发视频权限":""}</small></span>
        {state.canManage && <div><button className={s.primary} disabled={busy || !state.enabled} onClick={() => void act("confirm", p.id)}>确认绑定</button>
          <button disabled={busy} onClick={() => void act("dismiss", p.id)}>不是这个账号</button></div>}
      </div>)}
      {!!state.accounts.length && <ul className={s.accounts}>{state.accounts.map(a => <li key={a.id}>
        <Link2 size={16} aria-hidden="true" />
        <div><b>{a.name || "抖音账号"}</b><small>识别码 {a.hint} · {a.capability==="video"?"可以发视频":"身份已验证"}</small></div>
        {state.canManage && (removeId === a.id
          ? <div className={s.remove}><span>解除与「{client.name}」的关联？</span><button disabled={busy} onClick={() => void act("remove", a.id)}>确认解除</button><button onClick={() => setRemoveId("")} disabled={busy}>保留</button></div>
          : <div className={s.rowActions}>
            {state.writes&&a.capability==="video"&&<button className={s.primary} disabled={busy} onClick={()=>setComposeId(a.id)}><Video size={14} aria-hidden="true"/>发视频</button>}
            {state.enabled && <button disabled={busy || waiting || !!state.pending.length} onClick={() => void act("start", a.id, state.writes ? true : undefined)}><RefreshCw size={13}/>{state.writes&&a.capability==="identity"?"授权发视频":"重新授权"}</button>}
            <button disabled={busy} onClick={() => setRemoveId(a.id)}>解除关联</button></div>)}
      </li>)}</ul>}
      {state.writes&&state.canManage&&composeAccount&&<VideoForm key={composeAccount.id} account={composeAccount} url={endpoint+"/douyin/video?"+query()}
        close={()=>setComposeId("")} accepted={()=>{setComposeId("");setNotice("投稿已入队，可在下方查看处理结果。");void read()}}/>}
      {!!state.jobs?.length&&<details className={s.videoLog} open={posting||undefined}>
        <summary>投稿记录 <span>{state.jobs.length}</span></summary>
        <ul className={s.accounts}>{state.jobs.map(job=><li key={job.id}>
          <Video size={15} aria-hidden="true"/>
          <div><b>{job.name} · {videoStatus[job.status]}</b>
            {job.status==="submitted"&&<small>是否公开以抖音审核结果为准</small>}
            {job.status==="needs_review"&&<small>请先到抖音核对，系统不会自动补发</small>}
            {job.status==="blocked"&&job.error&&<small>{videoWarnings[job.error]||"本次未提交"}</small>}
          </div>
          {state.canManage&&["queued","uploading"].includes(job.status)&&<div className={s.rowActions}><button disabled={busy} onClick={()=>void cancelVideo(job.id)}>取消投稿</button></div>}
        </li>)}</ul>
      </details>}
      {state.enabled && !state.accounts.length && !state.pending.length && !attempts.length && <p className={s.empty}>该客户还没有通过官网绑定的抖音账号。</p>}
    </>}
  </div>
}

function VideoForm({account,url,close,accepted}:{account:Account;url:string;close:()=>void;accepted:()=>void}){
  const [busy,setBusy]=useState(false),[problem,setProblem]=useState("")
  const request=useRef(""),active=useRef(false)
  const send=async(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault()
    if(active.current)return
    const form=new FormData(e.currentTarget)
    const file=form.get("video")
    if(!(file instanceof File)||!file.size||file.size>16*1024*1024){setProblem("请选择不超过 16 MB 的 MP4 文件。");return}
    request.current||=crypto.randomUUID()
    form.set("requestKey",request.current)
    form.set("account",account.id)
    active.current=true;setBusy(true);setProblem("")
    try{await jsonRequest(url,{method:"POST",body:form});accepted()}
    catch(reason){setProblem(errorText(reason))}
    finally{active.current=false;setBusy(false)}
  }
  return <form className={s.videoForm} aria-label="抖音视频投稿" onSubmit={send} onChange={()=>{request.current="";setProblem("")}}>
    <strong><Video size={16} aria-hidden="true"/>向「{account.name}」投稿</strong>
    <fieldset disabled={busy}>
      <label>视频 <input required type="file" name="video" accept="video/mp4,.mp4"/></label>
      <label>文案 <textarea required name="caption" rows={3} maxLength={2000} placeholder="填写 1–1000 字"/></label>
      <label>可见范围 <select required name="visibility" defaultValue=""><option value="" disabled>请选择</option><option value="0">公开</option><option value="1">仅自己可见</option><option value="2">仅好友可见</option></select></label>
      <label className={s.confirm}><input required type="checkbox" name="confirmed" value="yes"/>确认由此账号向抖音提交</label>
    </fieldset>
    {problem&&<p role="alert" className={s.callout}>{problem}</p>}
    <div className={s.formActions}>
      <button type="button" onClick={close} disabled={busy}>关闭</button>
      <button className={s.primary} type="submit" disabled={busy}><Send size={14} aria-hidden="true"/>{busy?"正在上传…":"确认投稿"}</button>
    </div>
  </form>
}
