"use client"
import { useEffect, useRef, useState } from "react"
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist"

export function PdfPreview({src,title}:{src:string;title:string}) {
  const canvas=useRef<HTMLCanvasElement>(null),[open,setOpen]=useState(false),[page,setPage]=useState(1),[total,setTotal]=useState(0),[error,setError]=useState("")
  useEffect(()=>{
    if(!open)return
    let loading:PDFDocumentLoadingTask|undefined,doc:PDFDocumentProxy|undefined,task:RenderTask|undefined,stopped=false
    void (async()=>{
      // The minified distribution avoids the nested __webpack_exports__ name
      // collision in PDF.js's unminified bundle under Next's dev compiler.
      const pdfjs=await import("pdfjs-dist/build/pdf.min.mjs")
      pdfjs.GlobalWorkerOptions.workerSrc=new URL("pdfjs-dist/build/pdf.worker.min.mjs",import.meta.url).toString()
      loading=pdfjs.getDocument({url:src,isEvalSupported:false})
      doc=await loading.promise
      if(stopped)return
      setTotal(doc.numPages)
      const pdfPage=await doc.getPage(page),c=canvas.current
      if(stopped||!c)return
      const unit=pdfPage.getViewport({scale:1}),viewport=pdfPage.getViewport({scale:Math.min(1.8,1400/unit.width,1600/unit.height)})
      c.width=Math.ceil(viewport.width);c.height=Math.ceil(viewport.height);delete c.dataset.pdfPage
      task=pdfPage.render({canvas:c,viewport})
      await task.promise
      if(!stopped)c.dataset.pdfPage=String(page)
    })().catch(e=>{if(!stopped&&e?.name!=="RenderingCancelledException"){console.error("[pdf-preview]",e);setError("此浏览器暂未显示预览，请点击资料标题打开原文件。")}})
    return()=>{stopped=true;task?.cancel();void (doc?.destroy()||loading?.destroy())}
  },[open,page,src])
  return <details onToggle={e=>{setError("");setOpen(e.currentTarget.open)}}><summary className="cursor-pointer text-sm">预览 PDF</summary>
    {open&&<div className="mt-3 space-y-2">{error?<p role="status" className="text-sm text-slate-600">{error}</p>:<canvas ref={canvas} aria-label={title+" PDF 第 "+page+" 页"} data-pdf-source={src} className="h-auto max-h-[40rem] w-full border object-contain"/>}
      {total>1&&<div className="flex items-center gap-3 text-sm"><button type="button" disabled={page<=1} onClick={()=>setPage(p=>p-1)} className="rounded border px-2 py-1 disabled:opacity-40">上一页</button><span>{page} / {total}</span><button type="button" disabled={page>=total} onClick={()=>setPage(p=>p+1)} className="rounded border px-2 py-1 disabled:opacity-40">下一页</button></div>}</div>}
  </details>
}
