import Link from "next/link"
import { notFound, redirect } from "next/navigation"
import { getCurrentUser, getUserById } from "@/lib/auth"
import { isAdminUser } from "@/lib/admin"
import { getClientAccountLink } from "@/lib/client-accounts"
import { workspaceStoreBackend } from "@/lib/workspace-store"
import { listPremiumActivationBrands } from "@/lib/premium/activation-brands"
import { getPremiumSubscription } from "@/lib/premium/store"
import { ActivationForm } from "./activation-form"

export default async function PremiumActivationPage({ params }: { params: Promise<{ userId: string }> }) {
  const admin = await getCurrentUser()
  if (!admin) redirect("/sign-in")
  if (!isAdminUser(admin)) notFound()
  const { userId } = await params
  const owner = await getUserById(userId)
  if (!owner || owner.status !== "active" || owner.managedByUserId || await getClientAccountLink(userId)) notFound()
  const brands = await listPremiumActivationBrands(owner)
  const subscriptions = workspaceStoreBackend() === "postgres" ? await Promise.all(brands.map(brand =>
    getPremiumSubscription({ ownerUserId: brand.ownerUserId, clientId: brand.id }))) : brands.map(() => null)
  return <main className="mx-auto max-w-2xl space-y-5 p-5 sm:py-10">
    <Link href={`/admin/users/${encodeURIComponent(userId)}`} className="text-sm text-blue-700">← 返回账号详情</Link>
    <header><h1 className="geo-display-title text-2xl font-bold">开通品牌高级版</h1>
      <p className="mt-2 text-sm text-slate-600">{owner.name} · {owner.email}</p></header>
    {brands.length
      ? <ActivationForm contextUserId={userId} canOpenMedia={userId === admin.id} brands={brands.map((brand, i) => ({ ...brand, subscription: subscriptions[i] }))} />
      : <p className="rounded-lg bg-white p-5">该账号暂无可开通的客户。可先创建客户，或由团队成员共享客户。</p>}
  </main>
}
