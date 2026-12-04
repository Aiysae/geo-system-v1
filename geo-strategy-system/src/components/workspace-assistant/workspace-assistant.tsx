"use client"

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react"
import dynamic from "next/dynamic"
import { Bot, FileText, LoaderCircle, MessageSquarePlus, Minus } from "lucide-react"
import type { AssistantConversation } from "@/lib/workspace-assistant/types"
import { filePurpose, officeFileKind } from "@/lib/workspace-assistant/file-purpose"
import { preparePersonaPortrait } from "@/components/knowledge/prepare-persona-portrait"
import { uploadOfficeParts } from "@/lib/premium-card/upload-client"
import { ASSISTANT_UPLOAD_MAX_TOTAL_BYTES } from "@/lib/workspace-assistant/attachment-limits"
import { buildWorkspaceResultUrl } from "@/lib/workspace-navigation"
import { AssistantComposer, EXAMPLE_REQUEST } from "./assistant-composer"
import { TutuWindowButton } from "./tutu-window-link"

const SourceCards = dynamic(() => import("./assistant-source-cards"))
const OutputPreview = dynamic(() => import("./assistant-output"))
const ImageTextDownload = dynamic(() => import("./assistant-output").then(module => module.ImageTextDownload))
const GeoRunCard = dynamic(() => import("./assistant-geo-run"))
const endpoint = "/api/workspace-assistant"
const threadPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
type ThreadSelection = { current: string; ids: string[] }

function readThreadSelection(key: string): ThreadSelection {
  try {
    const data = JSON.parse(window.localStorage.getItem(key) || "null")
    const ids = Array.isArray(data?.ids) ? [...new Set<string>(data.ids.filter((id: unknown): id is string => typeof id === "string" && threadPattern.test(id)))] : []
    return { current: ids.includes(data?.current) ? data.current : "", ids }
  } catch { return { current: "", ids: [] } }
}

async function readConversation(response: Response): Promise<AssistantConversation> {
  const data = await response.json().catch(() => null)
  if (!response.ok || !data?.conversation) throw new Error(data?.error || "连接途途失败，请重试。")
  return data.conversation
}

export type TutuPanelHandle = { open: (trigger: HTMLButtonElement) => void }

export function WorkspaceAssistant({ userId, clientId, clientName, clientPortal, teamId, canAddMaterials, canDownload, initiallyOpen, onSelectClient, onClientDeleted, ref }: {
  userId: string
  clientId: string
  clientName: string
  clientPortal?: boolean
  teamId?: string
  canAddMaterials: boolean
  canDownload: boolean
  initiallyOpen: boolean
  onSelectClient?: (id: string) => void
  onClientDeleted?: (id: string) => void
  ref: Ref<TutuPanelHandle>
}) {
  const [open, setOpen] = useState(initiallyOpen)
  const panel = useRef<HTMLElement>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const launcher = useRef<HTMLButtonElement>(null)
  const [conversation, setConversation] = useState<AssistantConversation | null>(null)
  const [threads, setThreads] = useState<ThreadSelection | null>(null)
  const [draft, setDraft] = useState("")
  const [files, setFiles] = useState<File[]>([])
  const [pending, setPending] = useState("")
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState("")
  const loading = !conversation && !error
  const timeline = useRef<HTMLDivElement>(null)
  const followBottom = useRef(true)
  const submitting = useRef(false)
  const inFlightRead = useRef<AbortController | null>(null)
  const revision = useRef(0)
  const retry = useRef<{ text: string; files: File[]; id: string; officeUploadId?: string; partsReady?: boolean; attachmentId?: string; replyTo?: string } | null>(null)
  const latest = useRef<AssistantConversation | null>(null)
  const storageKey = "geo:tutu:threads:v1:" + JSON.stringify([userId, teamId || "", clientId])
  const threadId = threads?.current || undefined
  const threadsReady = threads !== null
  const qs = new URLSearchParams({ clientId, ...(teamId ? { teamId } : {}), ...(threadId ? { threadId } : {}) }).toString()

  useEffect(() => { setThreads(readThreadSelection(storageKey)) }, [storageKey])

  const update = useCallback((next: AssistantConversation | null) => {
    latest.current = next
    setConversation(next)
  }, [])

  const refresh = useCallback(() => {
    if (!threadsReady || submitting.current || inFlightRead.current) return
    const controller = new AbortController()
    inFlightRead.current = controller
    const sequence = revision.current
    return fetch(`${endpoint}?${qs}`, { cache: "no-store", signal: controller.signal })
      .then(readConversation)
      .then(next => {
        if (sequence === revision.current && !controller.signal.aborted) {
          update(next)
          setError("")
        }
      }).catch(problem => {
        if (sequence === revision.current && !controller.signal.aborted) setError(problem instanceof Error ? problem.message : "读取会话失败。")
      }).finally(() => {
        if (inFlightRead.current === controller) inFlightRead.current = null
      })
  }, [qs, threadsReady, update])

  const invalidateRead = useCallback(() => {
    inFlightRead.current?.abort()
    inFlightRead.current = null
    return ++revision.current
  }, [])

  useEffect(() => () => { invalidateRead() }, [invalidateRead])

  const focusChat = useCallback(() => {
    const input = window.matchMedia("(pointer: fine)").matches ? panel.current?.querySelector("textarea") : null
    const target = input || panel.current
    target?.focus({ preventScroll: true })
  }, [])
  function show(button: HTMLButtonElement) {
    trigger.current = button
    if (open) focusChat()
    else setOpen(true)
  }
  function minimize() {
    setOpen(false)
    const target = trigger.current?.isConnected ? trigger.current : launcher.current
    target?.focus({ preventScroll: true })
  }
  useImperativeHandle(ref, () => ({ open: show }))

  useEffect(() => {
    if (!open) return
    focusChat()
    void refresh()
    const onFocus = () => { void refresh() }
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
  }, [open, refresh, focusChat])

  const workflowStatus = conversation?.workflow?.status
  const workflowWakeAt = workflowStatus === "waiting" ? conversation?.workflow?.nextRunAt : undefined
  const geoRunning = !!workflowStatus && ["queued", "running", "waiting", "cancelling"].includes(workflowStatus)
  useEffect(() => {
    if (!open || (conversation?.status !== "running" && !conversation?.nativeRunning && !geoRunning)) return
    const visibleRefresh = () => { if (document.visibilityState === "visible") void refresh() }
    const wait = conversation?.status !== "running" && !conversation?.nativeRunning && workflowWakeAt ? Date.parse(workflowWakeAt) - Date.now() : 0
    const timer = window.setInterval(visibleRefresh, Math.max(2200, Math.min(wait || 0, 60000)))
    document.addEventListener("visibilitychange", visibleRefresh)
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", visibleRefresh) }
  }, [open, conversation?.status, conversation?.nativeRunning, geoRunning, workflowWakeAt, refresh])

  useEffect(() => {
    const el = timeline.current
    if (open && el && followBottom.current) el.scrollTop = el.scrollHeight
  }, [open, pending, conversation?.messages.length, conversation?.outputs.length, conversation?.progress, conversation?.workflow?.progressPercent, loading, error])

  function switchThread(id: string) {
    if (!threads || id === threads.current || submitting.current) return
    if ((draft.trim() || files.length) && !window.confirm("切换对话会清除未发送的消息和附件，继续吗？")) return
    const ids = [...new Set([...readThreadSelection(storageKey).ids, ...threads.ids, ...(id ? [id] : [])])]
    const next = { current: id, ids }
    invalidateRead()
    followBottom.current = true
    retry.current = null
    setDraft("")
    setFiles([])
    setError("")
    update(null)
    setThreads(next)
    try { window.localStorage.setItem(storageKey, JSON.stringify(next)) } catch { /* The open panel still works without browser storage. */ }
  }

  async function send(text: string, attached: File[] = files) {
    if (!text.trim() || submitting.current) return
    if (attached.length && text === "请导入这份资料") text = latest.current?.messages.at(-1)?.fileInstruction || text
    if (attached.length && latest.current?.status === "running") {
      setDraft(text)
      setFiles(attached)
      setError("当前任务正在运行。这批资料已留在输入框，任务完成后可以发送。")
      return
    }
    submitting.current = true
    followBottom.current = true
    const sequence = invalidateRead()
    const previous = retry.current
    const sameFiles = previous?.files.length === attached.length && attached.every((file, index) => file === previous.files[index])
    const attempt = previous?.text === text && sameFiles ? previous : {
      text, files: attached, id: crypto.randomUUID(), attachmentId: undefined as string | undefined, officeUploadId: undefined as string | undefined, partsReady: false,
      replyTo: latest.current?.messages.findLast(message => message.role === "assistant")?.id,
    }
    retry.current = attempt
    setDraft("")
    setFiles([])
    setPending(text)
    setError("")
    try {
      if (attached.length && !attempt.attachmentId) {
        setUploading(true)
        const form = new FormData()
        form.set("clientId", clientId)
        if (teamId) form.set("teamId", teamId)
        if (threadId) form.set("threadId", threadId)
        form.set("requestId", attempt.id)
        const purpose = filePurpose(text,attached)
        form.set("message",text)
        if (purpose === "portrait") {
          if (attached.length !== 1) throw new Error("请每次选一张客群头像。")
          const webp = await preparePersonaPortrait(attached[0])
          const encoded = webp.slice(webp.indexOf(",") + 1)
          const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0))
          form.append("files", new Blob([bytes], {type:"image/webp"}), "画像头像.webp")
        } else if (purpose === "recording" || purpose === "card") {
          if (teamId || attached.length !== 1) throw new Error("请在签约品牌的个人空间中，每次发送一份录音或名片附件。")
          const file = attached[0]
          officeFileKind(purpose,file,text)
          const id = attempt.officeUploadId ||= crypto.randomUUID().replaceAll("-","")
          if (!attempt.partsReady) {
            await uploadOfficeParts("/api/account/premium/"+encodeURIComponent(clientId)+"/cards",file,id)
            attempt.partsReady = true
          }
          form.set("officeParts",JSON.stringify([{id,name:file.name,size:file.size,type:file.type}]))
        } else {
          if (attached.reduce((n,f)=>n+f.size,0) > ASSISTANT_UPLOAD_MAX_TOTAL_BYTES) throw new Error("单次上传通道支持 30 MB，请分批或压缩后发送。")
          for (const file of attached) form.append("files",file)
        }
        const upload = await fetch(endpoint + "/attachments", { method: "POST", body: form })
        const result = await upload.json().catch(() => null)
        if (!upload.ok || !result?.attachment?.id) {
          throw new Error(result?.error || (upload.status === 413 ? "本批资料超过上传通道的大小限制，请分批发送。" : "资料上传失败，请重试。"))
        }
        attempt.attachmentId = result.attachment.id
        if (sequence !== revision.current) return
        setUploading(false)
      }
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text, clientId, teamId, threadId, requestId: attempt.id, replyTo: attempt.replyTo, attachmentId: attempt.attachmentId }) })
      const next = await readConversation(response)
      if (sequence === revision.current) {
        update(next)
        retry.current = null
        const reply = next.messages.at(-1)
        if (reply?.deletedClientId === clientId) onClientDeleted?.(clientId)
        else if (reply?.selectedClient && reply.selectedClient.id !== clientId) onSelectClient?.(reply.selectedClient.id)
      }
    } catch (problem) {
      if (sequence === revision.current) {
        setError(problem instanceof Error ? problem.message : "提交失败，请重试。")
        setDraft(current => current || text)
        setFiles(current => current.length ? current : attached)
      }
    } finally {
      if (sequence === revision.current) { submitting.current = false; setUploading(false); setPending("") }
    }
  }

  const running = conversation?.status === "running" || conversation?.nativeRunning
  const outputs = conversation?.outputs || []
  const attachedTo = new Map<string, string>()
  for (const message of conversation?.messages || []) {
    for (const id of message.outputIds || []) attachedTo.set(id, message.id)
  }
  const articles = outputs.filter(output => output.kind === "article")
  const renderOutput = (output: typeof outputs[number]) => <OutputPreview key={output.id} output={output} canDownload={canDownload} number={output.ordinal ?? articles.findIndex(article => article.id === output.id) + 1} />

  return <>
    <TutuWindowButton ref={launcher} floating onOpen={show} />
    <section ref={panel} id="tutu" role="dialog" aria-labelledby="workspace-assistant-title" tabIndex={-1} hidden={!open}
      onKeyDown={event => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.stopPropagation()
          minimize()
        }
      }}
      className={`no-print fixed inset-x-2 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-[45] h-[min(40rem,calc(100dvh-5.5rem-env(safe-area-inset-bottom)))] min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl outline-none sm:inset-x-auto sm:right-5 sm:bottom-20 sm:h-[min(40rem,calc(100dvh-6rem))] sm:w-[28rem] ${open ? "flex" : "hidden"}`}>
      <header className="border-b border-slate-200">
        <div className="mx-auto flex w-full max-w-3xl items-center gap-3 px-4 py-3 sm:px-6">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-blue-50 text-[#0958d9]"><Bot aria-hidden="true" className="h-5 w-5" /></span>
          <div className="min-w-0 flex-1"><h2 id="workspace-assistant-title" className="text-lg font-semibold">途途</h2><p title={clientName} className="truncate text-sm text-slate-600">{clientName}</p></div>
          <button type="button" disabled={!threadsReady || Boolean(pending)} onClick={() => switchThread(crypto.randomUUID())}
            className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl px-2 text-sm font-medium text-[#0958d9] hover:bg-blue-50 focus-visible:outline-blue-600 disabled:opacity-50">
            <MessageSquarePlus aria-hidden="true" className="size-4" />新开对话
          </button>
          <button type="button" onClick={minimize} aria-label="收起途途" title="收起途途" className="grid size-11 shrink-0 place-items-center rounded-xl text-slate-600 hover:bg-slate-100 focus-visible:outline-blue-600"><Minus aria-hidden="true" className="size-5" /></button>
        </div>
        {threads && threads.ids.length > 0 && <div className="mx-auto w-full max-w-3xl px-4 pb-2 sm:px-6">
          <select aria-label="切换对话" value={threads.current} disabled={Boolean(pending)}
            onChange={event => switchThread(event.target.value)}
            className="min-h-11 max-w-full cursor-pointer rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-700 focus-visible:outline-blue-600 disabled:opacity-50">
            <option value="">原对话</option>
            {threads.ids.map((id, index) => <option key={id} value={id}>新对话 {index + 1}</option>)}
          </select>
        </div>}
      </header>
      <div ref={timeline} role="log" aria-label="途途对话" onScroll={event => { const el = event.currentTarget; followBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 }} className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-[#f6f9fe]">
        <div className="mx-auto w-full max-w-3xl space-y-4 p-4 sm:px-6">
          {loading && <p role="status" className="text-sm text-slate-500">正在读取会话…</p>}
          {conversation && !clientId && !conversation.messages.length && !pending && <p className="py-6 text-sm leading-7 text-slate-800">你想为哪家企业工作？可以说“查看客户列表”，或“新建客户，名称是星河设备”。</p>}
          {conversation && clientId && !conversation.messages.length && !pending && <div className="py-6"><MessageSquarePlus className="mb-3 h-6 w-6 text-[#0958d9]" /><p className="text-sm font-medium text-slate-800">想为{clientName}做什么？</p>
            <p className="mt-2 text-sm leading-6 text-slate-600">{clientPortal ? "可以问“我能看哪些交付成果？”或“查看最近的检测结果”。" : canAddMaterials ? "可以附上企业资料，然后说“保留采购和老板两类客群，再给采购写一篇文章”。" : `例如：${EXAMPLE_REQUEST}。`}</p>
            {!clientPortal && <p className="mt-2 text-sm leading-6 text-slate-600">也可以说“跑一轮完整 GEO 运营，预算 100 积分，只存草稿”。</p>}</div>}
          {conversation?.messages.map(message => <div key={message.id} className={message.role === "user" ? "ml-auto w-fit max-w-[90%]" : "min-w-0"}>
            <p className={message.role === "user" ? "rounded-2xl rounded-tr-sm bg-[#0958d9] px-3 py-2 text-sm leading-6 whitespace-pre-wrap break-words text-white" : "text-sm leading-7 whitespace-pre-wrap break-words text-slate-800"}>{message.text}</p>
            {message.files?.length ? <ul aria-label="消息附件" className="mt-1 flex flex-wrap gap-1">
              {message.files.map((name, index) => <li key={index} className="inline-flex max-w-full items-center gap-1 rounded-md bg-blue-50 px-2 py-1 text-xs text-blue-900"><FileText aria-hidden="true" className="h-3 w-3 shrink-0" /><span className="truncate">{name}</span></li>)}
            </ul> : null}
            {(message.materials?.length || message.personas?.length) ? <SourceCards message={message} /> : null}
            {message.links?.filter(link => /^\/[^/]/u.test(link.href) && !/[\\\s]/u.test(link.href)).map(link =>
              <a key={link.href} href={link.href} className="block w-fit py-1 text-sm text-blue-800 underline">{link.label}</a>)}
            {conversation.workflow && message.geoRunId === conversation.workflow.id && <GeoRunCard run={conversation.workflow} />}
            {message.geoRunId && message.geoRunId !== conversation.workflow?.id && <a className="mt-1 inline-block text-sm text-blue-800 underline" target="_blank" rel="noopener noreferrer"
              href={buildWorkspaceResultUrl({ clientId, teamId, module: "plan", view: "automation", jobId: message.geoRunId })}>查看这轮运营记录</a>}
            {outputs.filter(output => attachedTo.get(output.id) === message.id).map(renderOutput)}
            {canDownload && message.downloadIds?.map(id => {
              const image = outputs.find(output => output.id === id)
              return image ? <ImageTextDownload key={id} output={image} /> : null
            })}
          </div>)}
          {outputs.filter(output => !attachedTo.has(output.id) && !(output.id.startsWith("batch:") && output.version === 1)).map(renderOutput)}
          {pending && <p className="ml-auto w-fit max-w-[90%] rounded-2xl rounded-tr-sm bg-[#0958d9] px-3 py-2 text-sm leading-6 whitespace-pre-wrap break-words text-white">{pending}</p>}
          {(pending || running) && <p role="status" className="flex items-start gap-2 text-sm leading-6 text-slate-600"><LoaderCircle className="mt-1 h-4 w-4 shrink-0 animate-spin" />{uploading ? "正在上传资料…" : pending ? "正在处理你的消息…" : conversation?.progress || "任务正在执行…"}</p>}
          {error && <div role="alert" className="rounded-xl bg-amber-50 px-3 py-2 text-sm leading-6 text-amber-900">{error}{!pending && <button type="button" onClick={() => retry.current && draft === retry.current.text ? void send(draft) : void refresh()} className="ml-2 font-semibold underline">重试</button>}</div>}
        </div>
      </div>
      <div className="border-t border-slate-200 bg-white">
        <div className="mx-auto w-full max-w-3xl px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
          <AssistantComposer key={threadId ?? "original"} fileInstruction={conversation?.messages.at(-1)?.fileInstruction} value={draft} onChange={setDraft} onSend={send} disabled={!conversation || Boolean(pending)} files={files} onFilesChange={canAddMaterials ? setFiles : undefined} />
        </div>
      </div>
    </section>
  </>
}
