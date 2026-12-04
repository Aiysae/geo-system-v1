"use client"
import { useEffect, useState } from "react"
import Image from "next/image"
import { Recorder } from "@/components/premium-card/recorder"
import { Panorama } from "@/components/premium-card/panorama"
import { PdfPreview } from "@/components/premium-card/pdf-preview"
import { resourceKinds, type CardReply, type PublicCard, type PublicFile } from "@/lib/premium-card/types"
const outline="rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:opacity-50",solid="rounded-lg bg-[#174c49] px-4 py-2 text-sm text-white disabled:opacity-50"
async function json(url:string,init?:RequestInit) {const res=await fetch(url,{cache:"no-store",...init}),d=await res.json();if(!res.ok)throw Error(d.error||"请求未完成");return d}
function Material({file,base,preview=false}:{file:PublicFile;base:string;preview?:boolean}) {
  const href=base+"/files/"+file.id
  return <article className="space-y-2 rounded-xl border border-[#d6e2dd] bg-white p-4"><p className="text-xs text-[#44796c]">{resourceKinds[file.kind]}</p>
    <a target="_blank" rel="noreferrer" href={href} className="font-medium underline underline-offset-4">{file.title}</a>
    {preview&&file.kind==="panorama"&&<Panorama src={href} title={file.title}/>}
    {preview&&file.kind==="poster"&&<a href={href} target="_blank" rel="noreferrer" className="relative mt-2 block h-64"><Image unoptimized fill sizes="(max-width: 768px) 95vw, 720px" alt={file.title} src={href} className="rounded object-contain"/></a>}
    {preview&&file.kind==="video"&&<video controls playsInline preload="metadata" className="w-full rounded" src={href}/>}
    {preview&&(file.kind==="pdf"||file.kind==="quote")&&<PdfPreview src={href} title={file.title}/>}</article>
}
export function VisitorCard({card}:{card:PublicCard}) {
  const base="/api/premium-card/"+card.id, storage="premium-card-turn:"+card.id
  const [ready,setReady]=useState(false),[busy,setBusy]=useState(false),[error,setErr]=useState(""),[id,setId]=useState(""),[reply,setReply]=useState<CardReply|null>(null)
  const [question,setQ]=useState(""),[sound,setSound]=useState<File|null>(null),[contact,setContact]=useState(""),[message,setMsg]=useState(""),[sent,setSent]=useState(false)
  useEffect(()=>{let live=true
    json(base).then(async()=>{if(!live)return;setReady(true);let last:string|null=null;try{last=localStorage.getItem(storage)}catch{}
      if(last){setId(last);const d=await json(base+"/receipts/"+last);if(live)setReply(d)}}).catch(e=>live&&setErr(e.message))
    return()=>{live=false}},[base,storage])
  async function run(f:()=>Promise<void>){setErr("");setBusy(true);try{await f()}catch(e){setErr(e instanceof Error?e.message:"连接中断，可查看原答复。")}finally{setBusy(false)}}
  async function ask(voice:boolean) {await run(async()=>{
    const k=crypto.randomUUID();setId(k);setReply(null);try{localStorage.setItem(storage,k)}catch{}
    const d=await json(base+"/"+(voice?"voice":"text")+"/"+k,voice?{method:"POST",body:sound}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({question})});setReply(d)
  })}
  return <main className="min-h-screen bg-[#edf2ef] p-4 text-[#192e2e] sm:py-10"><div className="mx-auto max-w-3xl space-y-4">
    <header className="rounded-2xl bg-[#173f3c] px-6 py-9 text-white sm:px-9"><p className="text-xs tracking-widest text-[#b9dcd0]">员工智能名片</p><h1 className="mt-4 text-3xl font-semibold">{card.name}</h1>
      <p className="mt-2 text-[#d4e6df]">{card.role}</p>{card.greeting&&<p className="mt-5 whitespace-pre-line leading-7">{card.greeting}</p>}</header>
    <section className="space-y-4 rounded-2xl bg-white p-6"><h2 className="text-xl font-semibold">咨询数字员工</h2>
      <form onSubmit={e=>{e.preventDefault();void ask(false)}} className="flex gap-2"><input aria-label="想了解的问题" placeholder="例如：有产品报价单吗？" maxLength={500} value={question} onChange={e=>setQ(e.target.value)} className="min-w-0 flex-1 rounded-lg border px-3"/><button className={solid} disabled={!ready||busy||!question.trim()}>提问</button></form>
      <div className="space-y-2 rounded-xl bg-[#f2f6f4] p-4"><h3 className="font-medium">语音提问</h3><p className="text-xs text-slate-600">录制或选择一段不超过 30 秒的语音。发送后由企业接待服务转写并以语音回复。</p>
        <Recorder limit={29} disabled={!ready||busy} onFile={setSound}/><input type="file" aria-label="选择提问录音" accept="audio/*" onChange={e=>setSound(e.target.files?.[0]||null)} className="block max-w-full text-xs"/>
        {sound&&<button className={outline} disabled={busy||!ready} onClick={()=>ask(true)}>发送语音 · {sound.name}</button>}</div>
      {reply&&<div aria-live="polite" className="space-y-3 border-l-2 border-[#518979] pl-4"><p className="whitespace-pre-wrap">{reply.text}</p>
        {reply.audio&&id&&<audio key={id} autoPlay controls src={base+"/receipts/"+id+"/audio"}/>}
        {reply.files.map(f=><Material key={f.id} file={f} base={base}/>)}
        {reply.status==="handoff"&&<a className="underline" href="#message-card">给{card.name}留言</a>}</div>}
      {id&&<div className="flex flex-wrap gap-2"><button className={outline} disabled={busy||!ready} onClick={()=>run(async()=>setReply(await json(base+"/receipts/"+id)))}>查看原答复</button>
        {reply?.status==="pending"&&<button className={outline} disabled={busy} onClick={()=>run(async()=>setReply(await json(base+"/resume/"+id,{method:"POST"})))}>继续原提问</button>}</div>}</section>
    {card.files.length>0&&<section className="space-y-3 rounded-2xl bg-[#e1ebe5] p-6"><h2 className="text-xl font-semibold">产品与资料</h2>{card.files.map(f=><Material key={f.id} file={f} base={base} preview/>)}</section>}
    <section id="message-card" className="space-y-3 rounded-2xl bg-white p-6"><h2 className="text-xl font-semibold">留言卡</h2><p className="text-sm">联系{card.name}：{card.contact}</p>
      <form className="space-y-2" onSubmit={e=>{e.preventDefault();void run(async()=>{await json(base+"/message",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({contact,message})});setSent(true)})}}>
        <input className="w-full rounded-lg border p-2" aria-label="联系方式" placeholder="您的联系方式" required maxLength={150} value={contact} onChange={e=>{setSent(false);setContact(e.target.value)}}/>
        <textarea className="w-full rounded-lg border p-2" aria-label="留言内容" placeholder="希望工作人员跟进什么？" required maxLength={800} value={message} onChange={e=>{setSent(false);setMsg(e.target.value)}}/>
        <p className="text-xs text-slate-500">提交后，品牌工作人员可查看您的联系方式与留言，用于跟进这次咨询。</p><button className={solid} disabled={!ready||busy||sent}>{sent?"留言已送达":"提交留言"}</button></form></section>
    {error&&<p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{error}</p>}</div></main>
}
