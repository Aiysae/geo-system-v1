import "server-only"
import { runWithAgentActor } from "@/lib/agent/actor-context"
import { getUserById } from "@/lib/auth"
import { publishingService } from "@/lib/local-publishing/service"
import type { PublishingSnapshot } from "@/lib/local-publishing/types"
import { mediaOwnerScope, mediaTeamScope } from "@/lib/premium-media/http"
import { listMediaChannels } from "@/lib/premium-media/store"
import { getPremiumSubscription } from "@/lib/premium/store"
import { requireOperationAccess } from "@/lib/team-access"
import type { AssistantScope } from "./store"

export type GeoPublishTarget = { id: string; name: string; detail: string; platform?: string }
type Selection = { ok: true; targets: GeoPublishTarget[] } | { ok: false; text: string; options: GeoPublishTarget[] }
const limit = 20

function scopeChanged(): never {
  throw Object.assign(new Error("当前企业或团队的发布权限已变化，请重新进入工作台。"), { name: "CLIENT_ACCESS_DENIED" })
}

export async function listGeoPublishTargets(scope: AssistantScope, mode: "owned" | "news"): Promise<GeoPublishTarget[]> {
  if (mode === "owned") {
    const [actor, access] = await Promise.all([getUserById(scope.userId),
      requireOperationAccess({ ...scope, module: "feedback", action: "edit" })])
    if (actor?.status !== "active" || access.teamId !== scope.teamId || access.dataOwnerUserId !== scope.ownerId
      || access.billingUserId !== scope.billingUserId) scopeChanged()
    // The publisher stores accounts per operator. Team/brand ownership only applies to the resulting batch.
    const { accounts, platforms } = await publishingService().request(scope.userId, "state") as PublishingSnapshot
    const eligible = new Map(platforms.filter(p => p.contentTypes.includes("article")).map(p => [p.id, p.name]))
    return accounts.filter(account => eligible.has(account.platform)).map(account => ({
      id: account.id, name: account.label || account.remote_name || account.platform, platform: account.platform,
      detail: [eligible.get(account.platform), account.remote_name !== account.label && account.remote_name,
        account.state === "ready" ? "已登录" : "需核对登录状态"].filter(Boolean).join(" · "),
    }))
  }
  const brand = await runWithAgentActor({ userId: scope.userId, tokenId: "workspace-assistant", traceId: "workflow-targets" }, async () => {
    if (!scope.teamId) return mediaOwnerScope(scope.clientId)
    const { scope: brand, access } = await mediaTeamScope(scope.clientId, scope.teamId, "execute")
    if (access.billingUserId !== scope.billingUserId) scopeChanged()
    return brand
  })
  if (brand.ownerUserId !== scope.ownerId) scopeChanged()
  if ((await getPremiumSubscription(brand))?.status !== "active") throw new Error("选择新闻栏目需要当前企业有效的品牌高级版。")
  return (await listMediaChannels()).filter(channel => channel.kind === "news").map(channel => ({
    id: channel.id, name: channel.name, detail: [channel.hostname, channel.region].filter(Boolean).join(" · "),
  }))
}

function normalized(value: string) {
  return value.normalize("NFKC").trim().replace(/^[“「"]|[”」"]$/gu, "").toLowerCase()
}

function ordinal(term: string) {
  const match = /^(?:第)?(\d+|[一二两三四五六七八九十]+)(?:个|家|号|项)?$/u.exec(term)
  if (!match) return
  if (/^\d+$/u.test(match[1])) return Number(match[1])
  const digits = "零一二三四五六七八九"
  const number = match[1].replace("两", "二")
  if (number === "二十") return 20
  if (/^十[一二三四五六七八九]?$/u.test(number)) return 10 + (number.length === 1 ? 0 : digits.indexOf(number[1]))
  return digits.indexOf(number)
}

function ask(reason: string, matches: GeoPublishTarget[]): Selection {
  const options = matches.slice(0, limit)
  const rows = options.map((item, i) => `${i + 1}. ${item.name}${item.detail ? " · " + item.detail : ""}`)
  return { ok: false, options, text: [reason, ...rows, options.length
    ? `请回复具体名称或序号，可多选。${matches.length > limit ? "这里只列前 20 个，也可以发名称查找其他目标。" : ""}` : ""].filter(Boolean).join("\n") }
}

/** Resolve against today's authorized catalog; ordinal replies always refer to the displayed snapshot. */
export function resolveGeoPublishTargets(terms: string[], catalog: GeoPublishTarget[], shown: GeoPublishTarget[] = []): Selection {
  if (!catalog.length) return ask("当前没有可选择的发布目标。可以先生成草稿。", [])
  if (!terms.length) return ask("本次要发布到哪里？", catalog)
  if (terms.length > limit) return ask("每次最多选择 20 个发布目标，请缩小范围。", catalog)
  const selected = new Map<string, GeoPublishTarget>()
  const candidates = new Set<GeoPublishTarget>()
  const uncertain: string[] = []
  for (const original of terms) {
    const term = normalized(original)
    const index = ordinal(term)
    if (index !== undefined || /^(?:全部|全选|全都|所有|都选)$/u.test(term)) {
      const references = index === undefined ? shown : [shown[index - 1]]
      const current = references.map(item => item && catalog.find(row => row.id === item.id && row.name === item.name
        && row.platform === item.platform && row.detail === item.detail))
      if (!current.length || !current.every(item => item !== undefined)) return ask("请按下面这份最新名单重新选择。", catalog)
      for (const item of current) selected.set(item.id, item)
      continue
    }
    const exact = catalog.filter(item => item.id === original.trim() || normalized(item.name) === term)
    if (exact.length === 1) {
      selected.set(exact[0].id, exact[0])
      continue
    }
    const matches = exact.length ? exact : catalog.filter(item => term && [item.name, item.detail, item.platform || ""]
      .some(value => normalized(value).includes(term)))
    for (const match of matches) candidates.add(match)
    uncertain.push(original)
  }
  if (uncertain.length) {
    const suggested = [...new Set([...selected.values(), ...candidates])]
    return ask(`请核对“${uncertain.join("、")}”对应的发布目标，并重新列出本次要选的名称或序号。`, suggested.length ? suggested : catalog)
  }
  if (!selected.size || selected.size > limit) return ask("请指定 1 至 20 个发布目标。", catalog)
  return { ok: true, targets: [...selected.values()] }
}
