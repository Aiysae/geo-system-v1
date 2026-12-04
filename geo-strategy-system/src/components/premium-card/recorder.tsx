"use client"
import { useEffect, useRef, useState } from "react"

export function Recorder({limit,onFile,disabled=false}:{limit?:number;onFile:(file:File)=>void;disabled?:boolean}) {
  const [state,set]=useState<"idle"|"recording"|"paused"|"opening">("idle"),[message,msg]=useState("")
  const ref=useRef<MediaRecorder|null>(null), alive=useRef(true), timer=useRef<ReturnType<typeof setInterval>|undefined>(undefined)
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;clearInterval(timer.current); const r=ref.current;if(r&&r.state!=="inactive")r.stop();r?.stream.getTracks().forEach(t=>t.stop())}},[])
  async function begin() {
    msg("");set("opening")
    let stream:MediaStream|undefined
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder==="undefined") throw Error("此浏览器不支持录音。请用 HTTPS 打开，或选择已有音频文件。")
      stream=await navigator.mediaDevices.getUserMedia({audio:true})
      if (!alive.current) {stream.getTracks().forEach(t=>t.stop());return}
      const mimeType=["audio/webm;codecs=opus","audio/mp4","audio/ogg;codecs=opus"].find(m=>MediaRecorder.isTypeSupported(m))
      const r=new MediaRecorder(stream,{...(mimeType?{mimeType}:{}),audioBitsPerSecond:64000}), chunks:Blob[]=[]
      let size=0,elapsed=0,failed=false
      ref.current=r
      r.ondataavailable=e=>{if(e.data.size){chunks.push(e.data);size+=e.data.size;if(size>100_000_000&&r.state!=="inactive"){failed=true;r.stop()}}}
      r.onerror=()=>{failed=true;if(r.state!=="inactive")r.stop();else stream?.getTracks().forEach(t=>t.stop())}
      r.onstop=()=>{clearInterval(timer.current);r.stream.getTracks().forEach(t=>t.stop());ref.current=null;if(!alive.current)return;set("idle")
        if(failed||!size){msg("录音未保存，请缩短录音或选择文件。");return}
        const ext=r.mimeType.includes("mp4")?"m4a":r.mimeType.includes("ogg")?"ogg":"webm"
        onFile(new File(chunks,"现场录音."+ext,{type:r.mimeType}));msg("录音已就绪。")}
      r.start(1000);set("recording")
      timer.current=setInterval(()=>{if(r.state==="recording"){elapsed++;if(limit&&elapsed>=limit)r.stop()}},1000)
    } catch(e){stream?.getTracks().forEach(t=>t.stop());set("idle");msg(e instanceof Error&&e.name!=="NotAllowedError"?e.message:"未取得麦克风权限，请允许录音或选择文件。")}
  }
  return <div className="flex flex-wrap items-center gap-2 text-sm">
    {state==="idle"||state==="opening"?<button type="button" disabled={disabled||state==="opening"} onClick={begin} className="rounded-lg border px-3 py-2">{state==="opening"?"等待麦克风授权":"开始录音"}</button>:<>
      {!limit&&<button type="button" className="rounded-lg border px-3 py-2" onClick={()=>{const r=ref.current;if(r?.state==="recording"){r.pause();set("paused")}else if(r?.state==="paused"){r.resume();set("recording")}}}>{state==="paused"?"继续录音":"暂停"}</button>}
      <button type="button" className="rounded-lg border px-3 py-2 text-red-700" onClick={()=>ref.current?.state!=="inactive"&&ref.current?.stop()}>结束录音</button></>}
    <span role="status" className="text-slate-600">{state==="recording"?"正在录音…":message}</span>
  </div>
}
