import type { ClientKnowledgeBase, GeoKnowledgeAsset } from "@/types/geo-methodology"

const standardAvatarRules = [
  { key: "procurement", label: "采购", match: /采购|采买|买手/ },
  { key: "executive", label: "企业管理", match: /企业主|老板|总经理|高管|创始人|店主|董事|企业负责人/ },
  { key: "engineer", label: "工程技术", match: /工程师|技术员|技术人员|研发|开发者/ },
  { key: "operator", label: "生产操作", match: /操作员|操作工|生产人员|技工|一线工人|工厂工人/ },
  { key: "marketing", label: "市场营销", match: /营销|市场部|运营|销售|推广/ },
  { key: "finance", label: "财务", match: /财务|金融|会计|出纳/ },
  { key: "retail", label: "零售", match: /零售|店长|店员|经销商|导购/ },
  { key: "consumer", label: "消费者", match: /消费者|买家|顾客|个人用户/ },
  { key: "parent", label: "家长", match: /家长|父母|宝妈|宝爸/ },
  { key: "student", label: "学生", match: /学生|学员|在校生/ },
  { key: "educator", label: "教育", match: /教师|老师|校长|教研|教育工作者/ },
  { key: "healthcare", label: "医疗健康", match: /医生|医师|护士|医护|药师/ },
  { key: "senior", label: "长者", match: /老年人|长者|老人|退休人[士员]/ },
  { key: "logistics", label: "物流", match: /物流|仓储|司机|快递员|配送员/ },
  { key: "designer", label: "设计", match: /设计师|设计人员|设计总监/ },
  { key: "professional", label: "通用", match: /.*/ },
] as const

const specialistAvatarRules = [
  { key: "quality", label: "质检品控", match: /质检|质控|品控|质量(?:工程|检验|检测|控制|管理|经理|主管)|品质(?:检验|工程|管理)/ },
  { key: "construction", label: "施工现场", match: /施工员|施工(?:现场|技术员|人员|负责人|工人|队|经理|工程师)|工地(?:现场|管理|负责人|工人|安全员)|建筑工人|现场施工|工长|^施工$/ },
  { key: "developer", label: "软件开发", match: /程序员|软件(?:开发|工程师|研发)|(?:前端|后端|全栈|应用|网站)(?:开发|工程师)|开发工程师/ },
  { key: "hr", label: "人力资源", match: /人力资源|人事|招聘(?:经理|专员|顾问|负责人|主管|人员|总监)|\bHR(?:BP)?\b/i },
  { key: "chef", label: "厨师", match: /厨师|主厨|大厨|厨长|行政总厨/ },
  { key: "barista", label: "咖啡师", match: /咖啡(?:师|调制师|拉花师)/ },
  { key: "farmer", label: "农业种植", match: /农户|农民|种植(?:户|大户|人员|者)|果农|茶农|菜农|粮农|农场主|^种植$/ },
  { key: "stylist", label: "美发师", match: /美发师|理发师|发型(?:师|设计师|造型师)/ },
  { key: "lawyer", label: "律师法务", match: /律师|法务|法律顾问/ },
  { key: "creator", label: "内容创作者", match: /内容创作|视频创作|自媒体作者|博主|主播|UP主/i },
  { key: "homeowner", label: "装修业主", match: /(?:装修|家装|新房|小区|翻新)(?:的)?业主|装修家庭|房主|^业主$/ },
  { key: "pet_owner", label: "养宠人", match: /养(?:宠物?|猫|狗|犬)(?:人|者|家庭|用户|一族)|有宠家庭|宠物(?:家长|主人|主)|铲屎官/ },
  { key: "traveler", label: "旅行者", match: /游客|旅客|旅行者|旅游爱好者|背包客|驴友/ },
  { key: "athlete", label: "运动健身", match: /运动员|跑者|(?:运动|跑步|健身)(?:爱好者|人群|人士|教练|学员|会员)|运动健身/ },
  { key: "motorist", label: "车主", match: /车主|自驾(?:人群|人士|族|者|用户)|有车一族|私家车驾驶员/ },
  { key: "therapist", label: "康复治疗师", match: /康复(?:治疗师|理疗师|训练师|师)|物理治疗师|作业治疗师/ },
] as const

export type PersonaAvatarKey = (typeof standardAvatarRules | typeof specialistAvatarRules)[number]["key"]
export const PERSONA_AVATARS = [...standardAvatarRules, ...specialistAvatarRules].map(({ key, label }) => ({ key, label }))
const [procurementRule, ...generalRules] = standardAvatarRules
const avatarMatchOrder = [procurementRule, ...specialistAvatarRules, ...generalRules]
export const MAX_AUDIENCE_PERSONAS = 100
export const PERSONA_PORTRAIT_MAX_LENGTH = 24 * 1024
export const PERSONA_FIELD_LIMITS = { name: 160, context: 4000, needs: 4000, criteria: 4000, source: 2400 } as const
export const AUDIENCE_ASSET_TITLE = "用户画像"

export interface AudiencePersona {
  id: string
  name: string
  context: string
  needs: string
  criteria: string
  source: string
  status: "draft" | "confirmed"
  avatar: PersonaAvatarKey
  portraitDataUrl?: string
}

export function validPersonaPortrait(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > PERSONA_PORTRAIT_MAX_LENGTH) return undefined
  const match = /^data:image\/webp;base64,([A-Za-z0-9+/]+={0,2})$/.exec(value)
  if (!match || match[1].length % 4 !== 0) return undefined
  const bytes = atob(match[1])
  const uint32 = (i: number) => bytes.charCodeAt(i) + bytes.charCodeAt(i + 1) * 256
    + bytes.charCodeAt(i + 2) * 65536 + bytes.charCodeAt(i + 3) * 16777216
  if (!bytes.startsWith("RIFF") || bytes.slice(8, 12) !== "WEBP" || uint32(4) + 8 !== bytes.length) return undefined
  let offset = 12
  let hasFrame = false
  while (offset + 8 <= bytes.length) {
    const kind = bytes.slice(offset, offset + 4)
    const size = uint32(offset + 4)
    const start = offset + 8
    offset = start + size + (size % 2)
    if (offset > bytes.length) return undefined
    if (kind === "VP8 ") {
      if (size <= 10 || (bytes.charCodeAt(start) & 1) || bytes.slice(start + 3, start + 6) !== "\x9d\x01\x2a") return undefined
      hasFrame = true
    } else if (kind === "VP8L") {
      if (size <= 5 || bytes.charCodeAt(start) !== 0x2f || bytes.charCodeAt(start + 4) >> 5) return undefined
      hasFrame = true
    }
  }
  return offset === bytes.length && hasFrame ? value : undefined
}

export function withoutAudiencePersonas<T extends { audiencePersonas?: AudiencePersona[] }>(kb: T): Omit<T, "audiencePersonas">
export function withoutAudiencePersonas<T extends { audiencePersonas?: AudiencePersona[] }>(kb: T | undefined): Omit<T, "audiencePersonas"> | undefined
export function withoutAudiencePersonas<T extends { audiencePersonas?: AudiencePersona[] }>(kb: T | undefined) {
  if (!kb || !("audiencePersonas" in kb)) return kb
  const copy = { ...kb }
  delete copy.audiencePersonas
  return copy
}

export function suggestPersonaAvatar(name: string): PersonaAvatarKey {
  return avatarMatchOrder.find(rule => rule.match.test(name))?.key || "professional"
}

function identity(value: string): string {
  return value.trim().normalize("NFKC").toLocaleLowerCase("zh-CN").replace(/\s+/g, "")
}

function personaId(original: string): string {
  let hash = 2166136261
  for (const character of identity(original)) {
    hash = Math.imul(hash ^ character.codePointAt(0)!, 16777619)
  }
  return `persona_${(hash >>> 0).toString(36)}`
}

function text(value: unknown, limit: number): string {
  return typeof value === "string" ? value.trim().slice(0, limit) : ""
}

export function normalizeAudiencePersonas(value: unknown): AudiencePersona[] {
  if (!Array.isArray(value)) return []
  const result: AudiencePersona[] = []
  const seen = new Set<string>()
  for (const row of value) {
    if (!row || typeof row !== "object") continue
    const name = text(row.name, PERSONA_FIELD_LIMITS.name)
    if (!name) continue
    const id = text(row.id, 140) || personaId(name)
    if (seen.has(id)) continue
    const portraitDataUrl = validPersonaPortrait(row.portraitDataUrl)
    result.push({
      id, name,
      context: text(row.context, PERSONA_FIELD_LIMITS.context),
      needs: text(row.needs, PERSONA_FIELD_LIMITS.needs),
      criteria: text(row.criteria, PERSONA_FIELD_LIMITS.criteria),
      source: text(row.source, PERSONA_FIELD_LIMITS.source),
      status: row.status === "confirmed" ? "confirmed" : "draft",
      avatar: PERSONA_AVATARS.find(option => option.key === row.avatar)?.key || suggestPersonaAvatar(name),
      ...(portraitDataUrl ? { portraitDataUrl } : {}),
    })
    seen.add(id)
    if (result.length === MAX_AUDIENCE_PERSONAS) break
  }
  return result
}

const roleLabels = /(?:员|人|户|师|者|生|经理|主管|总监|主任|老板|家长|父母|企业|厂商|门店|机构|团队|买手|群体|群|人群|家庭|部门|职工|工程部|采购部|采购|企业主|厂主|店主|创始人|店长|校长)$/
function statedConcern(value: string) {
  const match = /^([^，,；;：:\n。]{1,28}?)(?:主要|重点|尤其|特别|更)?(?:关注|关心|在意|看重)([^；;\n。]+)[。]?$/u.exec(value.trim())
  return match && roleLabels.test(match[1]) ? { name: match[1], needs: match[2].trim() } : null
}

function splitAudience(value: string): string[] {
  const records = value.trim().split(/[\n；;]+(?=\s*(?:角色|客群名称|客群|目标客户|目标受众|目标人群)\s*[:：])/)
  if (records.length > 1 && records.every(part => /^\s*(?:角色|客群名称|客群|目标客户|目标受众|目标人群)\s*[:：]/.test(part))) return records
  const clauses = value.trim().split(/[，,。；;\n]+/).map(part => part.trim()).filter(Boolean)
  if (clauses.length > 1 && clauses.every(statedConcern)) return clauses
  if (statedConcern(value)) return [value.trim()]
  const parts = value.trim().split(/(?:[、,，；;\n]+|以及|和|与)/).map(part => part.trim()).filter(Boolean)
  // A comma in customer research often separates a role from its description.
  return parts.length > 1 && parts.every(part => part.length <= 28 && roleLabels.test(part) && !/[：:。]/.test(part))
    ? parts : [value.trim()]
}

const fieldLabels: Record<string, "name" | "context" | "needs" | "criteria"> = {
  客群: "name", 客群名称: "name", 角色: "name", 目标受众: "name", 目标客户: "name", 目标人群: "name",
  使用场景: "context", 购买场景: "context", 场景: "context",
  主要需求: "needs", 需求: "needs", 痛点: "needs",
  决策依据: "criteria", 决策因素: "criteria", 决策标准: "criteria", 选择标准: "criteria",
}
const labeledFields = new RegExp(`(?:^|[\\n；;])\\s*(${Object.keys(fieldLabels).join("|")})\\s*[:：]\\s*`, "g")

function fromEvidence(value: string, source: string): AudiencePersona {
  const fields = { name: "", context: "", needs: "", criteria: "", ...statedConcern(value) }
  const matches = [...value.matchAll(labeledFields)]
  for (const [index, match] of matches.entries()) {
    const field = fieldLabels[match[1]]
    const content = value.slice(match.index + match[0].length, matches[index + 1]?.index).trim()
    fields[field] = [fields[field], content].filter(Boolean).join("\n")
  }
  // Leave unstructured prose intact so a reviewer can separate the roles.
  const heading = fields.name || value.slice(0, matches[0]?.index).trim() || value
  fields.name = heading.length <= 55 ? heading : heading.slice(0, 54) + "…"
  if (heading !== fields.name && !fields.context) fields.context = heading
  return {
    ...fields, id: personaId(heading), source, status: "draft",
    avatar: suggestPersonaAvatar(fields.name),
  }
}

function eligiblePersonaAsset(asset: GeoKnowledgeAsset, kb: ClientKnowledgeBase): boolean {
  if (asset.kind === "competitor" || !["provided", "sourceLinked", "reviewed", "verified"].includes(asset.status)) return false
  if (asset.subjectName && ![kb.subjectName, ...kb.aliases].some(name => identity(name) === identity(asset.subjectName!))) return false
  return /^(?:用户画像|客户画像|受众画像|客群画像|目标客群|核心客群|目标客户|目标受众|目标人群)(?:\s*\d+)?$/.test(asset.title.trim())
}

export function suggestAudiencePersonas(kb?: ClientKnowledgeBase, fallbackAudience = ""): AudiencePersona[] {
  const saved = normalizeAudiencePersonas(kb?.audiencePersonas)
  const capacity = MAX_AUDIENCE_PERSONAS - saved.length
  const seenIds = new Set(saved.map(persona => persona.id))
  const seenNames = new Set(saved.map(persona => identity(persona.name)))
  const suggestions: AudiencePersona[] = []
  function add(value: string, source: string) {
    for (const part of splitAudience(value)) {
      if (suggestions.length >= capacity) return
      if (!part || /^(?:无|暂无|未知|未提供|待补充|暂无资料|不详)$|^建议人工补充[：:]/.test(part)) continue
      const persona = fromEvidence(part, source)
      const name = identity(persona.name)
      if (seenIds.has(persona.id) || seenNames.has(name)) continue
      suggestions.push(persona)
      seenIds.add(persona.id)
      seenNames.add(name)
    }
  }
  if (kb) {
    for (const asset of kb.assets) {
      if (!eligiblePersonaAsset(asset, kb)) continue
      const source = [asset.title, asset.sourceFileName, asset.sourceLocator, ...asset.sourceUrls].filter(Boolean).join(" · ")
      add(asset.content, source)
    }
    for (const audience of kb.audiences) add(audience, "客户知识库 · 目标受众")
  }
  add(fallbackAudience, "关键词策略 · 目标受众")
  return normalizeAudiencePersonas(suggestions)
}

export function formatAudiencePersona(persona: AudiencePersona): string {
  const details = [
    ["使用场景", persona.context], ["核心需求", persona.needs], ["决策依据", persona.criteria],
  ].filter(([, value]) => value.trim())
  const name = persona.name.trim().slice(0, PERSONA_FIELD_LIMITS.name)
  const available = 800 - name.length - details.reduce((sum, [label]) => sum + label.length + 2, 0)
  const fieldLength = Math.floor(available / Math.max(1, details.length))
  return [name, ...details.map(([label, value]) => `${label}：${value.trim().slice(0, fieldLength)}`)].join("\n")
}

export function requireConfirmedAudiencePersona(personas: AudiencePersona[] | undefined, id: unknown): AudiencePersona | undefined {
  if (id === undefined || id === null || id === "") return undefined
  const persona = personas?.find(item => item.status === "confirmed" && item.id === id)
  if (!persona) throw new Error("所选用户画像无效，请重新选择已确认的画像")
  return persona
}
