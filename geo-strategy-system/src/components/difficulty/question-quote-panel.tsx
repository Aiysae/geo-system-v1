"use client"
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react"
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  Calculator,
  Check,
  ChevronRight,
  ClipboardList,
  FileQuestion,
  History,
  ListChecks,
  Loader2,
  Plus,
  Save,
  Search,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Target,
  X,
} from "lucide-react"
import QuoteDecision from "./quote-decision"
import {basisLabel,type PriceBasis} from "@/lib/difficulty/quote-presentation"
import { buttonVariants } from "@/components/ui/button"
import { Fold, PriceStatus, WorkTabs, usePanelIds } from "./workbench-chrome"
import { QuoteMarketFields, MarketReadout } from "./quote-market-fields"
import { diagnosticText } from "@/lib/difficulty/quote-diagnostics"
import { PilotPlanFields, RowSalesFields } from "./quote-sales-fields"
import { apiFetch, readApiJson } from "@/lib/api-fetch"
import { MODEL_LABELS } from "@/lib/model-labels"
import {
  ANCHORS,
  AXES,
  AXIS_LABELS,
  assistRow,
  blankDraft,
  blankRow,
  sensitiveQuestion,
  suggestQuestion,
  type Draft,
  type Row,
  type ActualReceipt,
  type ActualInput,
} from "@/lib/difficulty/question-quote"
import type { QuoteSnapshot, Seed } from "@/lib/difficulty/question-quote-service"

const endpoint = "/api/difficulty-assessment/question-quotes"
const input = "geo-control dq-control"
const btn = buttonVariants({ variant: "outline", size: "sm" })
const primary = buttonVariants({ size: "sm" })
const card = "geo-section-panel dq-surface"
const money = (n: number | null | undefined) => (n == null ? "—" : "¥" + n.toLocaleString("zh-CN"))
const range = (a: number | null, b: number | null) =>
  a === null ? "未报价" : a === b ? money(a) : money(a) + " – " + money(b)
const FieldName = createContext<string | undefined>(undefined)
function Field({ name, children }: { name: string; children: ReactNode }) {
  return (
    <label className="grid min-w-0 content-start gap-1 text-xs font-medium text-slate-600">
      <span>{name}</span>
      <FieldName.Provider value={name}>{children}</FieldName.Provider>
    </label>
  )
}
function Pick({
  value,
  change,
  opts,
}: {
  value: string
  change: (v: string) => void
  opts: [string, string][]
}) {
  return (
    <select
      aria-label={useContext(FieldName)}
      className={input}
      value={value}
      onChange={(e) => change(e.target.value)}
    >
      {opts.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </select>
  )
}
function Num({
  value,
  change,
  min = 0,
  max = 10000000,
  step = 1,
}: {
  value: number | null
  change: (v: number | null) => void
  min?: number
  max?: number
  step?: number
}) {
  return (
    <input
      className={input}
      type="number"
      min={min}
      max={max}
      step={step}
      value={value ?? ""}
      onChange={(e) => change(e.target.value === "" ? null : Number(e.target.value))}
    />
  )
}
function initialDates() {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
  return [7, 14].map((days) => fmt.format(new Date(Date.now() + days * 86400000)))
}
async function req<T>(url: string, init?: RequestInit) {
  const res = await apiFetch(url, init),
    data = await readApiJson<T & { error?: string }>(res, "逐题评估与报价")
  if (!res.ok) throw new Error(data.error || "请求未完成")
  return data as T
}
type Checks = {
  id: string
  question: string
  status: string
  windows: { date: string; status: string; batch: string }[]
}[]
export default function QuestionQuotePanel({ clientId, viewOnly=false }: { clientId: string;viewOnly?:boolean }) {
  const [screen,setScreen]=useState<"board"|"row"|"manage">("board")
  const [basis,setBasis]=useState<PriceBasis>("solo")
  const root=useRef<HTMLDivElement>(null)
  function board(){setScreen("board");requestAnimationFrame(()=>{const h=root.current?.querySelector<HTMLElement>('[data-board-heading]');h?.focus({preventScroll:true});h?.scrollIntoView({block:"start"})})}
  function manage(target:"list"|"add"){setScreen("manage");if(target==="add"){setAdding(true);go(manualInput)}else go(listHead)}
  const url = endpoint + "?clientId=" + encodeURIComponent(clientId)
  const [seed, setSeed] = useState<Seed | null>(null),
    [draft, setDraft] = useState<Draft>(blankDraft)
  const [snap, setSnap] = useState<QuoteSnapshot | null>(null),
    [saved, setSaved] = useState(0),
    [sel, setSel] = useState("")
  const [manual, setManual] = useState(""),
    [candidate, setCandidate] = useState(""),
    [childOf, setChildOf] = useState("")
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [checks, setChecks] = useState<Checks | null>(null),
    [retry, setRetry] = useState(0)
  const [adding, setAdding] = useState(false),
    [query, setQuery] = useState(""),
    [filter, setFilter] = useState("")
  const [part, setPart] = useState<"goal" | "proof" | "cost" | "result">("goal")
  const [entryHint, setEntryHint] = useState("")
  const [dirty, setDirty] = useState(false),
    [pendingVersion, setPendingVersion] = useState<number | null>(null)
  const [bulk, setBulk] = useState(false)
  const editor = useRef<HTMLHeadingElement>(null),
    manualInput = useRef<HTMLInputElement>(null),
    listHead = useRef<HTMLHeadingElement>(null)
  const asideHead = useRef<HTMLHeadingElement>(null)
  const editBase = usePanelIds("question-detail")
  function go(ref: { current: HTMLElement | null }) {
    requestAnimationFrame(() => {
      const el = ref.current
      if (!el) return
      el.focus({ preventScroll: true })
      el.scrollIntoView({ block: "start", behavior: "instant" })
    })
  }
  function selectRow(id: string) {
    setSel(id);setScreen("row")
    go(editor)
  }
  useEffect(() => {
    if (!dirty) return
    const leave = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ""
    }
    window.addEventListener("beforeunload", leave)
    return () => window.removeEventListener("beforeunload", leave)
  }, [dirty])
  useEffect(() => {
    const ctl = new AbortController()
    req<Seed>(url, { signal: ctl.signal })
      .then((data) => {
        if (ctl.signal.aborted) return
        setSeed(data)
        setDirty(false)
        setPendingVersion(null)
        setAdding(!viewOnly && data.canEdit && !data.latest?.draft.rows.length)
        setSnap(data.latest)
        setSaved(data.latest?.revision || 0)
        setDraft(data.latest?.draft || { ...blankDraft(), dates: initialDates() })
        setSel(data.latest?.draft.rows[0]?.id || "")
        setError("")
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setError(String(e.message))
      })
    return () => ctl.abort()
  }, [url, retry,viewOnly])
  const old = Boolean(saved && seed?.latest && saved !== seed.latest.revision)
  const readOnly = busy || old || viewOnly || !seed?.canEdit
  const row = draft.rows.find((r) => r.id === sel),
    line = snap?.result.lines.find((l) => l.id === sel),
    offer = snap?.result.sales?.lines.find((l) => l.id === sel)
  function edit(next: Draft) {
    setDirty(true)
    setDraft(next)
    setSaved(0)
    setSnap(null)
    setChecks(null)
    setNotice("有未保存的更改；请重新测算或保存新版本。")
    setError("")
  }
  function patchRow(p: Partial<Row>) {
    if (row) edit({ ...draft, rows: draft.rows.map((r) => (r.id === row.id ? { ...r, ...p } : r)) })
  }
  function add(items: string[], parentId = "") {
    const existing = new Set(draft.rows.map((r) => r.question))
    const fresh = [...new Set(items.map((s) => s.trim()).filter((s) => s && !existing.has(s)))]
    if (!fresh.length) {
      setEntryHint("这道原问已在清单中，或尚未输入疑问句。")
      return
    }
    if (fresh.some((q) => q.length > 300) || fresh.length + draft.rows.length > 50) {
      setEntryHint("每份最多 50 题，每题不超过 300 字。")
      return
    }
    const added = fresh.map((q) => {
      const r = blankRow(crypto.randomUUID(), q, parentId)
      return assistRow(r, seed?.industry || "", seed?.facts || [], seed?.hints[q])
    })
    edit({ ...draft, rows: [...draft.rows, ...added] })
    setEntryHint("")
    setScreen("row");setSel(added[0].id)
    setPart("goal")
    setAdding(false)
    setFilter("")
    setQuery("")
    go(editor)
    setManual("")
    setCandidate("")
    setChildOf("")
  }
  async function act(f: () => Promise<void>) {
    setBusy(true)
    setError("")
    try {
      await f()
    } catch (e) {
      setError(e instanceof Error ? e.message : "未完成，请重试。")
    } finally {
      setBusy(false)
    }
  }
  function calc(save: boolean) {
    if (!seed || readOnly) return
    void act(async () => {
      const s = await req<QuoteSnapshot>(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: save ? "save" : "preview",
          clientId,
          expected: seed.latest?.revision || 0,
          draft,
        }),
      })
      setSnap(s)
      if (save) setDirty(false)
      setChecks(null)
      setSaved(save ? s.revision : 0)
      if (save) setSeed({ ...seed, latest: s, versions: [s.revision, ...seed.versions].slice(0, 30) })
      setNotice(save ? "已保存独立版本，旧报价不变。" : "服务端已试算，尚未保存。")
    })
  }
  function openVersion(v: number) {
    if (!v || !seed) return
    void act(async () => {
      const s = await req<QuoteSnapshot>(url + "&action=version&version=" + v)
      setDirty(false)
      setPendingVersion(null)
      setAdding(false)
      setChildOf("")
      setManual("")
      setCandidate("")
      setFilter("")
      setQuery("")
      setBulk(false)
      setDraft(s.draft)
      setSnap(s)
      setSaved(s.revision)
      setSel(s.draft.rows[0]?.id || "")
      setChecks(null)
      setNotice(v === seed.latest?.revision ? "已载入最新保存版本。" : "正在查看只读历史版本。")
    })
  }
  function publish(v:number){if(!seed||viewOnly||busy||!seed.canEdit||!seed.canExport)return;void act(async()=>{
    const result=await req<{published:Seed["published"]}>(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"release",clientId,version:v,basis})})
    setSeed(prev=>prev?{...prev,published:result.published}:prev);setNotice(v?"已展示":"已收回")
  })}
  if (!seed)
    return (
      <section className={card} aria-live="polite">
        <div className="dq-section-title">
          {error ? <ShieldCheck size={20} /> : <Loader2 className="dq-spin" size={20} />}
          <div>
            <h2>{error ? "报价未载入" : "正在读取报价…"}</h2>
            {error&&<p>{error}</p>}
          </div>
        </div>
        {error && (
          <button className={btn} onClick={() => setRetry((x) => x + 1)}>
            重试
          </button>
        )}
      </section>
    )
  const hint = row ? suggestQuestion(row.question, seed.facts, seed.hints[row.question]) : null
  const proof = seed.facts.find((f) => f.id === row?.proof)
  const factOpts: [string, string][] = [
    ["", "选择已审核依据"],
    ...seed.facts.map((f) => [f.id, f.title] as [string, string]),
  ]
  const sales = snap?.result.sales
  const shown = draft.rows
    .map((r, i) => ({ r, i, l: snap?.result.lines[i], sale: sales?.lines[i] }))
    .filter(
      ({ r, l, sale }) =>
        r.question.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()) &&
        (!filter || (sale?.tier || l?.state || "待测算") === filter),
    )
  const state = saved
    ? (old ? "只读历史" : "已保存") + " v" + saved
    : snap
      ? "未保存预览"
      : dirty
        ? "有未保存更改"
        : "草稿"
  const chosen = draft.rows.findIndex((r) => r.id === sel)
  const tiers = Array.from(
    new Set(draft.rows.map((_, i) => sales?.lines[i]?.tier || snap?.result.lines[i]?.state || "待测算")),
  )
  function version(v: number) {
    if (!v) return
    if (dirty) setPendingVersion(v)
    else openVersion(v)
  }
  const panel = (k: typeof part) => ({
    role: "tabpanel",
    tabIndex: 0,
    id: editBase + "-panel-" + k,
    "aria-labelledby": editBase + "-tab-" + k,
    hidden: part !== k,
  })
  return (
    <div ref={root} className="dq-quote" aria-label="逐题报价工作台">
    {screen==="board"?<QuoteDecision brand={seed.brand} draft={draft} snap={snap} saved={saved} busy={busy} old={old} canEdit={seed.canEdit && !viewOnly} canExport={seed.canExport && !viewOnly} basis={basis} choose={setBasis} manage={manage} calculate={calc} latest={()=>version(seed.latest?.revision||0)} error={error} url={url}/>:<>
      <nav className="df-advanced-nav" aria-label="返回方案或管理报价"><button type="button" onClick={board}><ArrowLeft size={15}/>返回报价单</button><span>{screen==="row"?"编辑疑问句":"报价管理"}</span>{screen==="row"&&<button type="button" onClick={()=>manage("list")}><Settings2 size={14}/>管理报价</button>}</nav>
      <div className="dq-mobile-nav">
        <span>
          {state} · {draft.rows.length} 题
        </span>
        <button type="button" onClick={() => go(asideHead)}>
          查看本版报价
          <ChevronRight size={15} />
        </button>
      </div>
      <div className="dq-grid">
        <div className="dq-main">
          {screen==="manage" && <section className={card} aria-label="疑问句清单">
            <div className="dq-title-row">
              <div className="dq-section-title">
                <span className="dq-section-icon">
                  <ListChecks size={19} />
                </span>
                <div>
                  <h2 tabIndex={-1} ref={listHead}>
                    疑问句 <span className="dq-count">{draft.rows.length}</span>
                  </h2>

                </div>
              </div>
              <button
                type="button"
                className={btn}
                aria-expanded={adding}
                disabled={readOnly}
                onClick={() => {
                  setAdding((v) => !v)
                  if (!adding) go(manualInput)
                }}
              >
                {adding ? <X size={15} /> : <Plus size={15} />} {adding ? "收起添加" : "添加疑问句"}
              </button>
            </div>
            {adding && (
              <fieldset disabled={readOnly} className="dq-add">
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-48 flex-1">
                    <Field name="从客户疑问句或策略清单选择">
                      <Pick
                        value={candidate}
                        change={(v) => {
                          setCandidate(v)
                          setEntryHint("")
                        }}
                        opts={[
                          ["", "请选择疑问句"],
                          ...seed.questions.map((q) => [q, q] as [string, string]),
                        ]}
                      />
                    </Field>
                  </div>
                  <button className={btn} disabled={!candidate} onClick={() => add([candidate])}>
                    加入此题
                  </button>
                  <button
                    className={btn}
                    disabled={!seed.questions.length}
                    onClick={() => add(seed.questions)}
                  >
                    加入全部客户题
                  </button>
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-48 flex-1">
                    <Field name={childOf ? "新问法（保留父题，重新测评）" : "或手动新增原问"}>
                      <input
                        className={input}
                        value={manual}
                        ref={manualInput}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.nativeEvent.isComposing && manual.trim()) {
                            e.preventDefault()
                            add([manual], childOf)
                          }
                        }}
                        maxLength={300}
                        onChange={(e) => {
                          setManual(e.target.value)
                          setEntryHint("")
                        }}
                        placeholder="输入客户真正想做的疑问句"
                      />
                    </Field>
                  </div>
                  <button className={btn} disabled={!manual.trim()} onClick={() => add([manual], childOf)}>
                    {childOf ? "添加替代题" : "添加原问"}
                  </button>
                  {childOf && (
                    <button className={btn} onClick={() => setChildOf("")}>
                      取消关联
                    </button>
                  )}
                </div>

                {entryHint && (
                  <p role="status" className="dq-note">
                    {entryHint}
                  </p>
                )}
              </fieldset>
            )}
            {draft.rows.length > 0 && (
              <div className="dq-list-tools">
                <label className="dq-search">
                  <Search size={15} />
                  <input
                    aria-label="搜索本版原问"
                    type="search"
                    placeholder="查找本版原问"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </label>
                <select
                  className="geo-control dq-filter"
                  aria-label="筛选报价状态"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                >
                  <option value="">全部报价状态</option>
                  {Array.from(new Set([...tiers, ...(filter ? [filter] : [])])).map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </div>
            )}
            {!draft.rows.length ? (
              <div className="dq-empty">
                <FileQuestion size={24} />
                <h3>还没有疑问句</h3>
                <p>
                  {seed.canEdit
                    ? "从上方选择客户已有的题，或输入第一道原问。不同问法将分开计价。"
                    : "当前为只读权限，编辑成员保存首版报价后会在这里显示。"}
                </p>
              </div>
            ) : !shown.length ? (
              <div className="dq-empty">
                <Search size={22} />
                <h3>没有符合条件的原问</h3>
                <button
                  className={btn}
                  onClick={() => {
                    setQuery("")
                    setFilter("")
                  }}
                >
                  清除搜索与筛选
                </button>
              </div>
            ) : (
              <div className="dq-sheet-wrap">
                <ul className="grid list-none gap-0 p-0">{shown.map(({r,i,l,sale})=><li key={r.id} className="flex items-center gap-3 border-b border-slate-200 py-2">
                  <button type="button" className="dq-question flex-1" aria-label={"编辑："+r.question} onClick={()=>selectRow(r.id)}><span className="dq-index">{String(i+1).padStart(2,"0")}</span><span>{r.question}</span></button>
                  <PriceStatus text={sale?.tier||l?.state||"待测算"}/>
                </li>)}</ul>
              </div>
            )}
            {draft.rows.length > 0 && (
              <div className="dq-list-foot">
                <span aria-live="polite">
                  显示 {shown.length} / {draft.rows.length} 题
                </span>
                <details className="dq-batch">
                  <summary>批量操作</summary>
                  <div className="dq-batch-actions">
                    <button
                      className={btn}
                      disabled={readOnly || !draft.rows.length}
                      onClick={() => {
                        edit({
                          ...draft,
                          rows: draft.rows.map((r) =>
                            assistRow(r, seed.industry, seed.facts, seed.hints[r.question]),
                          ),
                        })
                        setNotice(
                          "仅按已审核的同题材料预填可解释的档位；未证明的实力、资格和竞压仍须核验。",
                        )
                      }}
                    >
                      按已审资料辅助初评
                    </button>
                    <button
                      type="button"
                      className={btn}
                      disabled={readOnly || draft.rows.length < 3}
                      onClick={() => setBulk((v) => !v)}
                    >
                      前 3 题冲前三，其余做覆盖
                    </button>
                  </div>
                </details>
              </div>
            )}
            {bulk && (
              <div className="dq-confirm" role="group" aria-label="确认批量修改目标">
                <span>将按原清单顺序覆盖全部 {draft.rows.length} 题的目标，不只修改筛选结果。</span>
                <button className={btn} onClick={() => setBulk(false)}>
                  取消
                </button>
                <button
                  className={primary}
                  disabled={readOnly}
                  onClick={() => {
                    setBulk(false)
                    edit({
                      ...draft,
                      rows: draft.rows.map((r, i) => ({
                        ...r,
                        goal: {
                          kind: i < 3 ? "rank" : "coverage",
                          rank: 3,
                          percent: 0,
                          rounds: i < 3 ? 2 : 1,
                        },
                      })),
                    })
                  }}
                >
                  应用目标
                </button>
              </div>
            )}
          </section>}
          {screen==="row" && row && (
            <section className={card + " dq-editor"}>
              <div className="dq-editor-head">
                <div>
                  <div className="dq-meta">
                    第 {chosen + 1} / {draft.rows.length} 题
                  </div>
                  <h2 tabIndex={-1} ref={editor}>
                    {row.question}
                  </h2>
                </div>
                <div className="dq-pager">
                  <button
                    type="button"
                    aria-label="上一题"
                    className={btn}
                    disabled={chosen <= 0}
                    onClick={() => selectRow(draft.rows[chosen - 1].id)}
                  >
                    <ArrowLeft size={15} />
                  </button>
                  <button
                    type="button"
                    aria-label="下一题"
                    className={btn}
                    disabled={chosen >= draft.rows.length - 1}
                    onClick={() => selectRow(draft.rows[chosen + 1].id)}
                  >
                    <ArrowRight size={15} />
                  </button>
                </div>
              </div>
              <WorkTabs
                base={editBase}
                small
                value={part}
                change={setPart}
                label="当前题目的编辑分区"
                choices={[
                  { key: "goal", label: "验收目标", icon: <Target size={14} /> },
                  { key: "proof", label: "准入与履约", icon: <ShieldCheck size={14} /> },
                  { key: "cost", label: "评分与成本", icon: <SlidersHorizontal size={14} /> },
                  { key: "result", label: "测算依据", icon: <ClipboardList size={14} /> },
                ]}
              />
              <div {...panel("goal")}>
                <fieldset disabled={readOnly} className="dq-fields">
                  {" "}
                  <div className="flex flex-wrap gap-4 text-sm">
                    <label>
                      <input
                        type="checkbox"
                        checked={row.included}
                        onChange={(e) => patchRow({ included: e.target.checked })}
                      />{" "}
                      纳入本版
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={row.sensitive || sensitiveQuestion(seed.industry, row.question)}
                        disabled={sensitiveQuestion(seed.industry, row.question)}
                        onChange={(e) => patchRow({ sensitive: e.target.checked })}
                      />{" "}
                      敏感业务（负责人复核）
                    </label>
                    <button
                      className="text-blue-700 underline"
                      onClick={() => {
                        setAdding(true)
                        setScreen("manage");setChildOf(row.id)
                        go(manualInput)
                        setManual(row.question)
                        setNotice("请在上方新问法框内修改；原问和基线不动。")
                      }}
                    >
                      从此题另建问法
                    </button>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <Field name="本题验收目标">
                      <Pick
                        value={row.goal.kind}
                        change={(v) =>
                          patchRow({
                            goal: {
                              ...row.goal,
                              kind: v as Row["goal"]["kind"],
                              percent: v === "rate" ? row.goal.percent || 40 : 0,
                            },
                          })
                        }
                        opts={[
                          ["coverage", "有覆盖（至少提及一次）"],
                          ["rank", "本题渗透排名"],
                          ["rate", "达到指定提及率"],
                        ]}
                      />
                    </Field>
                    {row.goal.kind === "rank" && (
                      <Field name="目标前 K 名">
                        <Num
                          value={row.goal.rank}
                          min={1}
                          max={100}
                          change={(v) => patchRow({ goal: { ...row.goal, rank: v ?? 1 } })}
                        />
                      </Field>
                    )}
                    {row.goal.kind !== "coverage" && (
                      <Field name="提及率底线（%）">
                        <Num
                          value={row.goal.percent}
                          change={(v) => patchRow({ goal: { ...row.goal, percent: v ?? 0 } })}
                          max={100}
                        />
                      </Field>
                    )}
                    <Field name="连续验收轮数">
                      <Num
                        value={row.goal.rounds}
                        min={1}
                        max={12}
                        change={(v) => patchRow({ goal: { ...row.goal, rounds: v ?? 1 } })}
                      />
                    </Field>
                  </div>
                  <details className="rounded-lg border p-2">
                    <summary className="cursor-pointer text-sm">指定模型的提及率底线（可选）</summary>
                    <p className="my-2 text-xs text-slate-500">
                      留空表示只考核总体。填写后，该模型也须达到门槛；基线未测到该模型则不报价。
                    </p>
                    <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                      {(Object.keys(MODEL_LABELS) as (keyof typeof MODEL_LABELS)[]).map((m) => (
                        <Field key={m} name={MODEL_LABELS[m] + "底线（%）"}>
                          <Num
                            value={row.goal.modelFloors?.[m] ?? null}
                            max={100}
                            change={(v) => {
                              const floors = { ...row.goal.modelFloors }
                              if (v === null || v === 0) delete floors[m]
                              else floors[m] = v
                              patchRow({ goal: { ...row.goal, modelFloors: floors } })
                            }}
                          />
                        </Field>
                      ))}
                    </div>
                  </details>
                </fieldset>
              </div>
              <div {...panel("proof")}>
                <fieldset disabled={readOnly} className="dq-fields">
                  {" "}
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    <Field name="资格核验">
                      <Pick
                        value={row.qualification}
                        change={(v) => patchRow({ qualification: v as Row["qualification"] })}
                        opts={[
                          ["unknown", "尚未核验"],
                          ["missing", "确认缺必要资格"],
                          ["verified", "所需资质已核实"],
                          ["unneeded", "此项业务不要求专项资质"],
                        ]}
                      />
                    </Field>
                    <Field name="拟推广内容、渠道及授权">
                      <Pick
                        value={row.promotion}
                        change={(v) => patchRow({ promotion: v as Row["promotion"] })}
                        opts={[
                          ["unknown", "待核验"],
                          ["prohibited", "不允许"],
                          ["allowed", "已核范围及授权"],
                        ]}
                      />
                    </Field>
                    <Field name="真实服务是否匹配原问">
                      <Pick
                        value={row.fit}
                        change={(v) => patchRow({ fit: v as Row["fit"] })}
                        opts={[
                          ["unknown", "待核验"],
                          ["matches", "匹配"],
                          ["limited", "有可接受限制"],
                          ["impossible", "必要条件不符，应改题"],
                        ]}
                      />
                    </Field>
                  </div>
                  {hint && (
                    <p className="rounded bg-slate-50 p-2 text-xs text-slate-600">
                      意图提示：{hint.intent}
                      {hint.matches.length > 0 &&
                        " 可先核对：" +
                          hint.matches
                            .slice(0, 3)
                            .map((f) => f.title)
                            .join("、")}
                    </p>
                  )}
                  <Field name="受众、行动、地域及硬条件">
                    <textarea
                      className={input}
                      value={row.intent}
                      onChange={(e) => patchRow({ intent: e.target.value })}
                      maxLength={500}
                    />
                  </Field>
                  <div className="grid gap-3 md:grid-cols-2">
                    <Field name="企业准入依据">
                      <Pick value={row.proof} change={(proof) => patchRow({ proof })} opts={factOpts} />
                    </Field>
                    <Field name="评估置信度">
                      <Pick
                        value={row.confidence}
                        change={(v) => patchRow({ confidence: v as Row["confidence"] })}
                        opts={[
                          ["low", "低 · 不出正式价"],
                          ["medium", "中 · 关键项已核"],
                          ["high", "高 · 已交叉核验"],
                        ]}
                      />
                    </Field>
                  </div>
                  {proof && (
                    <p className="break-words rounded bg-slate-50 p-2 text-xs">
                      出处：{proof.source} ｜ {proof.excerpt}
                    </p>
                  )}
                  {!seed.facts.length && (
                    <p className="text-xs text-amber-800">
                      当前没有带出处的已审核材料。请先在本客户知识库补充、审核资料；不能用自述自动放行。
                    </p>
                  )}
                  <RowSalesFields
                    row={row}
                    draft={draft}
                    industry={seed.industry}
                    facts={seed.facts}
                    canReview={seed.canReview}
                    patch={patchRow}
                  />
                  <Field name="核验理由 / 缺项及下一步">
                    <textarea
                      className={input}
                      value={row.note}
                      maxLength={700}
                      onChange={(e) => patchRow({ note: e.target.value })}
                    />
                  </Field>
                </fieldset>
              </div>
              <div {...panel("cost")}>
                <fieldset disabled={readOnly} className="dq-fields">
                  {" "}
                  <QuoteMarketFields
                    row={row}
                    draft={draft}
                    patch={patchRow}
                    facts={seed.facts}
                    batches={seed.batches}
                    review={seed.canReview}
                  />
                  <Field name="专属外部成本（元）">
                    <Num value={row.external} change={(v) => patchRow({ external: v ?? 0 })} />
                  </Field>
                  <Fold title="建设评分与证据" note="分项标准">
                    {" "}
                    <div className="grid gap-3 sm:grid-cols-2">
                      {AXES.map((k) => (
                        <div key={k} className="space-y-1 rounded-lg border p-2">
                          <Field name={k + " · " + AXIS_LABELS[k]}>
                            <Pick
                              value={row.axes[k].grade === null ? "" : String(row.axes[k].grade)}
                              change={(v) =>
                                patchRow({
                                  axes: {
                                    ...row.axes,
                                    [k]: { ...row.axes[k], grade: v === "" ? null : Number(v) },
                                  },
                                })
                              }
                              opts={[
                                ["", "未评（不默认为中档）"],
                                ...ANCHORS[k].map((a, i) => [String(i), i + " · " + a] as [string, string]),
                              ]}
                            />
                          </Field>
                          <Field name={AXIS_LABELS[k] + "证据来源"}>
                            <Pick
                              value={row.axes[k].ref}
                              change={(ref) =>
                                patchRow({ axes: { ...row.axes, [k]: { ...row.axes[k], ref } } })
                              }
                              opts={
                                k === "C"
                                  ? [...factOpts, ["@baseline", "本题基线（仅支持 0–2 档）"]]
                                  : factOpts
                              }
                            />
                          </Field>
                        </div>
                      ))}
                    </div>
                  </Fold>{" "}
                  {draft.groups.length > 0 && (
                    <div className="flex flex-wrap gap-3 text-sm">
                      共用工作项：
                      {draft.groups.map((g) => (
                        <label key={g.id}>
                          <input
                            type="checkbox"
                            checked={row.groupIds.includes(g.id)}
                            onChange={(e) =>
                              patchRow({
                                groupIds: e.target.checked
                                  ? [...row.groupIds, g.id]
                                  : row.groupIds.filter((id) => id !== g.id),
                              })
                            }
                          />{" "}
                          {g.name}
                        </label>
                      ))}
                    </div>
                  )}
                </fieldset>
              </div>
              <div {...panel("result")}>
                {!line && (
                  <div className="dq-empty">
                    <Calculator size={22} />
                    <h3>还没有本题的测算结果</h3>
                    <p>填写目标和证据后，使用「逐题试算」查看报价依据及待办。</p>
                  </div>
                )}{" "}
                {line && (
                  <div className="dq-readout">
                    {offer && (
                      <div className="mb-3 space-y-1">
                        <b>
                          {offer.tier} · 单做 {range(offer.soloLow, offer.soloHigh)} ／ 合做分摊{" "}
                          {range(offer.bundleLow, offer.bundleHigh)}
                        </b>
                        <p>{offer.scope}</p>
                        {offer.tier === "试点预算" && (
                          <p>
                            按拟做工作估算，不是达标或前三承诺。{offer.work.join("；")} · 新样本{" "}
                            {offer.samples} 条
                          </p>
                        )}
                        {line.market && (
                          <MarketReadout
                            market={line.market}
                            showCalibration={!!row.market && row.market.calibration !== "off"}
                          />
                        )}
                        {line.diagnosis && (
                          <p>
                            <strong>目标差距诊断：</strong>
                            {diagnosticText(line.diagnosis)}
                          </p>
                        )}
                        {offer.comparison && <p>{offer.comparison}</p>}
                        {!!offer.missing.length && (
                          <div>
                            <strong>待办与转正式条件</strong>
                            <ul className="list-disc pl-5">
                              {offer.missing.map((v) => (
                                <li key={v}>{v}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    )}
                    <b>
                      正式测评：{line.state} · {range(line.low, line.high)}
                    </b>
                    <p>{line.reason}</p>
                    {snap?.baseline?.stats[row.question] && (
                      <p>
                        基线：{snap.baseline.stats[row.question].mentions}/
                        {snap.baseline.stats[row.question].answers} 次提及；名次{" "}
                        {snap.baseline.stats[row.question].rank ?? "未上榜"}；
                        {snap.baseline.stats[row.question].peers} 个主体。请求位置：{snap.baseline.location}
                        。定位凭据：
                        {snap.baseline.stats[row.question].geoVerified
                          ? "已核对该题独立搜索出站记录"
                          : "未核／无定位"}
                        。
                      </p>
                    )}
                    {line.hours !== null && (
                      <p>
                        目标差距 G={line.gap}；专属 {line.hours} 小时，复测 {line.samples} 个样本。
                        {line.work.join("；")}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </section>
          )}
          {screen==="manage" && <section className={card + " dq-settings"}>
            <div className="dq-section-title">
              <span className="dq-section-icon">
                <Settings2 size={18} />
              </span>
              <div>
                <h2>报价设置</h2>
                <p>以下设置对这一版报价单生效，不改动已保存的历史版本。</p>
              </div>
            </div>
            <Fold title="基线与复测安排" note={draft.baselineId ? "已选基线" : "未选基线"}>
              <fieldset disabled={readOnly}>
                {" "}
                <div className="grid gap-3 md:grid-cols-2">
                  <Field name="同一客户的基线批次">
                    <Pick
                      value={draft.baselineId}
                      change={(id) => edit({ ...draft, baselineId: id })}
                      opts={[
                        ["", "未选择 · 不使用整体渗透率代替"],
                        ...(draft.baselineId && !seed.batches.some((b) => b.id === draft.baselineId)
                          ? [[draft.baselineId, "已绑定：" + draft.baselineId] as [string, string]]
                          : []),
                        ...seed.batches.map((b) => [b.id, b.label] as [string, string]),
                      ]}
                    />
                  </Field>
                  <div>
                    <div className="mb-1 text-xs text-slate-600">预定复测日期 · 北京时间，按顺序使用</div>
                    <div className="flex flex-wrap gap-2">
                      {draft.dates.map((d, i) => (
                        <input
                          key={i}
                          aria-label={"第" + (i + 1) + "轮验收日期"}
                          type="date"
                          className="geo-control dq-date"
                          value={d}
                          onChange={(e) =>
                            edit({
                              ...draft,
                              dates: draft.dates.map((old, j) => (j === i ? e.target.value : old)),
                            })
                          }
                        />
                      ))}
                      <button
                        className={btn}
                        disabled={draft.dates.length >= 12}
                        onClick={() => edit({ ...draft, dates: [...draft.dates, ""] })}
                      >
                        加一轮
                      </button>
                      {draft.dates.length > 0 && (
                        <button
                          className={btn}
                          onClick={() => edit({ ...draft, dates: draft.dates.slice(0, -1) })}
                        >
                          减一轮
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </fieldset>
            </Fold>
            <Fold title="售前试点预算" note="整单共用">
              <fieldset disabled={readOnly}>
                <PilotPlanFields draft={draft} edit={edit} />
              </fieldset>
            </Fold>
            <Fold title="费率、预算与共享工作项" note="财务核价">
              <fieldset disabled={readOnly} className="space-y-3">
                <p className="text-xs text-slate-500">
                  默认数字仅供试算，不代表市场价格。预算不参与评分。工作项售价＝净成本 ÷（1−服务毛利率）。
                </p>
                <div className="grid gap-3 sm:grid-cols-3">
                  {(
                    [
                      ["start", "整单启动成本（元）"],
                      ["hour", "人工完全成本（元/时）"],
                      ["sample", "独立复测成本（元/次）"],
                      ["margin", "服务毛利率（%）"],
                      ["high", "高置信工时上浮（%）"],
                      ["medium", "中置信工时上浮（%）"],
                    ] as const
                  ).map(([k, n]) => (
                    <Field key={k} name={n}>
                      <Num
                        value={draft.rates[k]}
                        change={(v) =>
                          edit({ ...draft, rates: { ...draft.rates, [k]: v ?? 0, confirmed: false } })
                        }
                      />
                    </Field>
                  ))}
                  <Field name="财务核价依据（内部，不导出）">
                    <input
                      className={input}
                      value={draft.rates.costReference || ""}
                      placeholder="成本台账:编号 或 工单:编号"
                      onChange={(e) =>
                        edit({
                          ...draft,
                          rates: { ...draft.rates, costReference: e.target.value, confirmed: false },
                        })
                      }
                    />
                  </Field>
                  <Field name="实际成本核价日">
                    <input
                      className={input}
                      type="date"
                      value={draft.rates.checkedOn || ""}
                      onChange={(e) =>
                        edit({
                          ...draft,
                          rates: { ...draft.rates, checkedOn: e.target.value, confirmed: false },
                        })
                      }
                    />
                  </Field>
                  <Field name="报价有效期（天）">
                    <Num
                      value={draft.validDays ?? 30}
                      min={1}
                      max={365}
                      change={(v) => edit({ ...draft, validDays: v ?? 30 })}
                    />
                  </Field>
                  <Field name="客户预算（元，可空）">
                    <Num value={draft.budget} change={(budget) => edit({ ...draft, budget })} />
                  </Field>
                </div>
                {draft.groups.map((g, i) => (
                  <div className="grid gap-2 sm:grid-cols-2" key={g.id}>
                    <Field name={"共享工作项 " + (i + 1)}>
                      <input
                        className={input}
                        value={g.name}
                        onChange={(e) =>
                          edit({
                            ...draft,
                            groups: draft.groups.map((o) =>
                              o.id === g.id ? { ...o, name: e.target.value } : o,
                            ),
                          })
                        }
                      />
                    </Field>
                    <Field name="题组一次性净成本（元）">
                      <Num
                        value={g.cost}
                        change={(v) =>
                          edit({
                            ...draft,
                            groups: draft.groups.map((o) => (o.id === g.id ? { ...o, cost: v ?? 0 } : o)),
                          })
                        }
                      />
                    </Field>
                  </div>
                ))}
                <button
                  className={btn}
                  disabled={draft.groups.length >= 20}
                  onClick={() =>
                    edit({
                      ...draft,
                      groups: [
                        ...draft.groups,
                        {
                          id: crypto.randomUUID(),
                          name: "共享工作项 " + (draft.groups.length + 1),
                          cost: 0,
                        },
                      ],
                    })
                  }
                >
                  新增共享工作项
                </button>
                <label className="block text-sm">
                  <input
                    type="checkbox"
                    disabled={!seed.canReview}
                    checked={draft.rates.confirmed}
                    onChange={(e) =>
                      edit({ ...draft, rates: { ...draft.rates, confirmed: e.target.checked } })
                    }
                  />{" "}
                  负责人已用本团队的真实工单或台账核对费率（变更后须重新签认）
                </label>
              </fieldset>
            </Fold>
          </section>}
          {screen==="manage" && saved > 0 && snap && snap.result.count > 0 && (
            <ActualCosts
              key={saved}
              clientId={clientId}
              version={saved}
              result={snap.result}
              canEdit={seed.canLog && !viewOnly}
            />
          )}
        </div>
        <aside className={card + " dq-aside"} aria-label="本版报价">
          <div className="dq-aside-title">
            <h2 tabIndex={-1} ref={asideHead}>
              <Calculator size={18} />
              报价操作
            </h2>
            <span className="dq-version">{state}</span>
          </div>
          {old && (
            <p className="dq-note">
              历史版本只读。
              <button type="button" onClick={() => version(seed.latest!.revision)}>
                返回最新版本
              </button>
            </p>
          )}
          {(!seed.canEdit||viewOnly) && !old && <p className="dq-note">当前为只读权限，可以查看已保存的报价。</p>}
          <div className="dq-actions">
            <button className={btn} disabled={readOnly || !draft.rows.length} onClick={() => calc(false)}>
              <Calculator size={15} />
              逐题试算
            </button>
            <button
              className={primary}
              disabled={readOnly || !draft.rows.length}
              onClick={() => calc(true)}
            >
              {busy ? <Loader2 size={15} className="dq-spin" /> : <Save size={15} />}保存报价版本
            </button>
          </div>
          <div className="dq-feedback" role="status" aria-live="polite">
            {busy ? "处理中…" : notice}
          </div>
          {error && (
            <div className="dq-error" role="alert">
              {error}{" "}
              <button
                type="button"
                onClick={() => {
                  if (dirty) setPendingVersion(-1)
                  else setRetry((x) => x + 1)
                }}
              >
                重新载入已保存版本
              </button>
            </div>
          )}
          {seed.versions.length > 0 && (
            <label className="dq-version-picker">
              <span>
                <History size={14} />
                历史报价版本
              </span>
              <select
                aria-label="历史报价版本"
                className={input}
                value={saved || ""}
                disabled={busy}
                onChange={(e) => version(Number(e.target.value))}
              >
                <option value="">选择历史版本</option>
                {seed.versions.map((v) => (
                  <option key={v} value={v}>
                    报价 v{v}
                    {v === seed.latest?.revision ? "（最新）" : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          {pendingVersion !== null && (
            <div className="dq-confirm" role="group" aria-label="未保存更改">
              <span>当前修改尚未保存。载入后会放弃这些修改。</span>
              <button className={btn} onClick={() => setPendingVersion(null)}>
                保留编辑
              </button>
              <button
                className={btn}
                onClick={() => {
                  if (pendingVersion === -1) {
                    setPendingVersion(null)
                    setRetry((x) => x + 1)
                  } else openVersion(pendingVersion)
                }}
              >
                放弃并载入
              </button>
            </div>
          )}
          {saved>0 && seed.canExport&&!viewOnly && <Fold title="客户报价单">
            <div className="space-y-2"><label className="grid gap-1 text-xs">价格口径<select className={input} value={basis} onChange={e=>setBasis(e.target.value==="bundle"?"bundle":"solo")}><option value="solo">单题价</option><option value="bundle">组合内单价</option></select></label>
            <div className="flex flex-wrap gap-2"><a className={btn} target="_blank" rel="noopener noreferrer" href={url+"&action=export&format=brief&version="+saved+"&basis="+basis}>预览报价单</a><a className={btn} download href={url+"&action=export&format=brief&download=1&version="+saved+"&basis="+basis}><ArrowDownToLine size={14}/>HTML</a><a className={btn} download href={url+"&action=export&version="+saved+"&basis="+basis}>CSV</a></div>
            {seed.canEdit && <><p className="text-xs text-slate-600">{seed.published?"客户可见：v"+seed.published.revision+" · "+basisLabel(seed.published.basis):"未向客户展示"}</p>
            <div className="flex flex-wrap gap-2"><button className={btn} disabled={busy||old||(!sales?.formalCount&&!sales?.pilotCount)||(seed.published?.revision===saved&&seed.published?.basis===basis)} onClick={()=>publish(saved)}>向客户展示此版</button>{seed.published&&<button className={btn} disabled={busy} onClick={()=>publish(0)}>收回展示</button>}</div></>}
            </div></Fold>}
          {saved > 0 && snap?.result.sales && snap.result.count !== 0 && (
            <Fold title="约定窗口验收">
              <button
                className={btn}
                disabled={busy}
                onClick={() =>
                  void act(async () => setChecks(await req<Checks>(url + "&action=check&version=" + saved)))
                }
              >
                <Check size={15} />
                核对约定窗口
              </button>{" "}
              {checks && (
                <ul className="space-y-2 text-sm">
                  {checks.map((c) => (
                    <li key={c.id}>
                      <b>{c.status}</b> · {c.question}
                      <br />
                      <span className="text-xs">
                        {c.windows
                          .map((w) => w.date + "：" + w.status + (w.batch ? "（" + w.batch + "）" : ""))
                          .join("；")}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Fold>
          )}
          <button type="button" className="dq-back" onClick={board}>
            返回报价单
          </button>

        </aside>
      </div>
    </>}
    </div>
  )
}

function ActualCosts({
  clientId,
  version,
  result,
  canEdit,
}: {
  clientId: string
  version: number
  result: QuoteSnapshot["result"]
  canEdit: boolean
}) {
  const items = result.lines.filter((l) => l.low !== null),
    [id, setId] = useState(""),
    [rec, setRec] = useState<ActualReceipt | null>(null)
  const [v, setV] = useState<ActualInput>({
    rowId: "",
    hours: 0,
    labor: 0,
    external: 0,
    sampling: 0,
    reference: "",
  })
  const [msg, setMsg] = useState(""),
    [busy, setBusy] = useState(false),
    [ready, setReady] = useState(false)
  useEffect(() => {
    if (!id) return
    const ctl = new AbortController()
    req<{ receipt: ActualReceipt | null }>(
      endpoint +
        "?action=actual&clientId=" +
        encodeURIComponent(clientId) +
        "&version=" +
        version +
        "&rowId=" +
        encodeURIComponent(id),
      { signal: ctl.signal },
    )
      .then(({ receipt }) => {
        if (!ctl.signal.aborted) {
          setRec(receipt)
          setV({
            rowId: id,
            hours: receipt?.hours ?? 0,
            labor: receipt?.labor ?? 0,
            external: receipt?.external ?? 0,
            sampling: receipt?.sampling ?? 0,
            reference: receipt?.reference ?? "",
          })
          setReady(true)
        }
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setMsg(e.message)
      })
    return () => ctl.abort()
  }, [id, clientId, version])
  async function submit() {
    setBusy(true)
    try {
      const r = await req<ActualReceipt>(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "actual",
          clientId,
          version,
          expected: rec?.sequence || 0,
          actual: v,
        }),
      })
      setRec(r)
      setMsg("成本已留档；原报价未变。")
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "未保存")
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className={card + " dq-review"}>
      <Fold title="内部复盘 · 实际工时与成本" note="按已存版本">
        <p className="text-xs text-slate-500">
          按原报价版本分别记录专属成本与共用成本。与预计净成本比较，不拿实际成本对比客户售价。
        </p>
        <fieldset disabled={busy} className="space-y-2">
          <Field name="选择成本项">
            <Pick
              value={id}
              change={(id) => {
                setId(id)
                setRec(null)
                setReady(false)
                setMsg("")
              }}
              opts={[
                ["", "选择题目或共享成本"],
                ["@shared", "整单共享工作（只录一次）"],
                ...items.map((l) => [l.id, l.question] as [string, string]),
              ]}
            />
          </Field>
          {id && ready && (
            <fieldset disabled={!canEdit || busy} className="space-y-2">
              <div className="grid gap-2 sm:grid-cols-4">
                {(
                  [
                    ["hours", "实际工时"],
                    ["labor", "实付人工成本（元）"],
                    ["external", "外部成本（元）"],
                    ["sampling", "复测成本（元）"],
                  ] as const
                ).map(([k, label]) => (
                  <Field key={k} name={label}>
                    <Num value={v[k]} step={0.01} change={(n) => setV({ ...v, [k]: n ?? 0 })} />
                  </Field>
                ))}
              </div>
              <Field name="依据（工单 / 成本台账编号）">
                <input
                  className={input}
                  maxLength={300}
                  value={v.reference}
                  onChange={(e) => setV({ ...v, reference: e.target.value })}
                />
              </Field>
              <button className={btn} disabled={!v.reference.trim()} onClick={() => void submit()}>
                保存成本回填
              </button>
            </fieldset>
          )}
        </fieldset>
        {rec && (
          <p className="text-sm">
            实际 {money(rec.actual)} ｜ 原预计净成本 {range(rec.netLow, rec.netHigh)} ｜{" "}
            {rec.actual < rec.netLow ? "低于预计" : rec.actual > rec.netHigh ? "超过预计" : "落在区间内"} ·
            记录 v{rec.sequence}
          </p>
        )}
        <p aria-live="polite" className="text-xs">
          {msg}
        </p>
      </Fold>
    </section>
  )
}
