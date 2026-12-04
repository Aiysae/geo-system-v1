"use client"

import { useMemo, useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import ModelAvatar from "@/components/model-avatar"
import { ModelIdentity, ProviderIdentity } from "@/components/model-identity"
import { ModuleIcon } from "@/components/ui/module-icon"
import {
  CheckCircle2,
  Globe2,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  TestTube2,
  Trash2,
  XCircle,
} from "lucide-react"
import {
  AI_CREDENTIAL_PRESET_BY_VENDOR,
  AI_CREDENTIAL_VENDOR_PRESETS,
} from "@/lib/ai-credential-presets"
import type {
  AiCredentialHealthStatus,
  AiCredentialPublic,
  AiCredentialRouteHealth,
  AiCredentialRouteState,
  AiCredentialVendor,
} from "@/types/ai-credentials"
import {
  deleteCredentialAction,
  probeCredentialHealthAction,
  saveCredentialAction,
  testCredentialAction,
  testCredentialWebAction,
  toggleCredentialAction,
  type CredentialActionResult,
} from "./credential-actions"

const HEALTH_LABELS: Record<AiCredentialHealthStatus, string> = {
  unchecked: "待检测",
  healthy: "可用",
  degraded: "需复查",
  unhealthy: "不可用",
}

const HEALTH_STYLES: Record<AiCredentialHealthStatus, string> = {
  unchecked: "bg-slate-100 text-slate-600",
  healthy: "bg-emerald-50 text-emerald-700",
  degraded: "bg-amber-50 text-amber-700",
  unhealthy: "bg-rose-50 text-rose-700",
}

const ROUTE_LABELS: Record<AiCredentialRouteState, string> = {
  closed: "通道可用",
  degraded: "观察中",
  open: "冷却恢复中",
  half_open: "正在复检",
  action_required: "需要处理",
}

const ROUTE_STYLES: Record<AiCredentialRouteState, string> = {
  closed: "border-emerald-100 bg-emerald-50 text-emerald-700",
  degraded: "border-amber-100 bg-amber-50 text-amber-700",
  open: "border-sky-100 bg-sky-50 text-sky-700",
  half_open: "border-cyan-100 bg-cyan-50 text-cyan-700",
  action_required: "border-rose-100 bg-rose-50 text-rose-700",
}

function strictWebCapacityByModel(items: AiCredentialPublic[]) {
  const models = new Map<string, AiCredentialPublic[]>()
  for (const credential of items) {
    if (!credential.enabled) continue
    if (!credential.verifiedCapabilities.includes("native_web")) continue
    if (!credential.verifiedCapabilities.includes("auditable_sources")) continue
    for (const model of credential.verifiedWebModels) {
      models.set(model, [...(models.get(model) || []), credential])
    }
  }

  return [...models.entries()]
    .map(([model, credentials]) => {
      const groups = new Map<string, { accountLanes: number; groupLanes: number }>()
      for (const credential of credentials) {
        const group = groups.get(credential.quotaGroup) || {
          accountLanes: 0,
          groupLanes: 0,
        }
        group.accountLanes += credential.maxConcurrency
        group.groupLanes = Math.max(
          group.groupLanes,
          credential.quotaGroupMaxConcurrency,
        )
        groups.set(credential.quotaGroup, group)
      }
      return {
        model,
        accounts: credentials.length,
        lanes: [...groups.values()].reduce(
          (sum, group) => sum + Math.min(group.accountLanes, group.groupLanes),
          0,
        ),
      }
    })
    .sort((left, right) => left.model.localeCompare(right.model))
}

function CredentialForm({
  credential,
  initialVendor,
  onComplete,
}: {
  credential?: AiCredentialPublic
  initialVendor?: AiCredentialVendor
  onComplete: (result: CredentialActionResult) => void
}) {
  const [vendor, setVendor] = useState<AiCredentialVendor>(credential?.vendor || initialVendor || "qwen")
  const [pending, startTransition] = useTransition()
  const preset = AI_CREDENTIAL_PRESET_BY_VENDOR.get(vendor)!

  function submit(formData: FormData) {
    startTransition(async () => {
      const result = await saveCredentialAction(formData)
      onComplete(result)
    })
  }

  return (
    <form action={submit} className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      {credential ? <input type="hidden" name="id" value={credential.id} /> : null}
      <input type="hidden" name="vendor" value={vendor} />
      <label className="text-xs font-semibold text-slate-600">
        模型供应商
        <select
          value={vendor}
          onChange={event => setVendor(event.target.value as AiCredentialVendor)}
          disabled={Boolean(credential || initialVendor)}
          className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 outline-none focus:border-[#1677FF]"
        >
          {AI_CREDENTIAL_VENDOR_PRESETS.map(item => (
            <option key={item.vendor} value={item.vendor}>{item.label}</option>
          ))}
        </select>
        <ProviderIdentity provider={vendor} label={preset.label} className="mt-2 text-[11px] text-slate-600" />
      </label>
      <label className="text-xs font-semibold text-slate-600">
        账号名称
        <input
          name="accountLabel"
          required
          defaultValue={credential?.accountLabel || ""}
          placeholder="例如：2号账号"
          className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm outline-none focus:border-[#1677FF]"
        />
      </label>
      <label className="text-xs font-semibold text-slate-600">
        API Key
        <input
          name="apiKey"
          type="password"
          required={!credential}
          autoComplete="new-password"
          placeholder={credential?.apiKeyPreview || "粘贴 API Key"}
          className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 font-mono text-sm outline-none focus:border-[#1677FF]"
        />
      </label>
      <label className="text-xs font-semibold text-slate-600">
        可用模型
        <input
          // Remount on a vendor change, so the defaults follow the vendor.
          key={`models-${vendor}`}
          name="allowedModels"
          required
          defaultValue={credential?.allowedModels.join(", ") || preset.defaultModels.join(", ")}
          placeholder="多个模型用逗号分隔"
          className="mt-1.5 h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm outline-none focus:border-[#1677FF]"
        />
      </label>

      <details className="md:col-span-2 xl:col-span-4 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2">
        <summary className="cursor-pointer text-xs font-semibold text-slate-600">高级设置</summary>
        <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-5">
          <label className="text-xs font-medium text-slate-500 xl:col-span-2">
            Base URL
            <input
              key={`base-${vendor}`}
              name="baseUrl"
              defaultValue={credential?.baseUrl || preset.baseUrl}
              className="mt-1 h-9 w-full rounded-md border border-slate-200 bg-white px-2.5 text-xs outline-none focus:border-[#1677FF]"
            />
          </label>
          <label className="text-xs font-medium text-slate-500">
            Chat Path
            <input
              key={`path-${vendor}`}
              name="chatPath"
              defaultValue={credential?.chatPath || preset.chatPath}
              className="mt-1 h-9 w-full rounded-md border border-slate-200 bg-white px-2.5 text-xs outline-none focus:border-[#1677FF]"
            />
          </label>
          <label className="text-xs font-medium text-slate-500">
            额度组
            <input
              name="quotaGroup"
              defaultValue={credential?.quotaGroup || ""}
              placeholder="不同账号请使用不同额度组"
              className="mt-1 h-9 w-full rounded-md border border-slate-200 bg-white px-2.5 text-xs outline-none focus:border-[#1677FF]"
            />
          </label>
          <label className="text-xs font-medium text-slate-500">
            最大并发
            <input
              key={`concurrency-${vendor}`}
              name="maxConcurrency"
              type="number"
              min={1}
              max={50}
              defaultValue={credential?.maxConcurrency || preset.defaultConcurrency}
              className="mt-1 h-9 w-full rounded-md border border-slate-200 bg-white px-2.5 text-xs outline-none focus:border-[#1677FF]"
            />
          </label>
          <input
            key={`group-${vendor}`}
            type="hidden"
            name="quotaGroupMaxConcurrency"
            value={credential?.quotaGroupMaxConcurrency || preset.defaultConcurrency}
          />
          <input type="hidden" name="priority" value={credential?.priority || 100} />
          <input type="hidden" name="weight" value={credential?.weight || 100} />
          <label className="text-xs font-medium text-slate-500">
            每分钟请求上限
            <input
              name="rpmLimit"
              type="number"
              min={1}
              defaultValue={credential?.rpmLimit || ""}
              placeholder="留空不限制"
              className="mt-1 h-9 w-full rounded-md border border-slate-200 bg-white px-2.5 text-xs outline-none focus:border-[#1677FF]"
            />
          </label>
          <label className="text-xs font-medium text-slate-500">
            每分钟 Token 上限
            <input
              name="tpmLimit"
              type="number"
              min={1}
              defaultValue={credential?.tpmLimit || ""}
              placeholder="留空不限制"
              className="mt-1 h-9 w-full rounded-md border border-slate-200 bg-white px-2.5 text-xs outline-none focus:border-[#1677FF]"
            />
          </label>
          <label className="text-xs font-medium text-slate-500">
            日预算保护（分）
            <input
              name="dailyBudgetCents"
              type="number"
              min={1}
              defaultValue={credential?.dailyBudgetCents || ""}
              placeholder="留空不限制"
              className="mt-1 h-9 w-full rounded-md border border-slate-200 bg-white px-2.5 text-xs outline-none focus:border-[#1677FF]"
            />
          </label>
        </div>
      </details>

      <div className="md:col-span-2 xl:col-span-4 flex justify-end">
        <button
          type="submit"
          disabled={pending}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#1677FF] px-4 text-xs font-semibold text-white transition hover:bg-[#0958D9] disabled:opacity-50"
        >
          {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
          {credential ? "保存并重新检测" : "安全保存"}
        </button>
      </div>
    </form>
  )
}

export function AiCredentialPoolManager({
  credentials,
  routeHealth,
  vendor,
}: {
  credentials: AiCredentialPublic[]
  routeHealth: AiCredentialRouteHealth[]
  vendor: AiCredentialVendor
}) {
  const router = useRouter()
  const [editingId, setEditingId] = useState<string | null>(null)
  const [showCreate, setShowCreate] = useState(false)
  const [workingId, setWorkingId] = useState<string | null>(null)
  const [webModelSelections, setWebModelSelections] = useState<Record<string, string>>(
    {},
  )
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const grouped = useMemo(() => {
    const map = new Map<AiCredentialVendor, AiCredentialPublic[]>()
    for (const credential of credentials) {
      map.set(credential.vendor, [...(map.get(credential.vendor) || []), credential])
    }
    return map
  }, [credentials])
  const routesByCredential = useMemo(() => {
    const map = new Map<string, AiCredentialRouteHealth[]>()
    for (const route of routeHealth) {
      map.set(route.credentialId, [
        ...(map.get(route.credentialId) || []),
        route,
      ])
    }
    return map
  }, [routeHealth])

  function complete(result: CredentialActionResult) {
    setNotice(result.ok
      ? { ok: true, text: result.message }
      : { ok: false, text: result.error })
    if (result.ok) {
      setEditingId(null)
      setShowCreate(false)
    }
    router.refresh()
  }

  async function runAction(
    id: string,
    action: () => Promise<CredentialActionResult>,
  ) {
    setWorkingId(id)
    try {
      complete(await action())
    } finally {
      setWorkingId(null)
    }
  }

  return (
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
        <div className="flex items-center gap-3">
          <span className="grid h-9 w-9 place-items-center">
            <ModuleIcon module="accounts" className="h-8 w-8" />
          </span>
          <div>
            <h2 className="text-sm font-bold text-slate-900">多账号调度池 · {credentials.length} 个账号</h2>
            <p className="mt-0.5 text-xs text-slate-500">新增账号先检测再启用。欠费充值后，点击对应账号的“充值后恢复”，验证通过后自动恢复启用。</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            setShowCreate(value => !value)
            setEditingId(null)
          }}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#1677FF] px-3.5 text-xs font-semibold text-white hover:bg-[#0958D9]"
        >
          <Plus className="h-3.5 w-3.5" />
          添加账号
        </button>
      </div>

      {notice ? (
        <div className={`mx-5 mt-4 flex items-center gap-2 rounded-lg px-3 py-2 text-xs ${
          notice.ok ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"
        }`}>
          {notice.ok ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
          {notice.text}
        </div>
      ) : null}

      {showCreate ? (
        <div className="border-b border-slate-100 bg-[#F7FBFF] px-5 py-4">
          <CredentialForm initialVendor={vendor} onComplete={complete} />
        </div>
      ) : null}

      <div className="divide-y divide-slate-100">
        {credentials.length === 0 ? (
          <div className="px-5 py-10 text-center text-sm text-slate-500">尚未添加多账号凭证。</div>
        ) : [...grouped.entries()].map(([vendor, items]) => {
          const preset = AI_CREDENTIAL_PRESET_BY_VENDOR.get(vendor)
          const strictCapacity = strictWebCapacityByModel(items)
          return (
            <div key={vendor} className="px-5 py-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold text-slate-700"><ProviderIdentity provider={vendor} label={preset?.label || vendor} /></h3>
                  {strictCapacity.length > 0 ? (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {strictCapacity.map(item => (
                        <span
                          key={item.model}
                          className="rounded-md border border-cyan-100 bg-cyan-50 px-2 py-1 text-[10px] font-medium text-cyan-800"
                        >
                          <ModelIdentity model={item.model} provider={vendor} />
                          <span className="ml-1">· {item.accounts} 个账号 · 配置 {item.lanes} 路</span>
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
                <span className="text-[11px] text-slate-400">{items.filter(item => item.enabled).length}/{items.length} 已启用</span>
              </div>
              <div className="grid gap-3 xl:grid-cols-2">
                {items.map(credential => {
                  const credentialRoutes = routesByCredential.get(credential.id) || []
                  return (
                  <div key={credential.id} className="rounded-lg border border-slate-200 bg-slate-50/40 p-3.5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <strong className="text-sm text-slate-900">{credential.accountLabel}</strong>
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${HEALTH_STYLES[credential.healthStatus]}`}>
                            {HEALTH_LABELS[credential.healthStatus]}
                          </span>
                          {credential.enabled ? (
                            <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-[#1677FF]">调度中</span>
                          ) : null}
                        </div>
                        <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-500">
                          <span className="font-mono">{credential.apiKeyPreview || "未配置 Key"}</span>
                          <span className="inline-flex flex-wrap gap-2">
                            {credential.allowedModels.length ? credential.allowedModels.map(model => (
                              <ModelIdentity key={model} model={model} provider={vendor} />
                            )) : "未指定模型"}
                          </span>
                          <span>并发 {credential.maxConcurrency}</span>
                          {credential.lastLatencyMs ? <span>{credential.lastLatencyMs}ms</span> : null}
                        </div>
                        <div className="mt-2 flex flex-wrap gap-1">
                          {credential.verifiedCapabilities.map(capability => (
                            <span key={capability} className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] text-emerald-700">
                              {capability}
                            </span>
                          ))}
                          {credential.verifiedWebModels.map(model => (
                            <span key={`web-${model}`} className="rounded bg-cyan-50 px-1.5 py-0.5 text-[10px] text-cyan-700">
                              严格联网：<ModelIdentity model={model} provider={vendor} />
                            </span>
                          ))}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        <button
                          type="button"
                          title="充值后立即验证 API，成功后解除旧欠费拦截并恢复启用"
                          disabled={workingId === credential.id}
                          onClick={() => runAction(
                            credential.id,
                            () => probeCredentialHealthAction(credential.id),
                          )}
                          className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs text-cyan-700 hover:bg-white disabled:opacity-40"
                        >
                          {workingId === credential.id
                            ? <Loader2 className="h-4 w-4 animate-spin" />
                            : <RefreshCw className="h-4 w-4" />}
                          充值后恢复
                        </button>
                        <button
                          type="button"
                          title="检测账号"
                          disabled={workingId === credential.id}
                          onClick={() => runAction(credential.id, () => testCredentialAction(credential.id))}
                          className="grid h-8 w-8 place-items-center rounded-md text-slate-500 hover:bg-white hover:text-[#1677FF] disabled:opacity-50"
                        >
                          {workingId === credential.id
                            ? <Loader2 className="h-4 w-4 animate-spin" />
                            : <TestTube2 className="h-4 w-4" />}
                        </button>
                        {credential.declaredCapabilities.includes("native_web")
                        && credential.declaredCapabilities.includes("auditable_sources") ? (
                          <div className="flex items-center gap-1">
                            <ModelAvatar model={webModelSelections[credential.id] || credential.allowedModels[0] || "待选择模型"} provider={vendor} size="xs" decorative />
                            <select
                              title="选择要验证的具体模型"
                              value={webModelSelections[credential.id] || credential.allowedModels[0] || ""}
                              disabled={workingId === credential.id}
                              onChange={event => setWebModelSelections(current => ({
                                ...current,
                                [credential.id]: event.target.value,
                              }))}
                              className="h-8 max-w-40 rounded-md border border-slate-200 bg-white px-2 text-[11px] text-slate-600 outline-none focus:border-cyan-500"
                            >
                              {credential.allowedModels.map(model => (
                                <option key={model} value={model}>{model}</option>
                              ))}
                            </select>
                            <button
                              type="button"
                              title="验证所选模型的严格联网与可点击信源"
                              disabled={workingId === credential.id || credential.allowedModels.length === 0}
                              onClick={() => runAction(credential.id, () => testCredentialWebAction(
                                credential.id,
                                webModelSelections[credential.id] || credential.allowedModels[0],
                              ))}
                              className="grid h-8 w-8 place-items-center rounded-md text-slate-500 hover:bg-white hover:text-cyan-600 disabled:opacity-50"
                            >
                              <Globe2 className="h-4 w-4" />
                            </button>
                          </div>
                        ) : null}
                        <button
                          type="button"
                          title={credential.enabled ? "停用账号" : "启用账号"}
                          disabled={workingId === credential.id}
                          onClick={() => runAction(
                            credential.id,
                            () => toggleCredentialAction(credential.id, !credential.enabled),
                          )}
                          className={`grid h-8 w-8 place-items-center rounded-md hover:bg-white ${
                            credential.enabled ? "text-emerald-600" : "text-slate-500"
                          }`}
                        >
                          <Power className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          title="编辑账号"
                          onClick={() => {
                            setEditingId(editingId === credential.id ? null : credential.id)
                            setShowCreate(false)
                          }}
                          className="grid h-8 w-8 place-items-center rounded-md text-slate-500 hover:bg-white hover:text-[#1677FF]"
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          title="删除账号"
                          disabled={workingId === credential.id || credential.enabled}
                          onClick={() => {
                            if (!window.confirm(`确认删除「${credential.accountLabel}」吗？`)) return
                            void runAction(credential.id, () => deleteCredentialAction(credential.id))
                          }}
                          className="grid h-8 w-8 place-items-center rounded-md text-slate-400 hover:bg-white hover:text-rose-600 disabled:opacity-30"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                    {credentialRoutes.length > 0 ? (
                      <details className="mt-3 border-t border-slate-200 pt-3">
                        <summary className="cursor-pointer text-[11px] font-semibold text-slate-600">
                          通道健康明细 · {credentialRoutes.filter(route => route.state === "closed").length}/{credentialRoutes.length} 可用
                        </summary>
                        <div className="mt-2 grid gap-1.5">
                          {credentialRoutes.map(route => (
                            <div
                              key={route.id}
                              className={`rounded-md border px-2.5 py-2 text-[10px] ${ROUTE_STYLES[route.state]}`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-1.5">
                                <strong><ModelIdentity model={route.model} provider={vendor} /> · {route.module} · {route.capabilityProfile}</strong>
                                <span>{ROUTE_LABELS[route.state]}</span>
                              </div>
                              {route.lastErrorMessage ? (
                                <p className="mt-1 break-words opacity-80">{route.lastErrorMessage}</p>
                              ) : null}
                              {route.nextProbeAt && route.state !== "closed" ? (
                                <p className="mt-1 opacity-70">
                                  下次自动复检：{new Date(route.nextProbeAt).toLocaleString("zh-CN")}
                                </p>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      </details>
                    ) : null}
                    {editingId === credential.id ? (
                      <div className="mt-4 border-t border-slate-200 pt-4">
                        <CredentialForm credential={credential} onComplete={complete} />
                      </div>
                    ) : null}
                  </div>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}
