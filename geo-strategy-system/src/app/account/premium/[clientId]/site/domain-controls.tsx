"use client"
import { ModuleIcon } from "@/components/ui/module-icon"
import { useState } from "react"
import type { SiteDomain } from "@/lib/premium-site/domains"

export function DomainControls({ domain, target, run, busy, canEdit = true }: {
  domain: SiteDomain | null
  target: string | null
  run: (input: Record<string, unknown>) => Promise<boolean>
  busy: boolean
  canEdit?: boolean
}) {
  const [hostname, setHostname] = useState(domain?.hostname || "")
  const button = "rounded-lg border border-border bg-white px-3 py-2 text-sm hover:border-primary hover:text-primary disabled:opacity-50"
  return <section className="geo-panel space-y-4 p-5" aria-label="自有域名">
    <div>
      <h2 className="flex items-center gap-2 font-semibold"><ModuleIcon module="site" className="h-5 w-5 shrink-0" />自有域名</h2>
      <p className="mt-2 text-sm leading-6 text-slate-600">每个网站可绑定一个客户自有域名，例如 www.example.com。绑定、验证和解绑均不扣点数。</p>
    </div>
    <form className="flex flex-wrap items-end gap-3" onSubmit={event => {
      event.preventDefault()
      if (!canEdit) return
      void run({ action: "domainBind", hostname, bindingId: domain?.id || null })
    }}>
      <label className="min-w-0 flex-1 text-sm font-medium">客户域名
        <input value={hostname} onChange={event => setHostname(event.target.value)} disabled={!canEdit || busy} required maxLength={253}
          placeholder="www.example.com" autoCapitalize="none" spellCheck={false}
          className="geo-control mt-1 block px-3 py-2 font-normal" />
      </label>
      <button disabled={!canEdit || busy} className={button}>保存域名</button>
    </form>
    {domain && <>
      <p className="text-sm" role="status">{domain.verifiedAt
        ? "DNS 所有权已验证。请保留 TXT 记录，并由服务方完成 HTTPS 接入后访问。"
        : domain.checkedAt ? "验证未通过，域名访问已停用。请检查 TXT 记录，等待 DNS 生效后重试。"
          : "等待 DNS 验证；验证前该域名不展示官网。"}</p>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">需要添加的 DNS 记录</caption>
          <thead className="geo-table-head"><tr className="border-b"><th className="p-2">类型</th><th className="p-2">记录名称</th><th className="p-2">记录值</th></tr></thead>
          <tbody>
            <tr className="border-b"><td className="p-2">TXT</td><td className="p-2"><code>{"_geo-verify." + domain.hostname}</code></td><td className="break-all p-2"><code>{"shitu-geo=" + domain.token}</code></td></tr>
            {target && <tr><td className="p-2">CNAME</td><td className="p-2"><code>{domain.hostname}</code></td><td className="p-2"><code>{target}</code></td></tr>}
          </tbody>
        </table>
      </div>
      <p className="text-xs leading-6 text-slate-600">
        {target ? "子域名按上表解析；根域名请向服务方获取 A/AAAA 或 ALIAS 记录。" : "解析目标由服务方提供；可先完成 TXT 所有权验证。"}
        DNS 服务商若自动补齐主域名，仅填写记录名称的前缀。更换域名会立即停用旧绑定，并重新验证。
      </p>
      <div className="flex flex-wrap gap-3">
        <button disabled={!canEdit || busy} className={button} onClick={() => void run({ action: "domainVerify", bindingId: domain.id })}>
          {domain.verifiedAt ? "重新验证 DNS" : "验证 DNS"}
        </button>
        <button disabled={!canEdit || busy} className={button} onClick={() => void run({ action: "domainRemove", bindingId: domain.id })}>解绑域名</button>
        {domain.verifiedAt && <a className="p-2 text-sm text-blue-700 underline" href={"https://" + domain.hostname} target="_blank" rel="noreferrer">打开自有域名 ↗</a>}
      </div>
      <p className="text-xs leading-6 text-slate-600">当前按需重新验证 DNS，不自动轮询。转让域名前请先解绑；重新验证失败或解绑会立即停止域名访问。公开设置关闭或订阅到期时也会停止访问。</p>
    </>}
  </section>
}
