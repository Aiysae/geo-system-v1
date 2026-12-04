import 'server-only'
import { isAdminUser } from '@/lib/admin'
import type { PublicUser } from '@/lib/auth'
import { listAccessibleTeamClientShares } from '@/lib/team-store'
import { listWorkspaceClientSummaries } from '@/lib/workspace-store'

export type PremiumActivationBrand = {
  id: string
  name: string
  ownerUserId: string
  source: string
  teamId?: string
}

// Keep the original owner even when a brand is selected through a team share.
export async function listPremiumActivationBrands(account: PublicUser): Promise<PremiumActivationBrand[]> {
  const own = await listWorkspaceClientSummaries(account.id)
  const brands: PremiumActivationBrand[] = own.map(brand => ({ id: brand.id, name: brand.name,
    ownerUserId: account.id, source: '自有客户' }))
  if (!isAdminUser(account)) return brands
  const seen = new Set(brands.map(brand => JSON.stringify([brand.ownerUserId, brand.id])))
  for (const access of await listAccessibleTeamClientShares(account.id)) {
    const ownerUserId = access.share.clientOwnerUserId
    const key = JSON.stringify([ownerUserId, access.share.clientId])
    if (seen.has(key)) continue
    const brand = (await listWorkspaceClientSummaries(ownerUserId)).find(b => b.id === access.share.clientId)
    if (!brand) continue
    seen.add(key)
    brands.push({ id: brand.id, name: brand.name, ownerUserId, teamId: access.team.id,
      source: `团队共享 · ${access.team.name}` })
  }
  return brands
}
