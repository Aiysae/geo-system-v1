"use client"

import { useRef, useState } from "react"
import { ArrowUp, ClipboardPaste, FileText, Paperclip, X } from "lucide-react"
import { assistantFileTypes } from "@/lib/workspace-assistant/file-purpose"
import { maxFileSize } from "@/lib/premium-card/types"
import { Recorder } from "@/components/premium-card/recorder"

export const EXAMPLE_REQUEST = "给采购负责人写两篇文章，把第一篇做成图文，再改短第二篇"
const fileTypes = assistantFileTypes
const materialPrompt = "请导入这份资料"

export function AssistantComposer({ value, onChange, onSend, disabled, files = [], fileInstruction, onFilesChange }: {
  value: string
  onChange: (text: string) => void
  onSend: (text: string, files: File[]) => void
  fileInstruction?: string
  disabled?: boolean
  files?: File[]
  onFilesChange?: (files: File[]) => void
}) {
  const upload = useRef<HTMLInputElement>(null)
  const [pasted, setPasted] = useState<string | null>(null)
  const [notice, setNotice] = useState("")
  const canSend = !disabled && pasted === null && Boolean(value.trim() || files.length)

  function addFiles(next: File[]) {
    if (!onFilesChange || !next.length) return
    const combined = [...files, ...next]
    const invalid = next.find(file => !fileTypes.split(",").some(ext => file.name.toLowerCase().endsWith(ext)))
    let issue = ""
    if (invalid) issue = `暂未支持「${invalid.name}」的文件格式。`
    else if (combined.length > 12) issue = "每次最多可以添加 12 份资料。"
    else if (next.some(file => !file.size || file.size > maxFileSize)) issue = "请选择 100 MB 内的非空文件；知识库文件每份最多 15 MB。"
    setNotice(issue)
    if (!issue) { onFilesChange(combined); setPasted(null) }
  }
  function addText(text: string) {
    if (!text.trim()) return
    if (text.length > 90000) { setNotice("一份文本资料最多支持 9 万字符。"); return }
    let name = "粘贴资料.txt"
    for (let n = 2; files.some(file => file.name === name); n++) name = `粘贴资料 ${n}.txt`
    addFiles([new File([text.trim()], name, { type: "text/plain;charset=utf-8" })])
  }
  return <form className="rounded-2xl border border-[#b9cfea] bg-white p-2 text-slate-900 shadow-sm focus-within:border-[#1677ff] focus-within:ring-2 focus-within:ring-blue-200" onSubmit={event => {
    event.preventDefault()
    if (canSend) { setNotice(""); onSend(value.trim() || materialPrompt, files) }
  }}>
    {onFilesChange && <>
      {files.length > 0 && <ul aria-label="待发送资料" className="mb-1 flex max-h-24 flex-wrap gap-1.5 overflow-y-auto px-1">
        {files.map((file, index) => <li key={index} className="inline-flex max-w-full items-center gap-1 rounded-lg bg-blue-50 pl-2 text-xs text-blue-900">
          <FileText aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 truncate">{file.name}</span>
          <button type="button" aria-label={`移除 ${file.name}`} disabled={disabled} onClick={() => { onFilesChange(files.filter((_, i) => i !== index)); setNotice("") }} className="grid h-8 w-8 shrink-0 place-items-center rounded-md hover:bg-blue-100">
            <X aria-hidden="true" className="h-3.5 w-3.5" /></button>
        </li>)}
      </ul>}
      {pasted !== null && <div className="mb-2 rounded-xl bg-slate-50 p-2">
        <textarea aria-label="粘贴资料正文" autoFocus rows={4} placeholder="把企业介绍、产品或受众资料粘贴到这里…" value={pasted} onChange={event => setPasted(event.target.value)}
          className="block max-h-44 min-h-20 w-full resize-y rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm placeholder:text-slate-500" />
        <div className="mt-1 flex justify-end gap-2 text-xs font-semibold"><button type="button" className="min-h-9 px-2 text-slate-600" onClick={() => { setPasted(null); setNotice("") }}>取消</button>
          <button type="button" disabled={disabled || !pasted.trim()} className="min-h-9 rounded-lg px-2 text-[#0958d9] hover:bg-blue-50 disabled:text-slate-400" onClick={() => addText(pasted)}>附上这段资料</button></div>
      </div>}
    </>}
    <div className="flex items-end gap-1">
      <textarea aria-label="给途途发消息" readOnly={disabled} rows={2} maxLength={onFilesChange ? 92500 : 2000}
        className="max-h-36 min-h-11 min-w-0 flex-1 resize-y border-0 bg-transparent px-2 py-2.5 text-base leading-6 outline-none placeholder:text-slate-500 sm:text-sm"
        placeholder={files.length ? "想怎样使用这份资料？" : "给途途发消息…"} value={value} onChange={event => onChange(event.target.value)}
        onPaste={event => {
          const text = event.clipboardData.getData("text/plain")
          if (!onFilesChange || text.length <= 2000 || disabled) return
          const target = event.currentTarget
          const complete = value.slice(0, target.selectionStart) + text + value.slice(target.selectionEnd)
          // A combined instruction and an inline source can go straight to the conversation.
          if (/(?:^|[\n。；;]\s*)(?:资料如下|资料正文|材料正文|资料内容|粘贴资料)\s*[：:]/u.test(complete) && complete.length <= 92500) return
          event.preventDefault()
          addText(text)
        }}
        onKeyDown={event => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }
        }} />
      <button type="submit" disabled={!canSend} aria-label="发送消息" title="发送消息" className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[#0958d9] text-white hover:bg-[#0748b2] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:bg-slate-200 disabled:text-slate-500"><ArrowUp aria-hidden="true" className="h-5 w-5" /></button>
    </div>
    {onFilesChange && <div className="mt-1 flex items-center gap-1 border-t border-slate-100 px-1 pt-1 text-xs font-medium text-slate-600">
      <input aria-label="上传企业资料" ref={upload} type="file" accept={fileTypes} multiple className="hidden" disabled={disabled} onChange={event => {
        addFiles(Array.from(event.target.files || [])); event.target.value = ""
      }} />
      <button type="button" disabled={disabled} onClick={() => upload.current?.click()} className="inline-flex min-h-9 items-center gap-1.5 rounded-md px-2 hover:bg-blue-50 hover:text-[#0958d9]">
        <Paperclip aria-hidden="true" className="h-3.5 w-3.5" />添加文件</button>
      <button type="button" disabled={disabled} aria-expanded={pasted !== null} onClick={() => setPasted(current => current ?? "")} className="inline-flex min-h-9 items-center gap-1.5 rounded-md px-2 hover:bg-blue-50 hover:text-[#0958d9]">
        <ClipboardPaste aria-hidden="true" className="h-3.5 w-3.5" />粘贴资料</button>
    </div>}
    {onFilesChange && /录制|录音|会议音频/u.test(value || fileInstruction || "") && !files.length && <Recorder disabled={disabled} limit={7200} onFile={file => { addFiles([file]); if (!fileInstruction && !/会议录音|会议纪要/u.test(value)) onChange("上传这份会议录音") }} />}
    {notice && <p role="alert" className="px-2 py-1 text-xs text-amber-800">{notice}</p>}
  </form>
}
