import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
const { normalizeClientKnowledgeBase, mergeExtractedProfileIntoKnowledgeBase } = await import("../src/lib/client-knowledge-base")
const {
  formatAudiencePersona, MAX_AUDIENCE_PERSONAS, normalizeAudiencePersonas, PERSONA_AVATARS,
  requireConfirmedAudiencePersona, suggestAudiencePersonas, suggestPersonaAvatar,
  PERSONA_PORTRAIT_MAX_LENGTH, validPersonaPortrait, withoutAudiencePersonas,
} = await import("../src/lib/audience-personas")
const { buildKnowledgeImportCandidates, mergeApprovedKnowledgeCandidates } = await import("../src/lib/knowledge-import/candidates")
import type { ExtractedProfile } from "../src/types/geo-strategy"

const scope = { subjectName: "样例公司", subjectType: "brand" } as const
const base = normalizeClientKnowledgeBase({ ...scope, aliases: ["样例"], audiences: ["采购经理、工程师", "采购经理"] }, scope)
assert.deepEqual(base.audiencePersonas, [])
assert.equal(PERSONA_AVATARS.length, 32)
assert.equal(new Set(PERSONA_AVATARS.map(item => item.key)).size, 32)
const roleExamples = {
  procurement: ["餐饮采购负责人", "施工设备采购经理"], executive: ["企业主", "咖啡店老板"],
  engineer: ["设备工程师"], operator: ["一线操作工"], marketing: ["品牌营销经理"],
  finance: ["财务负责人"], retail: ["零售店员"], consumer: ["普通消费者"], parent: ["学生家长"],
  student: ["大学生"], educator: ["中学教师"], healthcare: ["宠物医生"], senior: ["退休人士"],
  logistics: ["物流司机"], designer: ["平面设计师"], professional: ["城市家庭"],
  quality: ["质检工程师", "品控主管"], construction: ["建筑施工员", "工地现场管理人员"],
  developer: ["软件工程师", "全栈开发者"], hr: ["招聘经理", "人力资源专员"],
  chef: ["餐厅主厨"], barista: ["咖啡师"], farmer: ["种植户", "果农"], stylist: ["发型设计师"],
  lawyer: ["律师", "企业法务"], creator: ["内容创作者", "带货主播"], homeowner: ["装修业主"],
  pet_owner: ["养宠人", "宠物家长"], traveler: ["游客", "旅行者"], athlete: ["运动健身人群"],
  motorist: ["私家车主", "自驾人群"], therapist: ["康复治疗师"],
} as const
assert.deepEqual(PERSONA_AVATARS.map(item => item.key), Object.keys(roleExamples))
for (const [key, examples] of Object.entries(roleExamples)) {
  for (const name of examples) assert.equal(suggestPersonaAvatar(name), key, name)
}
const previous = suggestAudiencePersonas(undefined, "采购经理、工程师")
assert.deepEqual(previous.map(item => item.name), ["采购经理", "工程师"])
assert.ok(previous.every(item => item.status === "draft" && item.source === "关键词策略 · 目标受众"))
const descriptive = "主要在华东工作的采购经理，负责产品采购、到货复核和质量反馈。"
assert.deepEqual(suggestAudiencePersonas(undefined, descriptive).map(item => item.name), [descriptive])
assert.deepEqual(suggestAudiencePersonas(undefined, "建议人工补充：目标人群"), [])
const twoRecords = suggestAudiencePersonas(undefined, "角色：采购经理\n需求：稳定交付\n角色：一线操作者\n需求：操作简便")
assert.deepEqual(twoRecords.map(item => [item.name, item.needs]), [["采购经理", "稳定交付"], ["一线操作者", "操作简便"]])
assert.deepEqual(suggestAudiencePersonas(undefined, "采购负责人和设备工程师").map(item => item.name), ["采购负责人", "设备工程师"])
assert.deepEqual(suggestAudiencePersonas(undefined, "母婴和儿童用品").map(item => item.name), ["母婴和儿童用品"])
assert.deepEqual(suggestAudiencePersonas(undefined, "采购负责人关注交期；设备工程师关注维护难度").map(item => [item.name, item.needs]), [
  ["采购负责人", "交期"], ["设备工程师", "维护难度"],
])

const profile: ExtractedProfile = {
  project_name: "样例公司", subject_type: "brand", industry: "", product_description: "", geo_goals: "",
  pain_points: [], advantages: [], weaknesses: [], competitors: [], scenes: [], source_notes: "",
  audience: "采购经理",
  knowledge_assets: [
    { kind: "other", title: "用户画像", content: "角色：采购经理\n场景：季度补货\n需求：稳定交付\n决策依据：交付记录",
      subject_name: "样例", evidence_level: "primary", source_urls: [], source_file: "访谈.docx", source_locator: "第 2 页" },
    { kind: "other", title: "用户画像", content: "其他品牌角色", subject_name: "另一家公司", evidence_level: "primary", source_urls: [] },
  ],
}
const candidates = buildKnowledgeImportCandidates({ profile, files: [], knowledgeBase: base, importId: "test" })
const merged = mergeApprovedKnowledgeCandidates({
  candidates, files: [], knowledgeBase: base, importId: "test", ...scope,
}).knowledgeBase
const suggestions = suggestAudiencePersonas(merged, "采购经理")
assert.deepEqual(suggestions.map(item => item.name), ["采购经理", "工程师"])
const buyer = suggestions[0]
assert.deepEqual([buyer.context, buyer.needs, buyer.criteria, buyer.avatar], ["季度补货", "稳定交付", "交付记录", "procurement"])
assert.match(buyer.source, /访谈\.docx · 第 2 页/)
assert.equal(buyer.status, "draft")
const bypass = mergeExtractedProfileIntoKnowledgeBase({ current: base, profile, ...scope })
assert.ok(!suggestAudiencePersonas(bypass).some(item => item.name === "其他品牌角色"))
const explicit = buildKnowledgeImportCandidates({
  profile: { ...profile, audience: "其他品牌角色" }, files: [], knowledgeBase: base, importId: "other",
})
assert.equal(explicit.filter(item => item.content === "其他品牌角色").length, 1)
assert.equal(explicit.find(item => item.content === "其他品牌角色")?.selected, false)

const asset = merged.assets[0]
for (const status of ["archived", "expired", "conflicted", "pendingReview"] as const) {
  assert.deepEqual(suggestAudiencePersonas({ ...base, audiences: [], assets: [{ ...asset, status }] }), [])
}
for (const change of [{ title: "销售报告" }, { kind: "competitor" as const }, { subjectName: "其他主体" }]) {
  assert.deepEqual(suggestAudiencePersonas({ ...base, audiences: [], assets: [{ ...asset, ...change }] }), [])
}
const edited = { ...buyer, status: "confirmed" as const, name: "采购主管", criteria: "按期交付", avatar: "retail" as const }
// Both fixtures are real static WebP images (lossy and lossless).
const portrait = "data:image/webp;base64,UklGRjYAAABXRUJQVlA4ICoAAADwAQCdASoQABAAAUAmJaACdLoB+AAETAAA/ug4v/jdkKh9vP/fegN4GAA="
const existingEngineer = normalizeAudiencePersonas([{ ...edited, avatar: "engineer", name: "软件工程师", portraitDataUrl: portrait }])[0]
assert.equal(existingEngineer.avatar, "engineer")
assert.equal(existingEngineer.portraitDataUrl, portrait)
assert.equal(normalizeAudiencePersonas([{ name: "软件工程师" }])[0].avatar, "developer")
assert.equal(validPersonaPortrait(portrait), portrait)
assert.ok(validPersonaPortrait("data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvD8ADAAfQvB51tf+BiOh/AAA="))
for (const invalid of ["https://example.org/avatar.webp", "data:image/svg+xml;base64,AAAA",
  "data:image/webp;base64," + Buffer.from("<svg></svg>").toString("base64"), portrait.slice(0, -4),
  "data:image/webp;base64," + "A".repeat(PERSONA_PORTRAIT_MAX_LENGTH)]) {
  assert.equal(validPersonaPortrait(invalid), undefined)
  assert.equal(normalizeAudiencePersonas([{ ...edited, portraitDataUrl: invalid }])[0].portraitDataUrl, undefined)
}
const illustrated = normalizeClientKnowledgeBase({ ...merged, audiencePersonas: [{ ...edited, portraitDataUrl: portrait }] }, scope)
assert.equal(illustrated.audiencePersonas?.[0].portraitDataUrl, portrait)
assert.ok(!JSON.stringify(withoutAudiencePersonas(illustrated)).includes(portrait))
assert.ok(!("audiencePersonas" in withoutAudiencePersonas(illustrated)))
assert.equal(illustrated.audiencePersonas?.[0].portraitDataUrl, portrait)
const saved = normalizeClientKnowledgeBase({ ...merged, audiencePersonas: [edited, suggestions[1]] }, scope)
assert.deepEqual(saved.audiencePersonas?.[0], edited)
assert.deepEqual(suggestAudiencePersonas(saved), [])
const retried = mergeApprovedKnowledgeCandidates({ knowledgeBase: saved, candidates, files: [], importId: "test", ...scope })
assert.deepEqual(retried.knowledgeBase.audiencePersonas, saved.audiencePersonas)
assert.equal(requireConfirmedAudiencePersona(saved.audiencePersonas, buyer.id), saved.audiencePersonas?.[0])
for (const id of [null, undefined, ""]) assert.equal(requireConfirmedAudiencePersona(saved.audiencePersonas, id), undefined)
for (const id of [suggestions[1].id, true, {}, "other"]) {
  assert.throws(() => requireConfirmedAudiencePersona(saved.audiencePersonas, id), /所选用户画像无效/)
}
assert.ok(!formatAudiencePersona(edited).includes("访谈.docx"))
assert.match(formatAudiencePersona(edited), /采购主管[\s\S]+按期交付/)
assert.equal(formatAudiencePersona(previous[1]), "工程师")
const verbose = formatAudiencePersona({ ...buyer, context: "甲".repeat(4000), needs: "乙".repeat(4000), criteria: "丙".repeat(4000) })
assert.ok(verbose.length <= 800 && verbose.includes("丙"))
const full = Array.from({ length: MAX_AUDIENCE_PERSONAS }, (_, index) => ({ ...edited, id: String(index), name: String(index) }))
assert.deepEqual(suggestAudiencePersonas({ ...base, audiencePersonas: full }), [])
assert.equal(normalizeAudiencePersonas([undefined, {}, edited, edited]).length, 1)
const portraitRoot = new URL("../public/personas/", import.meta.url)
const portraitFiles = (await readdir(portraitRoot)).filter(name => name.endsWith(".webp")).sort()
assert.deepEqual(portraitFiles, PERSONA_AVATARS.map(item => item.key + ".webp").sort())
for (const file of portraitFiles) {
  const bytes = await readFile(new URL(file, portraitRoot))
  assert.equal(bytes.toString("ascii", 0, 4), "RIFF", file)
  assert.equal(bytes.toString("ascii", 8, 12), "WEBP", file)
}
console.log("PASS audience personas: legacy data, reviewed sources, subject isolation, edited cards, avatar choices, and confirmed writing context")
