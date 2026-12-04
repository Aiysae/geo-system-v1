"use client"
import { ModuleIcon } from "@/components/ui/module-icon"
import Link from "next/link"
import { useEffect, useRef, useState, type FormEvent } from "react"
import { useRouter } from "next/navigation"
import type { getSiteWorkbench } from "@/lib/premium-site/store"
import { resolveSiteFeatures, type SiteArticle } from "@/lib/premium-site/types"
import { PremiumPublicManageForm } from "@/app/premium-public/manage-brand-form"
import { DomainControls } from "./domain-controls"
import { SiteBuilder } from "./site-builder"
import { buildWorkspaceResultUrl } from "@/lib/workspace-navigation"
import { SiteCollection } from "./site-collection"
import { HostingControls } from "./hosting-controls"

type Workbench = Awaited<ReturnType<typeof getSiteWorkbench>>
export type SiteHandoff = { id: string; title: string; article: string; updatedAt: string }
export type SiteTab = "editor" | "articles" | "leads" | "settings"
type Action = (input: Record<string, unknown>) => Promise<boolean>
const section = "geo-panel p-5"
const field = "geo-control mt-1 block px-3 py-2 font-normal"
const button =
  "rounded-lg border border-border bg-white px-3 py-2 text-sm font-medium hover:border-primary hover:text-primary disabled:opacity-50"
const primary = "rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
const states = {
  generating: "生成中",
  deferred: "待内容位",
  draft: "待审核",
  approved: "已批准",
  published: "已发布",
  withdrawn: "已撤回",
  failed: "未完成",
}
const stages = { new: "新线索", following: "跟进中", closed: "已结案" }

function CreateArticle({ view, run, busy, clientId, teamId, canGenerate, canUseArticleWorkspace, preferWorkspace, handoff, missingHandoff }: { view: Workbench; run: Action; busy: boolean; clientId: string; teamId?: string; canGenerate: boolean; canUseArticleWorkspace: boolean; preferWorkspace: boolean; handoff?: SiteHandoff; missingHandoff?: boolean }) {
  const [mode, setMode] = useState(canUseArticleWorkspace && (handoff || preferWorkspace || view.outputs.length) ? "import" : "original")
  const [selectedOutput, setSelectedOutput] = useState(handoff?.id || "")
  const outputs = handoff && !view.outputs.some(output => output.id === handoff.id) ? [{ id: handoff.id, title: handoff.title, at: handoff.updatedAt }, ...view.outputs] : view.outputs
  const key = useRef<{ fingerprint: string; id: string } | null>(null)
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if ((mode === "generate" && !canGenerate) || (mode === "import" && !canUseArticleWorkspace)) return
    const form = e.currentTarget,
      payload = { action: mode, ...Object.fromEntries(new FormData(form)) }
    const fingerprint = JSON.stringify(payload)
    if (key.current?.fingerprint !== fingerprint) key.current = { fingerprint, id: crypto.randomUUID() }
    if (await run({ ...payload, requestId: key.current.id })) {
      key.current = null
      form.reset()
      setSelectedOutput("")
    }
  }
  return (
    <section className={section}>
      <h2 className="geo-panel-title flex items-center gap-2"><ModuleIcon module="article" className="h-5 w-5 shrink-0" />添加官网稿件</h2>
      <p className="mt-2 text-sm leading-6 text-muted-foreground">复用本品牌已生成稿件，保存后在下方稿库审核当前版本，再发布或排期。</p>
      {handoff && selectedOutput === handoff.id && <div className="mt-4 space-y-2 text-sm"><p className="text-emerald-800">已带入当前保存稿《{handoff.title}》，添加后仍需核稿。</p><details open><summary className="cursor-pointer font-medium">核对带入正文</summary><div className="mt-2 max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-muted/40 p-4 leading-6">{handoff.article}</div></details></div>}
      {missingHandoff && <p role="alert" className="mt-3 text-sm text-amber-800">带入稿件已失效或不属于当前品牌，请回文章页重新保存后交接。</p>}
      <form className="mt-3 grid gap-3 text-sm" onSubmit={submit}>
        <label>
          稿件来源
          <select aria-label="稿件来源" className={field} value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="import" disabled={!canUseArticleWorkspace}>导入本品牌工作台成稿 · 0 分</option>
            <option value="original">使用已有原稿 · 0 分</option>
            <option value="generate" disabled={!canGenerate}>AI 生成标准稿 · 每篇 5 分</option>
          </select>
        </label>
        {mode === "generate" ? (
          <label>
            选题
            <input
              className={field}
              name="topic"
              required
              maxLength={180}
              placeholder="输入本品牌官网需要讲清楚的问题"
            />
          </label>
        ) : mode === "original" ? (
          <>
            <label>
              文章标题
              <input className={field} name="title" required maxLength={160} />
            </label>
            <label>
              完整正文
              <textarea className={field} name="body" required rows={5} maxLength={50000} />
            </label>
          </>
        ) : (
          <>
            <label>
              工作台成稿
              <select aria-label="工作台成稿" name="outputId" className={field} required value={selectedOutput} onChange={event => setSelectedOutput(event.target.value)}>
                <option value="">选择最近完成的稿件</option>
                {outputs.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.title} · {new Date(o.at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}
                  </option>
                ))}
              </select>
            </label>
            {!outputs.length && <p className="text-sm text-muted-foreground">本品牌暂无已保存成稿。<Link className="text-primary hover:underline" href={buildWorkspaceResultUrl({ clientId, teamId, module: "article" })}>前往文章生成</Link>，完成后可在这里导入。</p>}
            <label>
              官网标题（选填）
              <input name="title" className={field} maxLength={160} />
            </label>
          </>
        )}
        {mode === "generate" && <p className="text-xs text-muted-foreground">扣本品牌高级版积分；成功后结算，失败退回预留积分。</p>}
        <button className={primary + " justify-self-start"} disabled={busy || !view.config.enabled || (mode === "import" && (!selectedOutput || !canUseArticleWorkspace)) || (mode === "generate" && !canGenerate)}>
          {mode === "generate" ? "生成草稿 · 5 积分" : "加入官网稿库待审核"}
        </button>
      </form>
    </section>
  )
}
function ArticleRow({
  article: a,
  siteId,
  busy,
  run,
  canEdit,
}: {
  article: SiteArticle
  siteId: string | null
  busy: boolean
  run: Action
  canEdit: boolean
}) {
  const editable = canEdit && ["draft", "approved", "withdrawn"].includes(a.status)
  const send = (action: string, extra = {}) => run({ action, articleId: a.id, version: a.version, ...extra })
  return (
    <details className="border-t border-slate-200 py-3 text-sm">
      <summary className="cursor-pointer break-words">
        <strong>{a.title}</strong> · {states[a.status]} · v{a.version}
        {a.scheduledOn && " · 排期 " + a.scheduledOn}
      </summary>
      {a.issue && <p className="mt-2 text-amber-800">{a.issue}</p>}
      {editable ? (
        <form
          className="mt-3 grid gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            void send("edit", Object.fromEntries(new FormData(e.currentTarget)))
          }}
        >
          <label>
            审核标题
            <input name="title" className={field} defaultValue={a.title} required maxLength={160} />
          </label>
          <label>
            审核正文
            <textarea
              name="body"
              className={field}
              defaultValue={a.body}
              required
              maxLength={50000}
              rows={7}
            />
          </label>
          <button className={button + " justify-self-start"} disabled={busy}>
            保存新版本并重新审核
          </button>
        </form>
      ) : (
        a.body && <p className="my-3 whitespace-pre-wrap break-words">{a.body}</p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {canEdit && ["draft", "withdrawn"].includes(a.status) && (
          <button className={primary} disabled={busy} onClick={() => void send("approve")}>
            批准当前版本 v{a.version}
          </button>
        )}
        {canEdit && a.status === "approved" && (
          <>
            <button className={primary} disabled={busy} onClick={() => void send("publish")}>
              发布到官网 · 0 分
            </button>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                void send("schedule", { date: new FormData(e.currentTarget).get("date") })
              }}
            >
              <input aria-label="发布日期（北京时间）" className={button} type="date" name="date" required />
              <button disabled={busy} className={button}>
                按日排发
              </button>
            </form>
          </>
        )}
        {canEdit && ["approved", "published"].includes(a.status) && (
          <button className={button} disabled={busy} onClick={() => void send("withdraw")}>
            撤回授权与排期
          </button>
        )}
        {a.status === "published" && (
          <a
            className={button}
            href={"/premium-public/" + siteId + "/articles/" + a.id}
            target="_blank"
            rel="noreferrer"
          >
            查看公开文章
          </a>
        )}
      </div>
    </details>
  )
}
export function SiteControls({ userId, clientId, teamId, siteId, canEdit = true, canGenerate = true, canUseArticleWorkspace = true, data, articlePage, leadPage, preferWorkspace = false, tab = "editor", handoff, missingHandoff = false }: {
  userId: string
  clientId: string
  teamId?: string
  siteId?: string
  canEdit?: boolean
  canGenerate?: boolean
  canUseArticleWorkspace?: boolean
  data: Workbench
  articlePage: number
  leadPage: number
  preferWorkspace?: boolean
  tab?: SiteTab
  handoff?: SiteHandoff
  missingHandoff?: boolean
}) {
  const router = useRouter(), lock = useRef(false)
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(""), [error, setError] = useState("")
  const { config, metrics } = data
  const newsAdmin = resolveSiteFeatures(data.layout).newsAdmin
  const base = "/account/premium/" + encodeURIComponent(clientId) + "/site"
  const scopeQuery = { ...(teamId ? { teamId } : {}), ...(siteId ? { siteId } : {}) }
  const tabHref = (target: SiteTab) => base + "?" + new URLSearchParams({ ...scopeQuery, tab: target, ...(handoff ? { source: "workspace", output: handoff.id } : {}) })
  useEffect(() => {
    const syncHash = () => {
      const legacy: Record<string, SiteTab> = { "#leads": "leads", "#articles": "articles", "#site-builder": "editor", "#settings": "settings", "#domain": "settings" }
      const target = legacy[window.location.hash]
      if (target && target !== tab && (canEdit || target === "editor" || target === "articles")) {
        router.replace(base + "?" + new URLSearchParams({ ...(teamId ? { teamId } : {}), ...(siteId ? { siteId } : {}), tab: target }), { scroll: false })
      }
    }
    syncHash(); window.addEventListener("hashchange", syncHash)
    return () => window.removeEventListener("hashchange", syncHash)
  }, [base, router, tab, teamId, siteId, canEdit])
  const run: Action = async input => {
    if (!canEdit || (input.action === "generate" && !canGenerate) || (input.action === "import" && !canUseArticleWorkspace) || lock.current) return false
    lock.current = true; setBusy(true); setError(""); setNotice("")
    try {
      const query = new URLSearchParams(scopeQuery).toString()
      const result = await fetch("/api/account/premium/" + encodeURIComponent(clientId) + "/site" + (query ? "?" + query : ""), {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
      })
      const out = await result.json()
      if (!result.ok) throw new Error(out.error || "操作失败。")
      setNotice(input.action === "domainBind" ? "域名已保存，请按下方记录配置 DNS。"
        : input.action === "domainVerify" ? (out.domain?.verifiedAt ? "DNS 所有权验证通过。" : "DNS 验证未通过，请检查记录后重试。")
          : input.action === "domainRemove" ? "域名已解绑，访问已停止。"
            : input.action === "import" || input.action === "original" ? "稿件已加入下方稿库，请核对正文后审核发布。" : "操作已记录，请查看当前稿件或线索状态。")
      if (input.action === "import" && handoff) router.replace(base + "?" + new URLSearchParams({ ...scopeQuery, tab: "articles" }), { scroll: false })
      router.refresh(); return true
    } catch (cause) { setError(cause instanceof Error ? cause.message : "操作失败。"); return false }
    finally { lock.current = false; setBusy(false); window.dispatchEvent(new Event("credits:refresh")) }
  }
  const paging = (part: "articlePage" | "leadPage", page: number, full: boolean) => <nav aria-label={part === "leadPage" ? "线索分页" : "稿件分页"} className="mt-3 flex gap-3 text-sm text-primary">
    {page > 1 && <Link href={base + "?" + new URLSearchParams({ ...scopeQuery, ...(handoff ? { source: "workspace", output: handoff.id } : {}), tab, articlePage: String(articlePage), leadPage: String(leadPage), [part]: String(page - 1) })}>上一页</Link>}
    {full && <Link href={base + "?" + new URLSearchParams({ ...scopeQuery, ...(handoff ? { source: "workspace", output: handoff.id } : {}), tab, articlePage: String(articlePage), leadPage: String(leadPage), [part]: String(page + 1) })}>下一页</Link>}
  </nav>
  return <div className="space-y-5">
    <SiteCollection clientId={clientId} teamId={teamId} siteId={siteId} canEdit={canEdit} />
    <nav aria-label="官网管理" className="flex flex-wrap gap-x-5 gap-y-1 border-b border-border">
      {([['editor', '生成与编辑'], ['articles', '网站内容'], ['leads', '客户线索'], ['settings', '设置']] as const).filter(([key]) => canEdit || key === "editor" || key === "articles").map(([key, label]) => <Link key={key} href={tabHref(key)} aria-current={tab === key ? "page" : undefined} className={"border-b-2 px-1 py-3 text-sm font-medium " + (tab === key ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground")}>{label}</Link>)}
    </nav>
    {(error || notice || busy) && <div className={"rounded-lg p-3 text-sm " + (error ? "bg-rose-50 text-rose-800" : "bg-secondary text-secondary-foreground")} role={error ? "alert" : "status"}>{error || (busy ? "正在处理…" : notice)}</div>}
    {!canEdit && <p className="rounded-lg bg-secondary p-3 text-sm text-muted-foreground">当前为只读访问，可查看官网与草稿预览。保存、公开授权和发布需要客户资料编辑权限及有效团队服务。</p>}
    {canEdit && !canGenerate && <p className="rounded-lg bg-secondary p-3 text-sm text-muted-foreground">可手动编辑、保存和发布。AI 生成官网或文章还需要团队文章执行权限。</p>}
    {tab === "editor" && <SiteBuilder userId={userId} clientId={clientId} teamId={teamId} siteId={siteId} canEdit={canEdit} canGenerate={canGenerate} articles={data.articles.filter(article => article.status === "published")} />}
    {tab === "articles" && <>
      {!newsAdmin && <p className="rounded-lg bg-secondary p-4 text-sm leading-6 text-muted-foreground">新闻管理后台尚未开启。可在<Link href={tabHref("editor")} className="mx-1 text-primary underline">生成与编辑</Link>勾选资讯中心和新闻管理后台，预览并确认发布后使用。已有稿件仍保留。</p>}
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <p className="text-muted-foreground">今日生成 {metrics.generated}/5 篇{metrics.generationReserved > 0 ? ` · 生成中 ${metrics.generationReserved} 篇` : ""} · 首次发布 {metrics.published}/5 篇<span className="ml-2 text-xs">北京时间 {metrics.businessDate}</span></p>
        {canUseArticleWorkspace && <Link href={buildWorkspaceResultUrl({ clientId, teamId, module: "article" })} className="text-primary hover:underline">写新文章</Link>}
      </div>
      {!config.enabled && <p className="text-sm text-amber-800">先在<Link href={tabHref("editor")} className="mx-1 underline">网站编辑</Link>预览并确认发布官网，再添加稿件。</p>}
      {canEdit && newsAdmin && <CreateArticle key={handoff?.id || "create"} view={data} run={run} busy={busy} clientId={clientId} teamId={teamId} canGenerate={canGenerate} canUseArticleWorkspace={canUseArticleWorkspace} preferWorkspace={preferWorkspace} handoff={handoff} missingHandoff={missingHandoff} />}
      <section className={section} id="articles">
        <h2 className="mb-2 font-semibold">官网稿库</h2><p className="mb-3 text-xs leading-5 text-muted-foreground">保存原稿与发布免费。审核当前版本后发布；当日额度已满时可排期。</p>
        {data.articles.map(article => <ArticleRow key={article.id + ":" + article.version + ":" + article.status} article={article} siteId={config.siteId} run={run} busy={busy} canEdit={canEdit && newsAdmin} />)}
        {!data.articles.length && <p className="text-sm text-muted-foreground">暂无官网稿件。从上方添加已保存的文章，核稿后再发布。</p>}
        {paging("articlePage", articlePage, data.articles.length === 20)}
      </section>
    </>}
    {canEdit && tab === "leads" && <section className={section} id="leads">
      <h2 className="font-semibold">客户线索</h2>
      <p className="my-3 text-sm text-muted-foreground">官网和名片共 {metrics.visitors} 个访客会话，{metrics.inquiries} 个发起咨询，{metrics.leads} 个主动留资。</p>
      {data.leads.map(lead => <div key={lead.id} className="grid gap-3 border-t border-border py-4 text-sm sm:grid-cols-[1fr_auto]">
        <div><p className="break-words font-semibold">{lead.contact}</p><p className="mt-1 whitespace-pre-wrap break-words">{lead.message}</p><p className="mt-2 break-all text-xs text-muted-foreground">{lead.source === "site" ? "官网" : "员工名片"} · {lead.entry}{lead.inquiry ? " · 已咨询" : ""}{lead.material ? " · 已查看资料" : ""} · {new Date(lead.createdAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}</p></div>
        <label>跟进阶段<select className={field} value={lead.stage} disabled={busy} onChange={event => void run({ action: "leadStage", id: lead.id, stage: event.target.value })}>{Object.entries(stages).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      </div>)}
      {!data.leads.length && <p className="py-5 text-sm text-muted-foreground">还没有客户留资。访客通过官网或员工名片提交联系方式后，可在这里跟进。</p>}
      {paging("leadPage", leadPage, data.leads.length === 20)}
    </section>}
    {canEdit && tab === "settings" && <>
      <PremiumPublicManageForm clientId={clientId} teamId={teamId} siteId={siteId} canEdit={canEdit} />
      <SiteBuilder key={config.revision} userId={userId} clientId={clientId} teamId={teamId} siteId={siteId} canEdit={canEdit} canGenerate={canGenerate} articles={[]} settingsOnly />
      {config.siteId && <HostingControls clientId={clientId} teamId={teamId} siteId={siteId} canEdit={canEdit} />}
      {config.siteId ? <DomainControls key={(data.domain?.id || "empty") + (data.domain?.checkedAt || "")} domain={data.domain} target={data.domainDnsTarget} run={run} busy={busy} canEdit={canEdit} /> : <p className="text-sm text-muted-foreground">先保存企业公开设置，再绑定自有域名。</p>}
      <div className="flex flex-wrap gap-4 text-sm text-primary"><Link href={buildWorkspaceResultUrl({ clientId, teamId, module: "diagnosis" })}>网站 AI 诊断</Link>{!teamId && <Link href={"/account/premium?brand=" + encodeURIComponent(clientId) + "#usage"}>积分明细</Link>}{config.enabled && <a href={"/premium-public/" + config.siteId} target="_blank" rel="noreferrer">查看已发布官网</a>}</div>
    </>}
  </div>
}
