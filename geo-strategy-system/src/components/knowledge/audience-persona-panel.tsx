"use client"

import { useEffect, useState } from "react"
import { Check, PencilLine, Plus, UsersRound } from "lucide-react"
import { PersonaPortrait } from "@/components/knowledge/persona-portrait"
import { preparePersonaPortrait } from "@/components/knowledge/prepare-persona-portrait"
import { createBackgroundRequestId } from "@/lib/background-job-client"
import {
  MAX_AUDIENCE_PERSONAS, PERSONA_AVATARS, PERSONA_FIELD_LIMITS,
  suggestAudiencePersonas, suggestPersonaAvatar,
  type AudiencePersona, type PersonaAvatarKey,
} from "@/lib/audience-personas"
import type { ClientKnowledgeBase } from "@/types/geo-methodology"

const FIELDS = [
  { key: "context", label: "使用场景", placeholder: "客户在什么情况下需要产品或服务？" },
  { key: "needs", label: "核心需求", placeholder: "客户最希望解决什么问题？" },
  { key: "criteria", label: "决策标准", placeholder: "客户选择供应商时会比较什么？" },
  { key: "source", label: "画像依据", placeholder: "例如客户访谈、咨询记录或资料名称" },
] as const

const button = "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 hover:border-blue-300 hover:text-blue-700 disabled:opacity-50"

export function AudiencePersonaPanel({ knowledgeBase, canEdit, saving, onSave, onDirtyChange, loadStrategyAudience }: {
  knowledgeBase: ClientKnowledgeBase
  canEdit: boolean
  saving: boolean
  onSave: (persona: AudiencePersona) => Promise<boolean>
  onDirtyChange: (dirty: boolean) => void
  loadStrategyAudience: () => Promise<string>
}) {
  const [candidates, setCandidates] = useState<AudiencePersona[]>([])
  const [editor, setEditor] = useState<AudiencePersona | null>(null)
  const [customAvatar, setCustomAvatar] = useState(false)
  const [organizing, setOrganizing] = useState(false)
  const [convertingPortrait, setConvertingPortrait] = useState(false)
  const [notice, setNotice] = useState("")
  const saved = knowledgeBase.audiencePersonas || []
  const savedIds = new Set(saved.map(persona => persona.id))
  const rows = [...candidates.filter(persona => !savedIds.has(persona.id)), ...saved]
  const original = editor && rows.find(item => item.id === editor.id)
  const edited = Boolean(editor && original && JSON.stringify(editor) !== JSON.stringify(original))
  const busy = saving || organizing || convertingPortrait
  const room = rows.length < MAX_AUDIENCE_PERSONAS

  useEffect(() => {
    onDirtyChange(candidates.length > 0 || edited || convertingPortrait)
    return () => onDirtyChange(false)
  }, [candidates.length, edited, convertingPortrait, onDirtyChange])

  function canLeaveEditor() {
    return !edited || window.confirm("当前画像还有未保存的修改，放弃修改？")
  }

  function edit(persona: AudiencePersona) {
    if (!canLeaveEditor()) return
    setEditor({ ...persona })
    setCustomAvatar(Boolean(persona.name))
    setNotice("")
  }

  function add() {
    if (!room || !canLeaveEditor()) return
    const persona: AudiencePersona = {
      id: createBackgroundRequestId("persona"), name: "", context: "", needs: "", criteria: "", source: "",
      status: "draft", avatar: suggestPersonaAvatar(""),
    }
    setCandidates(current => [persona, ...current])
    setEditor(persona)
    setCustomAvatar(false)
    setNotice("")
  }

  async function organize() {
    setOrganizing(true)
    setNotice("")
    try {
      const base = { ...knowledgeBase, audiencePersonas: rows }
      let strategyAudience = ""
      let strategyError = ""
      try {
        strategyAudience = await loadStrategyAudience()
      } catch (error) {
        strategyError = error instanceof Error ? error.message : "策略资料读取失败，请稍后重试"
      }
      const additions = suggestAudiencePersonas(base, strategyAudience).slice(0, MAX_AUDIENCE_PERSONAS - rows.length)
      if (additions.length) setCandidates(current => [...additions, ...current])
      const result = additions.length ? `已整理 ${additions.length} 张候选画像，可逐张核对并保存。` : "暂无新的客群资料。可在基础资料填写目标受众，或手动新增画像。"
      setNotice([result, strategyError].filter(Boolean).join(" "))
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "读取客群资料失败，请重试")
    } finally {
      setOrganizing(false)
    }
  }

  function dismiss(persona: AudiencePersona) {
    if (editor?.id === persona.id) {
      if (!canLeaveEditor()) return
      setEditor(null)
    }
    setCandidates(current => current.filter(item => item.id !== persona.id))
    setNotice("")
  }

  async function choosePortrait(id: string, file: File) {
    setConvertingPortrait(true)
    setNotice("")
    try {
      const portraitDataUrl = await preparePersonaPortrait(file)
      setEditor(current => current?.id === id ? { ...current, portraitDataUrl } : current)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "形象图处理失败，请重新选择。")
    } finally {
      setConvertingPortrait(false)
    }
  }

  async function commit(persona: AudiencePersona, status: AudiencePersona["status"]) {
    setNotice("")
    if (!persona.name.trim()) {
      setNotice("请填写客群名称。")
      return
    }
    if (!await onSave({ ...persona, name: persona.name.trim(), status })) return
    setCandidates(current => current.filter(item => item.id !== persona.id))
    if (editor?.id === persona.id) setEditor(null)
  }

  return <section className="mt-4 space-y-4" aria-label="客群画像管理">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h3 className="text-sm font-bold text-slate-900">客群画像</h3>
        <p className="mt-1 text-xs leading-5 text-slate-600">确认后，创作内容时可以选用这个客群。</p></div>
      {canEdit && <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={busy || !room} onClick={() => void organize()}><UsersRound className="h-4 w-4" />{organizing ? "正在整理…" : "从已有资料整理"}</button>
        <button type="button" className={button} disabled={busy || !room} onClick={add}><Plus className="h-4 w-4" />新增画像</button>
      </div>}
    </div>
    {notice && <p role="status" className="text-xs leading-5 text-slate-600">{notice}</p>}
    {!rows.length && <p className="rounded-lg border border-dashed border-[#C5D7EB] bg-white p-6 text-center text-sm text-slate-500">尚无客群画像</p>}
    <div className="grid items-start gap-3 md:grid-cols-2">
      {rows.map(persona => {
        const candidate = !savedIds.has(persona.id)
        const editing = canEdit && editor?.id === persona.id ? editor : null
        const current = editing || persona
        return <article key={persona.id} className={`min-w-0 rounded-xl border bg-white p-4 ${editing ? "border-blue-300 md:col-span-2" : "border-[#D8E7F7]"}`}>
          <div className="flex items-center gap-3">
            <PersonaPortrait avatar={current.avatar} portraitDataUrl={current.portraitDataUrl} size={84} />
            <div className="min-w-0 flex-1"><h4 className="break-words text-sm font-bold text-slate-900">{current.name || "新客群"}</h4>
              <p className={`mt-1 text-[11px] font-medium ${!candidate && persona.status === "confirmed" ? "text-emerald-700" : "text-slate-500"}`}>
                {editing && edited ? "修改待保存" : candidate ? "待保存" : persona.status === "confirmed" ? "已确认" : "草稿"}
              </p>
            </div>
            {canEdit && !editing && <button type="button" className={`${button} shrink-0`} disabled={busy} onClick={() => edit(persona)} aria-label={`编辑画像 ${persona.name || "新客群"}`}><PencilLine className="h-3.5 w-3.5" />编辑</button>}
          </div>
          {editing ? <>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <label className="text-xs font-medium text-slate-600">客群名称
                <input className="kb-input mt-1" value={editing.name} maxLength={PERSONA_FIELD_LIMITS.name} disabled={busy}
                  onChange={event => setEditor({ ...editing, name: event.target.value, avatar: customAvatar ? editing.avatar : suggestPersonaAvatar(event.target.value) })} /></label>
              <label className="text-xs font-medium text-slate-600">角色形象
                <select className="kb-input mt-1" value={editing.avatar} disabled={busy}
                  onChange={event => { setCustomAvatar(true); setEditor({ ...editing, avatar: event.target.value as PersonaAvatarKey, portraitDataUrl: undefined }) }}>
                  {PERSONA_AVATARS.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
                </select></label>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-600">自定义 Q 版形象（PNG、JPEG、WebP）
                  <input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy}
                    className="mt-1.5 block w-full max-w-full text-xs file:mr-3 file:rounded-lg file:border file:border-slate-200 file:bg-white file:px-3 file:py-2 file:text-slate-700"
                    onChange={event => {
                      const file = event.currentTarget.files?.[0]
                      event.currentTarget.value = ""
                      if (file) void choosePortrait(editing.id, file)
                    }} />
                </label>
                {convertingPortrait && <p role="status" className="mt-2 text-xs text-slate-500">正在处理形象图…</p>}
                {editing.portraitDataUrl && <button type="button" disabled={busy} className="mt-2 text-xs font-semibold text-blue-700 hover:underline"
                  onClick={() => setEditor({ ...editing, portraitDataUrl: undefined })}>恢复预设形象</button>}
              </div>
              {FIELDS.map(field => <label key={field.key} className="text-xs font-medium text-slate-600">{field.label}
                <textarea className="kb-input mt-1 min-h-16 resize-y" disabled={busy} value={editing[field.key]} maxLength={PERSONA_FIELD_LIMITS[field.key]} placeholder={field.placeholder}
                  onChange={event => setEditor({ ...editing, [field.key]: event.target.value })} /></label>)}
            </div>
          </> : <dl className="mt-4 grid gap-2 text-xs leading-5">
            {FIELDS.map(field => <div key={field.key} className="grid grid-cols-[4.25rem_minmax(0,1fr)] gap-2">
              <dt className="text-slate-500">{field.label}</dt><dd className="whitespace-pre-line break-words text-slate-800">{persona[field.key] || "待补充"}</dd>
            </div>)}
          </dl>}
          {canEdit && (editing || candidate || persona.status === "draft") && <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
            {(editing || candidate) && <button type="button" disabled={busy} className={button} onClick={() => void commit(current, "draft")}>{persona.status === "confirmed" ? "转为草稿并保存" : "保存草稿"}</button>}
            <button type="button" disabled={busy} className={`${button} border-blue-200 bg-blue-50 text-blue-700`} onClick={() => void commit(current, "confirmed")}><Check className="h-3.5 w-3.5" />确认并保存</button>
            {(editing || candidate) && <button type="button" disabled={busy} className="px-2 py-1.5 text-xs text-slate-500 hover:text-slate-800" onClick={() => {
              if (candidate) dismiss(persona)
              else if (canLeaveEditor()) { setEditor(null); setNotice("") }
            }}>{candidate ? "移除待保存画像" : "取消编辑"}</button>}
          </div>}
        </article>
      })}
    </div>
  </section>
}
