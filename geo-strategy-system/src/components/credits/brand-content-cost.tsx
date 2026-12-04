"use client"

import Link from "next/link"
import { useEffect, useState } from "react"
import { CreditCostBadge } from "@/components/credits/credit-cost-badge"
import type { FeaturePriceKey } from "@/lib/pricing"

export function BrandContentCost({ clientId, teamId, featureKey, units }: { clientId?: string; teamId?: string; featureKey: FeaturePriceKey; units?: number }) {
  const scope = JSON.stringify([clientId, teamId])
  const [plan, setPlan] = useState<{ scope: string; status: "active" | "expired" } | null>(null)
  useEffect(() => {
    if (!clientId) return
    const controller = new AbortController()
    fetch("/api/account/premium/" + encodeURIComponent(clientId) + (teamId ? "?teamId=" + encodeURIComponent(teamId) : ""), { cache: "no-store", signal: controller.signal })
      .then(async response => response.ok ? (await response.json()).subscription?.status : null)
      .then(status => {
        if (!controller.signal.aborted) setPlan(status === "active" || status === "expired" ? { scope, status } : null)
      })
      .catch(() => { /* The server checks entitlement when the task is submitted. */ })
    return () => controller.abort()
  }, [clientId, teamId, scope])
  const status = plan?.scope === scope ? plan?.status : undefined
  return <div className="flex flex-wrap items-center gap-2 text-xs">
    <CreditCostBadge featureKey={featureKey} units={units} />
    {clientId && status && (teamId ? <span className="text-blue-700">{status === "active" ? "从本客户高级版积分扣除" : "客户高级版已到期"}</span> : <Link className="text-blue-700 underline" href={"/account/premium?brand=" + encodeURIComponent(clientId)}>
      {status === "active" ? "从本品牌高级版积分扣除 · 查看账单" : "品牌高级版已到期 · 查看账单"}
    </Link>)}
  </div>
}
