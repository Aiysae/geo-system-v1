"use client"

import { ModuleIcon } from "@/components/ui/module-icon"
import { useMemo, useState } from "react"
import Link from "next/link"
import type { KeywordEntry } from "@/lib/premium-insights/vocabulary"
import { buildWorkspaceResultUrl } from "@/lib/workspace-navigation"

const PAGE_SIZE = 50
export function KeywordPanel({ clientId, initial }: { clientId: string; initial: KeywordEntry[] }) {
  const path = "/api/account/premium/" + encodeURIComponent(clientId) + "/vocabulary"
  const [rows, setRows] = useState(initial)
  const [text, setText] = useState("")
  const [notice, setNotice] = useState("")
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState("")
  const [category, setCategory] = useState("")
  const [page, setPage] = useState(0)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const counts = useMemo(() => {
    const groups = new Map<string, number>()
    for (const row of rows) groups.set(row.category, (groups.get(row.category) || 0) + 1)
    return [...groups.entries()].sort((a, b) => b[1] - a[1])
  }, [rows])
  const filtered = useMemo(() => rows.filter(row => (!category || row.category === category)
    && row.term.toLowerCase().includes(query.trim().toLowerCase())), [rows, category, query])
  function openSelectedTopics() {
    if (!selected.size) return
    try {
      const selection = crypto.randomUUID()
      sessionStorage.setItem(`geo:topic-selection:${selection}`, JSON.stringify({ clientId, terms: [...selected] }))
      const target = new URL(buildWorkspaceResultUrl({ clientId, module: "keyword", view: "questions" }), window.location.origin)
      target.searchParams.set("selection", selection)
      window.location.assign(`${target.pathname}${target.search}`)
    } catch {
      setNotice("浏览器未能保存选词，请重新点击；也可打开选题页粘贴关键词。")
    }
  }
  async function save() {
    if (busy || !text.trim()) return
    setBusy(true)
    try {
      const result = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) })
      const saved = await result.json()
      if (!result.ok) throw new Error(saved.error || "导入失败")
      const response = await fetch(path, { cache: "no-store" })
      if (!response.ok) throw new Error("导入已保存，请刷新查看词库")
      setRows((await response.json()).entries)
      setText(""); setPage(0)
      setNotice(`新增 ${saved.added} 个词，词库共 ${saved.total} 个词。`)
    } catch (e) { setNotice(e instanceof Error ? e.message : "导入失败") } finally { setBusy(false) }
  }
  return <section className="geo-panel space-y-4 p-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-sm text-slate-600">选择关键词，继续生成选题。</p>
      <Link href={buildWorkspaceResultUrl({ clientId, module: "keyword", view: "questions" })} className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline"><ModuleIcon module="keyword" className="h-4 w-4" />进入关键词、选题与标题</Link></div>
    <details open={rows.length === 0} className="rounded-lg border border-border p-3">
    <summary className="cursor-pointer text-sm font-medium">导入词库</summary>
    <div className="mt-3 space-y-3">
    <p className="text-sm text-slate-600">最多 5,000 个不同词项，支持每行一词或「词项、分类」两列 CSV。导入与统计免费。</p>
    <label className="block text-sm">选择词库文件<input type="file" accept=".csv,.txt,text/csv,text/plain" disabled={busy} className="mt-1 block max-w-full" onChange={async e => {
      const file = e.currentTarget.files?.[0]
      if (!file) return
      if (file.size > 2 * 1024 * 1024) { setNotice("请使用 2 MB 以内的文件"); return }
      try { setText(await file.text()); setNotice("文件已读取，点击导入保存") } catch { setNotice("文件读取失败") }
    }} /></label>
    <textarea aria-label="词库文本" className="geo-control block px-3 py-2 text-sm" rows={3} value={text} onChange={e => setText(e.target.value)} />
    <button type="button" disabled={busy || !text.trim()} className="rounded-lg bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50" onClick={() => void save()}>{busy ? "导入中…" : "导入词库"}</button>
    </div></details>
    <p role="status" className="text-sm">{notice}</p>
    {rows.length > 0 ? <>
    <h3 className="font-semibold">词项分布 · {rows.length.toLocaleString("zh-CN")} 个词</h3>
    <div className="flex flex-wrap gap-2">{counts.map(([name, count]) => <button type="button" key={name} aria-pressed={category === name} onClick={() => { setCategory(category === name ? "" : name); setPage(0) }} className="rounded-lg border border-border bg-muted px-3 py-2 text-sm hover:border-primary aria-pressed:border-primary aria-pressed:bg-secondary aria-pressed:text-primary">{name} {count}</button>)}</div>
    <div className="flex flex-wrap items-center gap-3 text-sm"><label>搜索词项 <input value={query} onChange={e => { setQuery(e.target.value); setPage(0) }} className="rounded border p-1" /></label>
      {category && <button type="button" onClick={() => { setCategory(""); setPage(0) }}>清除分类筛选</button>}
      <a className="text-blue-700 underline" href={path + "?export=csv"}>导出全部 CSV</a></div>
    <p className="text-sm text-slate-600">匹配 {filtered.length} 个词 · 每页 {PAGE_SIZE} 个</p>
    {rows.length > 0 && <div className="flex flex-wrap items-center gap-3 text-sm">
      <button type="button" disabled={!selected.size} onClick={openSelectedTopics} className="rounded-lg bg-primary px-4 py-2.5 font-medium text-primary-foreground disabled:opacity-50">用选中词生成选题</button>
      <span className="text-slate-600">已选 {selected.size} / 30 个</span>
      {selected.size > 0 && <button type="button" className="text-primary hover:underline" onClick={() => setSelected(new Set())}>清空选择</button>}
    </div>}
    <table className="w-full table-fixed text-left text-sm"><thead className="geo-table-head"><tr><th className="w-11 px-3 py-2"><span className="sr-only">选择词项</span></th><th className="px-3 py-2">词项</th><th className="w-1/3 px-3 py-2">分类</th></tr></thead>
      <tbody>{filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(row => <tr key={row.term} className="border-t border-border">
        <td className="px-3 py-2"><input type="checkbox" aria-label={`选择词项：${row.term}`} checked={selected.has(row.term)} disabled={!selected.has(row.term) && selected.size >= 30} onChange={event => setSelected(current => { const next = new Set(current); if (event.target.checked) next.add(row.term); else next.delete(row.term); return next })} /></td>
        <td className="break-all px-3 py-2">{row.term}</td><td className="break-all px-3 py-2">{row.category}</td></tr>)}</tbody></table>
    {!filtered.length && <p className="text-sm text-muted-foreground">没有匹配的词项，请调整搜索或分类。</p>}
    <div className="flex gap-4 text-sm"><button className="rounded-lg border border-border px-3 py-2 hover:border-primary disabled:opacity-40" disabled={page === 0} onClick={() => setPage(page - 1)}>上一页</button><button className="rounded-lg border border-border px-3 py-2 hover:border-primary disabled:opacity-40" disabled={(page + 1) * PAGE_SIZE >= filtered.length} onClick={() => setPage(page + 1)}>下一页</button></div>
    </> : <p className="text-sm text-muted-foreground">导入词库后，即可选择关键词生成选题。</p>}
  </section>
}
