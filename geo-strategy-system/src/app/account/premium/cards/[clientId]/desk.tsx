"use client"
import { useEffect, useRef, useState } from "react"
import QRCode from "qrcode"
import Image from "next/image"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { ModuleBadge } from "@/components/ui/module-icon"
import { Recorder } from "@/components/premium-card/recorder"
import { maxMeetingSeconds, resourceKinds, type CardSettings, type FileInfo, type FileKind, type ManageView } from "@/lib/premium-card/types"
import { uploadOfficeFile } from "@/lib/premium-card/upload-client"
const panel="geo-panel scroll-mt-24 space-y-4 p-5", ctl="geo-control mt-1 block px-3 py-2 text-sm", btn="rounded-lg bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50", outline="rounded-lg border border-border px-3 py-2 text-sm hover:border-primary hover:text-primary disabled:opacity-50"
const initialCard=():CardSettings=>({id:"",revision:0,enabled:false,name:"",role:"",greeting:"",contact:"",sources:[],files:[]})
async function api(url:string,init?:RequestInit) {
  const res=await fetch(url,{cache:"no-store",...init}),data=await res.json()
  if (!res.ok) throw Error(data.error||"操作未完成。")
  return data
}
const send=(data:unknown,method="POST"):RequestInit=>({method,headers:{"Content-Type":"application/json"},body:JSON.stringify(data)})
function pickfile(f:FileInfo) {return f.kind in resourceKinds}
function Share({id}:{id:string}) {
  const [qr,setQr]=useState("")
  useEffect(()=>{let on=true;QRCode.toDataURL(location.origin+"/premium-card/"+id,{width:160,margin:2}).then(v=>{if(on)setQr(v)}).catch(()=>{});return()=>{on=false}},[id])
  return <div className="flex items-center gap-3">{qr&&<Image src={qr} alt="公开名片二维码" width={90} height={90} unoptimized/>}<a className="text-blue-700 underline" target="_blank" rel="noreferrer" href={"/premium-card/"+id}>打开并分享员工名片 ↗</a></div>
}
export type OfficeTool = "cards" | "meeting" | "ppt"
export function EmployeeDesk({clientId,initial,tool="cards"}:{clientId:string;initial:ManageView;tool?:OfficeTool}) {
  const router = useRouter()
  useEffect(() => {
    if (tool === "cards" && window.location.hash === "#employee-office") router.replace("/account/premium/cards/" + encodeURIComponent(clientId) + "?tool=ppt", { scroll: false })
  }, [clientId, router, tool])
  const base="/api/account/premium/"+encodeURIComponent(clientId)+"/cards"
  const [view,setView]=useState(initial),[c,setC]=useState(initial.cards[0]||initialCard()),[busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[error,setError]=useState("")
  const [kind,setKind]=useState<FileKind>(tool === "meeting" ? "recording" : "poster"),[upTitle,setUpTitle]=useState(""),[file,setFile]=useState<File|null>(null),[progress,setProgress]=useState("")
  const jobKind = tool === "meeting" ? "meeting" : "presentation"
  const [title,setTitle]=useState(""),[brief,setBrief]=useState(""),[recording,setRec]=useState(""),[confirmed,setConfirmed]=useState(false)
  const [lastJob,setLastJob]=useState<{digest:string;key:string}|null>(null)
  const fileInput = useRef<HTMLInputElement | null>(null)
  const observedJobs = useRef<{ clientId: string; jobs: ManageView["jobs"] } | null>(null)
  useEffect(() => {
    const previous = observedJobs.current
    observedJobs.current = { clientId, jobs: view.jobs }
    if (previous?.clientId === clientId && view.jobs.some(job =>
      (job.status === "settled" || job.status === "released")
      && previous.jobs.some(prior => prior.id === job.id && prior.status === "reserved"))) {
      window.dispatchEvent(new Event("credits:refresh"))
    }
  }, [clientId, view.jobs])
  const pending=view.jobs.some(j=>j.status==="reserved")
  useEffect(()=>{if(!pending)return;let live=true;const t=setInterval(()=>{api(base).then((v:ManageView)=>{if(live)setView(v)}).catch(()=>{})},4500);return()=>{live=false;clearInterval(t)}},[pending,base])
  const refresh=async():Promise<ManageView>=>{const v=await api(base);setView(v);return v}
  const work=async(fn:()=>Promise<void>)=>{setBusy(true);setNotice("");setError("");try{await fn()}catch(e){setError(e instanceof Error?e.message:"连接中断，请重新载入后查看。")}finally{setBusy(false);setProgress("");window.dispatchEvent(new Event("credits:refresh"))}}
  const set=(patch:Partial<CardSettings>)=>setC(old=>({...old,...patch}))
  async function save(){await work(async()=>{const valid=c.sources.filter(r=>view.sources.some(s=>s.assetId===r.assetId&&s.version===r.version))
    const {id}=await api(base,send({...c,id:c.id||null,sources:valid},"PUT"));const v=await refresh();setC(v.cards.find(x=>x.id===id)!);setNotice("名片设置已保存。")})}
  async function upload(){await work(async()=>{if(!file)throw Error("请选择文件。")
    const {id}=await uploadOfficeFile(base,file,kind,upTitle.trim()||file.name,setProgress);await refresh()
    if(kind==="recording"){setRec(id);setTitle(current=>current||upTitle.trim()||file.name);setConfirmed(false)}setNotice(kind==="recording"?"录音已上传并选中，可继续生成会议纪要。":"已存入品牌私有资料，勾选名片公开文件后才会对外展示。");setFile(null);setUpTitle("");if(fileInput.current)fileInput.current.value=""})}
  async function start(){await work(async()=>{
    const data={kind:jobKind,title,brief:jobKind==="presentation"?brief:undefined,recordingId:jobKind==="meeting"?recording:undefined,confirmCredits:confirmed?100:0}
    const digest=JSON.stringify(data), key=lastJob?.digest===digest?lastJob.key:crypto.randomUUID();setLastJob({digest,key})
    await api(base+"/jobs",send({...data,requestId:key}));await refresh();setNotice("任务已提交，可在交付记录中查看或取回。")
    setConfirmed(false);setLastJob(null);setTitle("");setBrief("")
  })}
  const recordings=view.files.filter(f=>f.kind==="recording"),record=recordings.find(f=>f.id===recording)
  const currentSources = c.sources.filter(ref => view.sources.some(source => source.assetId === ref.assetId && source.version === ref.version))
  const staleSources = c.sources.length - currentSources.length
  const dirtyCard = tool === "cards" && JSON.stringify(c) !== JSON.stringify(view.cards.find(card => card.id === c.id) || initialCard())
  const jobs = view.jobs.filter(job => job.kind === jobKind)
  const files = view.files.filter(item => tool === "meeting" ? item.kind === "recording" || item.kind === "recap" : tool === "ppt" ? item.kind === "ppt" : pickfile(item))
  useEffect(() => {
    if (!dirtyCard) return
    const unload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = "" }
    const leave = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null
      if (link && link.getAttribute("target") !== "_blank" && !window.confirm("名片还有未保存修改，确认离开并放弃？")) { event.preventDefault(); event.stopPropagation() }
    }
    window.addEventListener("beforeunload", unload); document.addEventListener("click", leave, true)
    return () => { window.removeEventListener("beforeunload", unload); document.removeEventListener("click", leave, true) }
  }, [dirtyCard])
  function selectCard(card: CardSettings) {
    if (!dirtyCard || window.confirm("当前名片尚未保存，确认切换并放弃修改？")) setC(card)
  }
  return <div className="space-y-5">
    <nav aria-label="办公工具" className="flex flex-wrap gap-x-5 gap-y-1 border-b border-border">
      {([["cards", "员工名片"], ["meeting", "会议纪要"], ["ppt", "PPT 制作"]] as const).map(([key, label]) => <Link key={key} href={"/account/premium/cards/" + encodeURIComponent(clientId) + "?tool=" + key} aria-current={tool === key ? "page" : undefined} className={"inline-flex items-center gap-2 border-b-2 px-1 py-3 text-sm font-medium " + (tool === key ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground")}><ModuleBadge module={key} size="sm" />{label}</Link>)}
    </nav>
    {notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">{notice}</p>}
    {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}

    {tool === "cards" && <section className={panel} id="employee-cards">
      <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="geo-panel-title">员工名片</h2><button className={outline} onClick={() => selectCard(initialCard())}>新增员工</button></div>
      {view.cards.length > 0 && <div className="flex flex-wrap gap-2">{view.cards.map(card => <button key={card.id} aria-pressed={c.id === card.id} className={outline + " aria-pressed:border-primary aria-pressed:bg-secondary aria-pressed:text-primary"} onClick={() => selectCard(card)}>{card.name} · {card.enabled ? "已公开" : "草稿"}</button>)}</div>}
      <div className="grid gap-4 sm:grid-cols-2">{(["name", "role", "contact", "greeting"] as const).map((key, i) => <label key={key} className="block text-sm">{["员工姓名", "岗位或专属角色", "对外联系方式", "欢迎语"][i]}<input className={ctl} maxLength={[64, 100, 160, 250][i]} value={c[key]} onChange={event => set({ [key]: event.target.value })} /></label>)}</div>
      <details key={c.id || "new-card"} open={!c.id || staleSources > 0} className="border-t border-border pt-4">
        <summary className="cursor-pointer text-sm font-medium">公开资料与文件 · {currentSources.length} 条资料、{c.files.length} 份文件</summary>
        <div className="mt-4 space-y-5">
          {staleSources > 0 && <p role="alert" className="text-sm text-amber-800">{staleSources} 条资料的版本已变化，请核对并重新勾选。旧版本不再用于访客回答。</p>}
          <fieldset className="space-y-2"><legend className="mb-2 text-sm font-medium">访客问答可使用的资料版本</legend><p className="text-xs leading-5 text-muted-foreground">来自品牌知识库；仅使用勾选版本。资料更新后须重新勾选，旧版答复同时失效。</p>
            {view.sources.length === 0 && <p className="text-sm text-muted-foreground">先在企业资料库添加并审核资料。</p>}
            {view.sources.map(source => <label key={source.assetId} className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={c.sources.some(ref => ref.assetId === source.assetId && ref.version === source.version)} onChange={event => set({ sources: [...c.sources.filter(ref => ref.assetId !== source.assetId), ...(event.target.checked ? [{ assetId: source.assetId, version: source.version }] : [])] })} /><span>{source.title}</span></label>)}
          </fieldset>
          <fieldset className="space-y-2"><legend className="mb-2 text-sm font-medium">准许公开展示和发送的文件</legend><p className="text-xs leading-5 text-muted-foreground">上传文件默认私有。只有这里勾选并保存的文件可向访客展示；会议录音和复盘保持私有。</p>
            {!view.files.some(pickfile) && <p className="text-sm text-muted-foreground">在下方上传产品文件，或在 PPT 制作中生成演示文稿。</p>}
            {view.files.filter(pickfile).map(item => <label key={item.id} className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={c.files.includes(item.id)} onChange={event => set({ files: event.target.checked ? [...c.files, item.id] : c.files.filter(id => id !== item.id) })} /><span>{item.title}</span></label>)}
          </fieldset>
        </div>
      </details>
      <label className="flex items-start gap-2 text-sm leading-6"><input type="checkbox" className="mt-1" checked={c.enabled} onChange={event => set({ enabled: event.target.checked })} /><span>开放这张名片及访客接待，保存后立即生效。</span></label>
      <div className="flex flex-wrap items-center gap-4"><button className={btn} disabled={busy || !dirtyCard} onClick={save}>保存名片设置</button>{dirtyCard && <span className="text-sm text-amber-800">有未保存修改</span>}</div>
      {c.id && view.cards.find(card => card.id === c.id)?.enabled && <Share id={c.id} />}
    </section>}

    {tool !== "ppt" && <details className={panel} open={tool === "meeting"} id="employee-files">
      <summary className="cursor-pointer text-base font-semibold">{tool === "meeting" ? "上传或录制会议音频" : "上传产品资料"}</summary>
      <p className="text-sm leading-6 text-muted-foreground">{tool === "meeting" ? "录音与复盘仅品牌内部可见。请取得参会人同意后录音；单文件最多 100 MB，单次处理上限 120 分钟。" : "文件默认私有，单份最多 100 MB。上传后可在名片中逐份授权公开。"}</p>
      {tool === "cards" && <label className="block text-sm">资料类型<select className={ctl} value={kind} onChange={event => { setKind(event.target.value as FileKind); setFile(null) }}>{Object.entries(resourceKinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>}
      <label className="block text-sm">{tool === "meeting" ? "会议名称" : "资料标题"}<input className={ctl} placeholder="不填时使用文件名" maxLength={120} value={upTitle} onChange={event => setUpTitle(event.target.value)} /></label>
      {kind === "recording" && <Recorder disabled={busy} onFile={setFile} />}
      <input ref={fileInput} key={kind} aria-label={tool === "meeting" ? "选择会议录音" : "选择上传文件"} type="file" accept={kind === "recording" ? "audio/*" : kind === "poster" || kind === "panorama" ? "image/jpeg,image/png,image/webp" : kind === "video" ? "video/mp4,video/webm" : kind === "ppt" ? ".pptx" : "application/pdf"} onChange={event => setFile(event.target.files?.[0] || null)} className="block max-w-full text-sm" />
      {file && <p className="text-sm">{file.name} · {(file.size / 1e6).toFixed(2)} MB</p>}
      <button className={tool === "meeting" ? outline : btn} disabled={busy || !file} onClick={upload}>{progress || (tool === "meeting" ? "上传并选中录音" : "存入私有资料")}</button>
      {view.uploads.length > 0 && <details className="border-t border-border pt-3"><summary className="cursor-pointer text-sm">未完成上传 · {view.uploads.length} 份</summary><p className="mt-2 text-xs text-muted-foreground">最多保留 2 份、共 200 MB；24 小时后清理。</p>{view.uploads.map(item => <div key={item.id} className="mt-3 flex flex-wrap items-center gap-3 text-sm"><span>未完成资料 · {(item.bytes / 1e6).toFixed(2)} MB</span><button disabled={busy} className={outline} onClick={() => work(async () => { await api(base + "/parts/" + item.id, { method: "DELETE" }); await refresh() })}>取消这份上传</button></div>)}</details>}
    </details>}

    {tool !== "cards" && <section className={panel} id="employee-office">
      <h2 className="geo-panel-title">{tool === "meeting" ? "生成会议纪要" : "制作可编辑 PPTX"}</h2>
      {tool === "meeting" && <>
        <label className="block text-sm">使用录音<select value={recording} className={ctl} onChange={event => { setRec(event.target.value); setConfirmed(false) }}><option value="">选择已有录音，或在上方上传</option>{recordings.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
        {record && <p className="text-sm text-muted-foreground">已选 {record.title} · {Math.floor(record.seconds! / 60)} 分 {Math.floor(record.seconds! % 60)} 秒。<a className="ml-2 text-primary underline" target="_blank" rel="noreferrer" href={base + "/files/" + record.id}>查看录音</a></p>}
      </>}
      <label className="block text-sm">{tool === "meeting" ? "纪要标题" : "PPT 标题"}<input value={title} onChange={event => setTitle(event.target.value)} maxLength={90} className={ctl} /></label>
      {tool === "ppt" && <label className="block text-sm">演示简报<textarea rows={6} className={ctl} maxLength={20000} value={brief} onChange={event => setBrief(event.target.value)} placeholder="填写受众、需讲清的事实、产品资料和目标。" /></label>}
      <label className="flex items-start gap-2 text-sm leading-6"><input type="checkbox" className="mt-1" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /><span>{tool === "meeting" ? "已取得录音同意，确认转写与总结" : "确认生成本份 PPT"}扣本品牌高级版 100 积分。失败退回预留积分，重复下载免费。</span></label>
      {tool === "meeting" && record && record.seconds! > maxMeetingSeconds && <p role="alert" className="text-sm text-red-700">这份录音超过 120 分钟，请联系运营安排；尚未扣分。</p>}
      <button className={btn} disabled={busy || !confirmed || !title.trim() || (jobKind === "meeting" ? !record || record.seconds! > maxMeetingSeconds : !brief.trim())} onClick={start}>{tool === "meeting" ? "生成会议纪要" : "生成可编辑 PPTX"} · 100 积分</button>
    </section>}

    {tool !== "cards" && jobs.length > 0 && <section className={panel}>
      <div className="flex items-center justify-between gap-3"><h2 className="font-semibold">交付记录</h2><button className={outline} disabled={busy} onClick={() => work(async () => { await refresh() })}>刷新</button></div>
      {jobs.map(job => <div key={job.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-3"><div><p className="font-medium">{job.title}</p><p className="mt-1 text-xs text-muted-foreground">{job.phase} · {job.status === "settled" ? "已用 100 积分" : job.status === "reserved" ? "处理中，预留 100 积分" : "已退回 100 积分"}</p></div>
        {job.fileId && <a className="text-sm text-primary underline" href={base + "/files/" + job.fileId} target="_blank" rel="noreferrer">{job.kind === "meeting" ? "查看逐字稿和纪要" : "下载 PPTX"}</a>}
        {job.status === "reserved" && <button className={outline} disabled={busy} onClick={() => work(async () => { await api(base + "/jobs/" + job.requestId, { method: "POST" }); await refresh(); setNotice("已检查原任务，可继续查看交付状态。") })}>继续原任务</button>}
      </div>)}
    </section>}

    <details className={panel}>
      <summary className="cursor-pointer text-sm font-medium">{tool === "meeting" ? "私有录音与复盘" : tool === "ppt" ? "PPT 文件" : "品牌文件"} · {files.length} 份</summary>
      <p className="text-xs leading-5 text-muted-foreground">品牌文件与语音空间共用：已用 {(view.storage.used / 1e6).toFixed(1)} MB / {(view.storage.limit / 1e9).toFixed(1)} GB。删除已上传素材会同时从所有名片撤回。</p>
      {files.length === 0 ? <p className="text-sm text-muted-foreground">尚无此类文件。</p> : files.map(item => <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-3 text-sm"><span className="break-words">{item.title} · {item.kind === "recording" ? "私有录音" : item.kind === "recap" ? "私有复盘" : resourceKinds[item.kind]}</span><div className="flex items-center gap-3"><a target="_blank" rel="noreferrer" className="text-primary underline" href={base + "/files/" + item.id}>打开</a>
        {!view.jobs.some(job => job.fileId === item.id) && <button disabled={busy} className="text-red-700 underline" onClick={() => { if (window.confirm("删除这份已上传文件并从所有员工名片撤回？请先保存所需副本。")) void work(async () => { await api(base + "/files/" + item.id, { method: "DELETE" }); const latest = await refresh(); if (c.id) { if (dirtyCard) setC(current => ({ ...current, files: current.files.filter(id => id !== item.id) })); else setC(latest.cards.find(card => card.id === c.id) || initialCard()) }; setNotice("文件已删除并撤回公开授权。") }) }}>删除</button>}
      </div></div>)}
    </details>
    <Link className="inline-flex text-sm text-primary hover:underline" href={"/account/premium?brand=" + encodeURIComponent(clientId) + "#usage"}>查看积分明细</Link>
  </div>
}
