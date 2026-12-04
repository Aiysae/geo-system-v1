import Link from "next/link"
import { redirect } from "next/navigation"
import { Crown, Inbox, ReceiptText, ShieldCheck, Sparkles, UsersRound } from "lucide-react"
import { isAdminUser } from "@/lib/admin"
import { getCurrentUser, listPasswordResetRequests, listUsers } from "@/lib/auth"
import { getCredits } from "@/lib/credits"
import { getClientAccountLink } from "@/lib/client-accounts"
import {
  getMembershipWithPaymentRepair,
  membershipTierLabel,
} from "@/lib/membership"
import { hasUnlimitedCreditAccess } from "@/lib/with-credits"
import SiteFooter from "@/components/site-footer"
import { CreditsAdjustForm } from "./credits-adjust-form"
import { UserStatusForm } from "./user-status-form"
import { AdminHeader } from "@/components/admin/admin-header"
import { AdminInternalDataNotice } from "@/components/admin/internal-data-notice"
import { getAdminInternalDataset } from "@/lib/admin-internal-dataset"

export const dynamic = "force-dynamic"
export const revalidate = 0

export default async function AdminPage() {
  const currentUser = await getCurrentUser()
  if (!currentUser) redirect("/sign-in?redirect_url=/admin")

  if (!isAdminUser(currentUser)) {
    return (
      <div className="min-h-screen flex items-center justify-center geo-saturated-bg px-4">
        <div className="w-full max-w-md rounded-2xl bg-white shadow-xl ring-1 ring-slate-200 p-8 text-center">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-rose-50 ring-1 ring-rose-200 flex items-center justify-center mb-5">
            <ShieldCheck className="h-7 w-7 text-rose-500" />
          </div>
          <h1 className="geo-display-title text-lg font-bold text-slate-900">无权限访问</h1>
          <p className="text-sm text-slate-500 mt-2 leading-relaxed">
            当前账号没有管理员权限，请使用管理员账号登录。
          </p>
        </div>
      </div>
    )
  }

  const [users, passwordResetRequests] = await Promise.all([
    listUsers(),
    listPasswordResetRequests(120),
  ])
  const realRows = await Promise.all(
    users.map(async user => {
      const [credits, membership, clientLink] = await Promise.all([
        getCredits(user.id),
        getMembershipWithPaymentRepair(user.id),
        getClientAccountLink(user.id),
      ])
      return {
        user,
        credits,
        membership,
        clientLink,
        unlimited: hasUnlimitedCreditAccess(user),
        internal: false,
      }
    })
  )
  const internalDataset = getAdminInternalDataset()
  const internalRows = internalDataset.users.map(record => ({
    user: record.user,
    credits: record.credits,
    membership: record.membership,
    clientLink: null,
    unlimited: false,
    internal: true,
  }))
  const rows = [...realRows, ...internalRows]
    .sort((left, right) => Date.parse(right.user.createdAt) - Date.parse(left.user.createdAt))
  const totalCredits = rows.reduce((sum, row) => sum + (row.unlimited ? 0 : row.credits), 0)
  const adminCount = rows.filter(row => row.user.role === "admin").length
  const vipCount = rows.filter(row => row.membership.active).length
  const clientAccountCount = rows.filter(row => Boolean(row.clientLink)).length
  const pendingPasswordResetCount = passwordResetRequests.filter(request => request.status === "pending").length

  return (
    <div className="min-h-screen geo-saturated-bg">
      <AdminHeader
        title="势途 GEO · 管理后台"
        subtitle="用户与积分管理"
        icon={<ShieldCheck className="h-5 w-5 text-white" />}
        active="users"
        pendingPasswordResetCount={pendingPasswordResetCount}
      />

      <main className="max-w-7xl mx-auto px-4 md:px-8 py-6 md:py-8">
        <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <div className="text-[11px] text-slate-400 mb-1.5 tracking-[0.18em] uppercase font-medium">
              Users
            </div>
            <h1 className="geo-display-title text-2xl md:text-3xl font-bold tracking-tight bg-gradient-to-r from-slate-900 to-slate-600 bg-clip-text text-transparent">
              用户列表
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-3">
          <Link href={`/admin/users/${encodeURIComponent(currentUser.id)}/premium`} className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white">开通品牌高级版</Link>
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white ring-1 ring-slate-200 text-xs text-slate-600">
            <Sparkles className="h-3.5 w-3.5 text-amber-500" />
            共 <span className="font-mono font-bold text-slate-900">{rows.length}</span> 个用户
          </span>
          </div>
        </div>

        <AdminInternalDataNotice className="mb-5" />

        <div className="mb-5 grid gap-3 md:grid-cols-5">
          <div className="rounded-lg bg-white/92 p-4 shadow-lg shadow-slate-900/8 ring-1 ring-white/70">
            <div className="text-xs text-slate-500">用户总数</div>
            <div className="mt-2 font-mono text-2xl font-bold text-slate-900">{rows.length}</div>
          </div>
          <div className="rounded-lg bg-white/92 p-4 shadow-lg shadow-slate-900/8 ring-1 ring-white/70">
            <div className="flex items-center gap-1.5 text-xs text-amber-700">
              <Sparkles className="h-3.5 w-3.5" />
              可计费用户总积分
            </div>
            <div className="mt-2 font-mono text-2xl font-bold text-amber-700">{totalCredits}</div>
          </div>
          <div className="rounded-lg bg-white/92 p-4 shadow-lg shadow-slate-900/8 ring-1 ring-white/70">
            <div className="flex items-center gap-1.5 text-xs text-blue-700">
              <ShieldCheck className="h-3.5 w-3.5" />
              管理员
            </div>
            <div className="mt-2 font-mono text-2xl font-bold text-blue-700">{adminCount}</div>
          </div>
          <div className="rounded-lg bg-white/92 p-4 shadow-lg shadow-slate-900/8 ring-1 ring-white/70">
            <div className="flex items-center gap-1.5 text-xs text-amber-700">
              <Crown className="h-3.5 w-3.5" />
              VIP 会员
            </div>
            <div className="mt-2 font-mono text-2xl font-bold text-amber-700">{vipCount}</div>
          </div>
          <div className="rounded-lg bg-white/92 p-4 shadow-lg shadow-slate-900/8 ring-1 ring-white/70">
            <div className="flex items-center gap-1.5 text-xs text-cyan-700">
              <UsersRound className="h-3.5 w-3.5" />
              客户专属账号
            </div>
            <div className="mt-2 font-mono text-2xl font-bold text-cyan-700">{clientAccountCount}</div>
          </div>
        </div>

        {rows.length === 0 ? (
          <div className="rounded-2xl bg-white ring-1 ring-slate-200 shadow-sm p-12 text-center">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-slate-50 ring-1 ring-slate-200 flex items-center justify-center mb-4">
              <Inbox className="h-7 w-7 text-slate-400" />
            </div>
            <p className="text-sm text-slate-500">暂无用户</p>
          </div>
        ) : (
          <div className="overflow-hidden rounded-2xl bg-white ring-1 ring-slate-200 shadow-sm">
            <div className="md:overflow-x-auto">
              <table className="admin-responsive-table w-full min-w-[1140px]">
              <thead>
                <tr className="bg-slate-50/60 text-left text-[11px] uppercase tracking-wider text-slate-500 font-semibold">
                  <th className="px-4 py-3">用户</th>
                  <th className="px-4 py-3">会员</th>
                  <th className="px-4 py-3">角色</th>
                  <th className="px-4 py-3">账号类型</th>
                  <th className="px-4 py-3">状态</th>
                  <th className="px-4 py-3">积分</th>
                  <th className="px-4 py-3">注册时间</th>
                  <th className="px-4 py-3">积分操作</th>
                  <th className="px-4 py-3">明细</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ user, credits, membership, clientLink, unlimited, internal }) => (
                  <tr key={user.id} className="border-t border-slate-100 align-top">
                    <td data-label="用户" className="px-4 py-4">
                      <div className="flex items-start gap-3">
                        <span className="mt-0.5 flex h-9 w-9 items-center justify-center rounded-lg bg-blue-50 text-[#0958D9] ring-1 ring-blue-100">
                          <UsersRound className="h-4 w-4" />
                        </span>
                        <div className="min-w-0">
                          <div className="font-medium text-slate-900">{user.name}</div>
                          <div className="text-xs text-slate-500">{user.email}</div>
                          <div className="mt-1 font-mono text-[10px] text-slate-400">{user.id}</div>
                        </div>
                      </div>
                    </td>
                    <td data-label="会员" className="px-4 py-4">
                      <span className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium ring-1 ${
                        membership.active
                          ? "bg-amber-50 text-amber-700 ring-amber-200"
                          : "bg-slate-50 text-slate-500 ring-slate-200"
                      }`}>
                        <Crown className="h-3 w-3" />
                        {membershipTierLabel(membership.tier)}
                      </span>
                    </td>
                    <td data-label="角色" className="px-4 py-4">
                      <span className={user.role === "admin" ? "rounded-lg bg-blue-50 px-2 py-1 text-xs font-medium text-blue-700 ring-1 ring-blue-100" : "rounded-lg bg-slate-50 px-2 py-1 text-xs font-medium text-slate-600 ring-1 ring-slate-200"}>
                        {user.role === "admin" ? "管理员" : "用户"}
                      </span>
                    </td>
                    <td data-label="账号类型" className="px-4 py-4">
                      {clientLink ? (
                        <div>
                          <span className={`inline-flex rounded-lg px-2 py-1 text-xs font-medium ring-1 ${
                            clientLink.status === "active"
                              ? "bg-cyan-50 text-cyan-700 ring-cyan-200"
                              : "bg-amber-50 text-amber-700 ring-amber-200"
                          }`}>
                            {clientLink.status === "active" ? "客户专属" : "专属已暂停"}
                          </span>
                          <div className="mt-1 max-w-36 truncate text-[10px] text-slate-400" title={clientLink.clientName}>
                            {clientLink.clientName}
                          </div>
                        </div>
                      ) : (
                        <span className="rounded-lg bg-slate-50 px-2 py-1 text-xs font-medium text-slate-500 ring-1 ring-slate-200">
                          普通账号
                        </span>
                      )}
                    </td>
                    <td data-label="状态" className="px-4 py-4">
                      {internal ? (
                        <span className="inline-flex rounded-lg bg-emerald-50 px-2 py-1 text-xs font-medium text-emerald-700 ring-1 ring-emerald-200">
                          正常
                        </span>
                      ) : (
                        <UserStatusForm userId={user.id} status={user.status} />
                      )}
                    </td>
                    <td data-label="积分" className="px-4 py-4 text-sm font-bold text-slate-900">
                      {unlimited ? (
                        <div>
                          <span className="rounded-md bg-blue-50 px-2 py-1 text-xs text-blue-700 ring-1 ring-blue-100">无限</span>
                          <div className="mt-1 font-mono text-[10px] font-normal text-slate-400">账面 {credits}</div>
                        </div>
                      ) : (
                        <span className="font-mono">{credits}</span>
                      )}
                    </td>
                    <td data-label="注册时间" className="px-4 py-4 text-xs text-slate-500">
                      {new Date(user.createdAt).toLocaleString("zh-CN", { hour12: false })}
                    </td>
                    <td data-label="积分操作" className="px-4 py-4">
                      {internal ? (
                        <span className="text-xs text-slate-400">只读</span>
                      ) : (
                        <CreditsAdjustForm userId={user.id} disabled={unlimited} />
                      )}
                    </td>
                    <td data-label="明细" className="px-4 py-4">
                      <Link
                        href={`/admin/users/${user.id}`}
                        className="inline-flex min-h-10 items-center justify-center gap-1 rounded-lg bg-white px-3 py-1.5 text-xs font-medium text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-50 hover:text-[#1677FF] sm:min-h-0"
                      >
                        <ReceiptText className="h-3.5 w-3.5" />
                        查看
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
              </table>
            </div>
          </div>
        )}
      </main>
      <SiteFooter />
    </div>
  )
}
