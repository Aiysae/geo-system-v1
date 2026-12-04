"use client"

import { MediaMark } from "./media-mark"
import { useMemo, useState, useSyncExternalStore } from "react"
import { ArrowDownAZ, ArrowRight, Check, ChevronLeft, ChevronRight, Clock3, Download, Heart, Link2, Search, ShoppingCart, SlidersHorizontal, X } from "lucide-react"
import { linkPolicies, turnarounds, stationTypes, type MediaChannel } from "@/lib/premium-media/types"

const control = "geo-control px-3 py-2 text-sm"
const secondary = "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 hover:border-blue-300 hover:text-blue-700 disabled:opacity-40"
const pageSize = 20
const subscribeFavorites = (listener: () => void) => {
  window.addEventListener("storage", listener)
  window.addEventListener("media-favorites-changed", listener)
  return () => { window.removeEventListener("storage", listener); window.removeEventListener("media-favorites-changed", listener) }
}
function csvCell(value: string) {
  const safe = /^[\s]*[=+\-@\t\r]/.test(value) ? "'" + value : value
  return '"' + safe.replace(/"/g, '""') + '"'
}

export function MediaCatalog({ channels, selected, onSelect, max, storageKey, onReview, emptyMessage }: {
  channels: MediaChannel[]; selected: string[]; onSelect: (ids: string[]) => void; max: number; storageKey: string; onReview?: () => void; emptyMessage?: string
}) {
  const [search, setSearch] = useState("")
  const [category, setCategory] = useState("")
  const [station, setStation] = useState("")
  const [region, setRegion] = useState("")
  const [link, setLink] = useState("")
  const [speed, setSpeed] = useState("")
  const [weekend, setWeekend] = useState("")
  const [onlyFavorites, setOnlyFavorites] = useState(false)
  const [sort, setSort] = useState("name")
  const [page, setPage] = useState(1)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [storageMessage, setStorageMessage] = useState("")
  const favoritesRaw = useSyncExternalStore(subscribeFavorites, () => {
    try { return window.localStorage.getItem(storageKey) || "[]" } catch { return "[]" }
  }, () => "[]")
  const favorites = useMemo<string[]>(() => {
    try { const ids: unknown = JSON.parse(favoritesRaw); return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string").slice(0, 2000) : [] } catch { return [] }
  }, [favoritesRaw])
  const categories = [...new Set(channels.flatMap(channel => channel.category ? [channel.category] : []))].sort((a, b) => a.localeCompare(b, "zh-CN"))
  const regions = [...new Set(channels.flatMap(channel => channel.region ? [channel.region] : []))].sort((a, b) => a.localeCompare(b, "zh-CN"))
  const needle = search.trim().toLowerCase()
  const filtered = channels.filter(channel =>
    (channel.name + " " + channel.hostname).toLowerCase().includes(needle)
    && (!category || channel.category === category) && (!station || channel.station === station)
    && (!region || channel.region === region) && (!link || (channel.linkPolicy || "unknown") === link)
    && (!speed || (channel.turnaround || "unknown") === speed)
    && (!weekend || (weekend === "yes" ? channel.weekend === true : weekend === "no" ? channel.weekend === false : channel.weekend == null))
    && (!onlyFavorites || favorites.includes(channel.id)))
    .sort((a, b) => (sort === "name-desc" ? -1 : 1) * a.name.localeCompare(b.name, "zh-CN") || a.id.localeCompare(b.id))
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const currentPage = Math.min(page, pages)
  const visible = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize)
  const selectedChannels = channels.filter(channel => selected.includes(channel.id))
  const allVisibleSelected = visible.length > 0 && visible.every(channel => selected.includes(channel.id))
  const filteredActive = !!(search || category || station || region || link || speed || weekend || onlyFavorites)

  function resetFilters() {
    setSearch(""); setCategory(""); setStation(""); setRegion(""); setLink(""); setSpeed(""); setWeekend(""); setOnlyFavorites(false); setPage(1)
  }
  function toggle(id: string) {
    if (selected.includes(id)) onSelect(selected.filter(value => value !== id))
    else if (selected.length < max) onSelect([...selected, id])
  }
  function toggleVisible() {
    onSelect(allVisibleSelected ? selected.filter(id => !visible.some(channel => channel.id === id))
      : [...new Set([...selected, ...visible.map(channel => channel.id)])].slice(0, max))
  }
  function favorite(id: string) {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(favorites.includes(id) ? favorites.filter(value => value !== id) : [...favorites, id].slice(-2000)))
      window.dispatchEvent(new Event("media-favorites-changed")); setStorageMessage("")
    } catch { setStorageMessage("当前浏览器未能保存收藏，请检查浏览器存储设置。") }
  }
  function exportChannels() {
    const rows = [["媒体名称", "域名", "频道类型", "地区", "合作分站", "链接要求", "参考出稿时间", "周末可发", "投稿要求", "合同额度（条/栏目）"],
      ...filtered.map(channel => [channel.name, channel.hostname, channel.category || "未登记", channel.region || "未登记",
        channel.station ? stationTypes[channel.station] : "普通栏目", linkPolicies[channel.linkPolicy || "unknown"], turnarounds[channel.turnaround || "unknown"],
        channel.weekend == null ? "待确认" : channel.weekend ? "可发" : "不支持", channel.notes || "未登记", "1"])]
    const url = URL.createObjectURL(new Blob(["\uFEFF" + rows.map(row => row.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }))
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = "势途媒体目录.csv"; anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  function favoriteButton(channel: MediaChannel) {
    const saved = favorites.includes(channel.id)
    return <button type="button" aria-label={`${saved ? "取消收藏" : "收藏"}${channel.name}`} aria-pressed={saved} onClick={() => favorite(channel.id)}
      className={`inline-flex size-9 shrink-0 items-center justify-center rounded-lg border transition-colors ${saved ? "border-rose-200 bg-rose-50 text-rose-600" : "border-slate-200 text-slate-400 hover:text-rose-600"}`}>
      <Heart className="size-4" fill={saved ? "currentColor" : "none"} aria-hidden="true" /></button>
  }
  function selectButton(channel: MediaChannel) {
    const checked = selected.includes(channel.id)
    return <button type="button" aria-label={`${checked ? "移除" : "选择"}${channel.name}`} disabled={!checked && selected.length >= max} onClick={() => toggle(channel.id)}
      className={`inline-flex min-h-9 items-center justify-center gap-1 rounded-lg border px-2.5 text-xs font-semibold disabled:opacity-40 ${checked ? "border-blue-200 bg-blue-50 text-blue-700" : "border-slate-200 text-slate-600 hover:border-blue-300 hover:text-blue-700"}`}>
      {checked ? <Check className="size-3.5" aria-hidden="true" /> : <ShoppingCart className="size-3.5" aria-hidden="true" />}{checked ? "已选" : "选用"}</button>
  }
  function nameBlock(channel: MediaChannel) {
    return <div className="flex min-w-0 items-start gap-2.5">
      <MediaMark channel={channel} />
      <div className="min-w-0"><span className="block font-semibold text-slate-800 [overflow-wrap:anywhere]">{channel.name}{channel.isGeo && <span className="ml-1.5 inline-block rounded bg-blue-50 px-1 py-0.5 align-middle text-[10px] font-medium text-blue-700">GEO</span>}</span>
        <span className="mt-0.5 block text-[11px] text-slate-400 [overflow-wrap:anywhere]">{channel.hostname}</span></div>
    </div>
  }
  return <fieldset className="min-w-0" aria-label="目标栏目">
    <legend className="sr-only">目标栏目</legend>
    {channels.length > 0 && <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-0 flex-1 basis-60"><Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-slate-400" aria-hidden="true" />
          <input aria-label="筛选栏目" type="search" value={search} placeholder="输入媒体名称或域名查找" className={`${control} pl-9`} onChange={event => { setSearch(event.target.value); setPage(1) }} /></div>
        <button type="button" aria-pressed={onlyFavorites} onClick={() => { setOnlyFavorites(!onlyFavorites); setPage(1) }} className={`${secondary} ${onlyFavorites ? "border-rose-200 bg-rose-50 text-rose-600" : ""}`}><Heart className="size-3.5" aria-hidden="true" />我的收藏</button>

      </div>
      <div className="flex items-start gap-3 text-xs"><span className="shrink-0 py-1.5 font-medium text-slate-500">频道类型</span><div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
        {["", ...categories].map(value => <button key={value} type="button" aria-pressed={category === value} onClick={() => { setCategory(value); setPage(1) }}
          className={`max-w-full rounded-md px-2.5 py-1.5 text-left [overflow-wrap:anywhere] ${category === value ? "bg-blue-600 font-semibold text-white" : "bg-slate-50 text-slate-600 hover:bg-slate-100"}`}>{value || "不限"}</button>)}
        {!categories.length && <span className="py-1.5 text-slate-400">频道类型待运营补充</span>}
      </div></div>
      <details className="border-t border-slate-100 pt-3"><summary className="flex w-fit cursor-pointer items-center gap-2 text-sm text-slate-600"><SlidersHorizontal className="size-4" aria-hidden="true" />更多筛选与导出</summary>
        <div className="mt-3 grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-5">
          <select aria-label="按合作分站筛选" className={control} value={station} onChange={event => { setStation(event.target.value); setPage(1) }}><option value="">全部分站</option>{Object.entries(stationTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          <select aria-label="按地区筛选" className={control} value={region} onChange={event => { setRegion(event.target.value); setPage(1) }}><option value="">全部地区</option>{regions.map(value => <option key={value}>{value}</option>)}</select>
          <select aria-label="按链接要求筛选" className={control} value={link} onChange={event => { setLink(event.target.value); setPage(1) }}><option value="">链接要求</option>{Object.entries(linkPolicies).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          <select aria-label="按出稿时间筛选" className={control} value={speed} onChange={event => { setSpeed(event.target.value); setPage(1) }}><option value="">出稿时间</option>{Object.entries(turnarounds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          <select aria-label="按周末可发筛选" className={control} value={weekend} onChange={event => { setWeekend(event.target.value); setPage(1) }}><option value="">周末可发</option><option value="yes">可发</option><option value="no">不支持</option><option value="unknown">待确认</option></select>
        </div><button type="button" disabled={!filtered.length} onClick={exportChannels} className="mt-3 text-sm text-blue-700 disabled:opacity-40"><Download className="mr-1 inline size-3.5" aria-hidden="true" />导出当前结果</button></details>
      {filteredActive && <div className="flex items-center justify-between text-xs"><span className="text-slate-500">匹配 {filtered.length} 个栏目，筛选不会清空已选栏目。</span><button type="button" onClick={resetFilters} className="text-blue-700 hover:underline">重置筛选</button></div>}
    </div>}
    {channels.length > 0 && <div className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs">
      <span className="text-slate-500">共 <strong className="font-semibold text-slate-800">{filtered.length}</strong> 个栏目 · 每个栏目使用 1 条合同额度</span>
      <label className="inline-flex items-center gap-1.5 text-slate-500"><ArrowDownAZ className="size-3.5" aria-hidden="true" /><select aria-label="媒体排序" value={sort} className="bg-transparent py-1 outline-offset-2" onChange={event => { setSort(event.target.value); setPage(1) }}><option value="name">名称 A—Z</option><option value="name-desc">名称 Z—A</option></select></label>
    </div>}
    {visible.length ? <>
      <div className="hidden max-h-[520px] overflow-auto rounded-lg border border-slate-200 md:block">
        <table className="w-full min-w-[780px] table-fixed text-left text-xs"><caption className="sr-only">可选媒体目录</caption>
          <thead className="sticky top-0 z-10 bg-slate-50 text-slate-500"><tr>
            <th className="w-9 p-3"><input type="checkbox" aria-label="选择当前页栏目" checked={allVisibleSelected} disabled={!allVisibleSelected && selected.length >= max} onChange={toggleVisible} /></th>
            <th className="w-[24%] px-3 py-3 font-medium">媒体名称</th><th className="w-[17%] px-2 py-3 font-medium">频道 / 地区</th><th className="w-[16%] px-2 py-3 font-medium">发布条件</th><th className="w-[9%] px-2 py-3 font-medium">额度</th><th className="w-[13%] px-2 py-3 font-medium">投稿要求</th><th className="w-28 px-2 py-3 font-medium">操作</th>
          </tr></thead><tbody>{visible.map(channel => <tr key={channel.id} className={`border-t border-slate-100 ${selected.includes(channel.id) ? "bg-blue-50/50" : "hover:bg-slate-50/70"}`}>
            <td className="p-3"><input type="checkbox" aria-label={channel.name} checked={selected.includes(channel.id)} disabled={!selected.includes(channel.id) && selected.length >= max} onChange={() => toggle(channel.id)} /></td>
            <td className="px-3 py-4">{nameBlock(channel)}</td>
            <td className="px-2 py-4 [overflow-wrap:anywhere]"><span className="text-slate-700">{channel.category || "类型未登记"}</span><span className="mt-1 block text-slate-400">{channel.region || "地区未登记"}</span><span className="mt-1 block text-[11px] text-slate-400">{channel.station ? stationTypes[channel.station] : "普通栏目"}</span></td>
            <td className="space-y-1 px-2 py-4 text-slate-500"><p>{channel.linkPolicy && channel.linkPolicy !== "unknown" ? linkPolicies[channel.linkPolicy] : "链接要求待确认"}</p><p>{channel.turnaround && channel.turnaround !== "unknown" ? `${turnarounds[channel.turnaround]}出稿` : "时效待确认"}</p><p>{channel.weekend == null ? "周末待确认" : channel.weekend ? "周末可发" : "周末不发"}</p></td>
            <td className="px-2 py-4"><strong className="text-sm font-semibold text-blue-700">1 条</strong><span className="mt-1 block text-[11px] text-slate-400">合同内</span></td>
            <td className="px-2 py-4"><details><summary className="cursor-pointer text-blue-700">查看要求</summary><p className="mt-2 whitespace-pre-wrap break-words leading-5 text-slate-500">{channel.notes || "投稿要求尚未登记，请先联系运营确认。"}</p>{channel.sampleUrl && <a href={channel.sampleUrl} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-blue-700"><Link2 className="size-3.5" aria-hidden="true" />查看案例</a>}</details></td>
            <td className="px-2 py-4"><div className="flex flex-wrap gap-1.5">{selectButton(channel)}{favoriteButton(channel)}</div></td>
          </tr>)}</tbody></table>
      </div>
      <div className="space-y-2 md:hidden">{visible.map(channel => <div key={channel.id} className={`rounded-lg border p-3 ${selected.includes(channel.id) ? "border-blue-300 bg-blue-50/40" : "border-slate-200"}`}>
        <div className="flex items-start justify-between gap-2">{nameBlock(channel)}{favoriteButton(channel)}</div>
        <p className="mt-3 text-xs text-slate-500 [overflow-wrap:anywhere]">{channel.category || "类型未登记"} · {channel.region || "地区未登记"}{channel.station ? " · " + stationTypes[channel.station] : ""}</p>
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-500"><span className="inline-flex items-center gap-1"><Link2 className="size-3" aria-hidden="true" />{linkPolicies[channel.linkPolicy || "unknown"]}</span><span className="inline-flex items-center gap-1"><Clock3 className="size-3" aria-hidden="true" />{turnarounds[channel.turnaround || "unknown"]}</span><span>{channel.weekend == null ? "周末待确认" : channel.weekend ? "周末可发" : "周末不发"}</span></div>
        <div className="mt-3 flex items-center gap-3 text-xs"><strong className="mr-auto text-blue-700">1 条合同额度</strong><button type="button" className="text-slate-500" aria-expanded={expanded === channel.id} onClick={() => setExpanded(expanded === channel.id ? null : channel.id)}>投稿要求</button>{selectButton(channel)}</div>
        {expanded === channel.id && <p className="mt-3 whitespace-pre-wrap break-words border-t border-slate-200 pt-2 text-xs leading-5 text-slate-500">{channel.notes || "投稿要求尚未登记，请先联系运营确认。"}</p>}
      </div>)}</div>
      <div className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs text-slate-500"><button type="button" onClick={toggleVisible} disabled={!allVisibleSelected && selected.length >= max} className="text-blue-700 disabled:text-slate-400">{allVisibleSelected ? "取消本页选择" : "选取当前结果"}</button><div className="flex items-center gap-3"><span>每页 {pageSize} 条</span><button type="button" aria-label="上一页媒体" className={secondary} disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}><ChevronLeft className="size-3.5" /></button><span>{currentPage} / {pages}</span><button type="button" aria-label="下一页媒体" className={secondary} disabled={currentPage >= pages} onClick={() => setPage(currentPage + 1)}><ChevronRight className="size-3.5" /></button></div></div>
    </> : <div className="rounded-lg border border-dashed border-slate-200 py-10 text-center"><Search className="mx-auto mb-3 size-6 text-slate-300" aria-hidden="true" /><p className="text-sm text-slate-600">{channels.length ? "没有匹配的栏目，请调整筛选条件。" : emptyMessage || "暂无可选媒体，请联系运营登记渠道。"}</p>{filteredActive && <button type="button" className="mt-3 text-sm text-blue-700" onClick={resetFilters}>重置筛选</button>}</div>}
    {selected.length > 0 && <div className="sticky bottom-0 z-20 mt-1 rounded-lg border border-blue-200 bg-blue-50 p-3">
      <div className="flex flex-wrap items-center gap-3"><ShoppingCart className="size-4 text-blue-600" aria-hidden="true" /><p className="mr-auto text-sm text-slate-700" aria-live="polite">已选 <strong className="text-blue-700">{selected.length}</strong> / {max} 个栏目<span className="ml-2 text-xs text-slate-500">预占 {selected.length} 条 · 算力 0 分</span></p>
        {selected.length > 0 && <button type="button" className="text-xs text-slate-500 hover:text-blue-700" onClick={() => onSelect([])}>清空已选</button>}
        <button type="button" onClick={onReview} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700">核对稿件与下单<ArrowRight className="size-3.5" aria-hidden="true" /></button>
      </div>
      {selectedChannels.length > 0 && <div className="mt-2 flex max-h-24 flex-wrap gap-1.5 overflow-y-auto" aria-label="已选媒体">{selectedChannels.map(channel => <button key={channel.id} type="button" aria-label={`从已选移除${channel.name}`} onClick={() => toggle(channel.id)} className="inline-flex max-w-full items-center gap-1 rounded border border-blue-100 bg-white px-2 py-1 text-xs text-blue-700"><MediaMark channel={channel} compact /><span className="truncate">{channel.name}{channel.isGeo && <span className="ml-1.5 inline-block rounded bg-blue-50 px-1 py-0.5 align-middle text-[10px] font-medium text-blue-700">GEO</span>}</span><X className="size-3 shrink-0" aria-hidden="true" /></button>)}</div>}
      {max === 0 && <p className="mt-2 text-xs text-amber-700">该类别的可用额度为 0，请先查看额度记录或联系运营。</p>}
    </div>}
    {channels.length > 0 && <p className="mt-2 text-xs leading-5 text-slate-500">发布条件以媒体要求为准，见刊结果可在订单中查看。</p>}
    {storageMessage && <p role="status" className="mt-2 text-xs text-amber-700">{storageMessage}</p>}
  </fieldset>
}
