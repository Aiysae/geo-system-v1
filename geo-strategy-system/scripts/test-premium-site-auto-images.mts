import assert from "node:assert/strict"
import type { SiteLayout } from "../src/lib/premium-site/types"
import type { AutomaticImageCandidate } from "../src/lib/premium-site/auto-images"

const selectionModule = await import("../src/lib/premium-site/auto-images") as typeof import("../src/lib/premium-site/auto-images") & { default?: typeof import("../src/lib/premium-site/auto-images") }
const typeModule = await import("../src/lib/premium-site/types") as typeof import("../src/lib/premium-site/types") & { default?: typeof import("../src/lib/premium-site/types") }
const { selectAutomaticSiteImages } = selectionModule.default ?? selectionModule
const { defaultLayout } = typeModule.default ?? typeModule
const candidate = (key: string, name: string, changes: Partial<AutomaticImageCandidate> = {}): AutomaticImageCandidate => ({
  key, originalName: name, description: "", width: 1200, height: 800, sourceRefs: [], ...changes,
})
const layout: SiteLayout = { ...defaultLayout, intro: "液压支架工厂与生产车间", products: "液压支架与机械设备", cases: "杭州项目施工现场", about: "公司总部和团队",
  pages: [
    { slug: "hydraulic", title: "液压支架", description: "机械产品介绍", body: "产品正文", kind: "service" },
    { slug: "hangzhou-case", title: "杭州施工项目", description: "项目现场", body: "案例正文", kind: "case" },
    { slug: "shanghai-city", title: "上海服务", description: "上海地区服务", body: "地区正文", kind: "city" },
  ] }
const candidates = [
  candidate("logo", "企业Logo.png", { width: 300, height: 300 }),
  candidate("factory", "工厂生产车间.jpg"),
  candidate("product", "液压支架产品.jpg"),
  candidate("case", "杭州项目施工现场.jpg"),
  candidate("office", "公司总部团队.jpg"),
]
const before = JSON.stringify(layout)
const result = selectAutomaticSiteImages(layout, candidates)
const chosen = new Map(result.selected.map(item => [item.target, item.candidate.key]))
assert.equal(chosen.get("logo"), "logo")
assert.equal(chosen.get("hero"), "factory")
assert.equal(chosen.get("products"), "product")
assert.equal(chosen.get("cases"), "case")
assert.equal(chosen.get("about"), "office")
assert.equal(chosen.get("page:hydraulic"), "product")
assert.equal(chosen.get("page:hangzhou-case"), "case")
assert.equal(chosen.has("page:shanghai-city"), false, "disabled city page is not assigned")
assert.equal(JSON.stringify(layout), before, "selection must not mutate the draft")

const manual = { assetId: "amia_" + "f".repeat(32), alt: "客户手动上传" }
const manualLayout: SiteLayout = { ...layout, images: { hero: manual, logo: manual }, pages: layout.pages!.map(page => ({ ...page, image: manual })) }
const preserved = selectAutomaticSiteImages(manualLayout, candidates)
assert.ok(preserved.unchanged.some(item => item.target === "hero"))
assert.ok(preserved.unchanged.some(item => item.target === "logo"))
assert.ok(preserved.unchanged.some(item => item.target === "page:hydraulic"))
assert.ok(!preserved.selected.some(item => ["hero", "logo", "page:hydraulic", "page:hangzhou-case"].includes(item.target)))

const unsafe = [candidate("poster", "企业Logo海报.png"), candidate("private", "内部公司团队.jpg"),
  candidate("generated", "真实工厂.png", { generated: true }), candidate("placeholder", "产品效果图.jpg"),
  candidate("tiny", "产品.png", { width: 20, height: 20 })]
assert.equal(selectAutomaticSiteImages(layout, unsafe).selected.length, 0)
assert.equal(selectAutomaticSiteImages(layout, []).selected.length, 0)
assert.ok(selectAutomaticSiteImages(layout, []).missing.some(item => item.target === "logo"))
assert.equal(selectAutomaticSiteImages(layout, [candidate("unknown", "image001.jpg")]).selected.length, 0, "unknown images are not used as arbitrary filler")
const logoMention = selectAutomaticSiteImages(layout, [candidate("photo", "工厂生产车间.jpg", { description: "工厂车间门口印有企业 Logo" })])
assert.ok(!logoMention.selected.some(item => item.target === "logo"), "mentioning a logo within a photo does not make the whole photo a logo")
assert.ok(logoMention.selected.some(item => item.target === "hero"))
const namedProduct = selectAutomaticSiteImages(layout, [candidate("named-product", "液压支架.jpg")])
assert.ok(namedProduct.selected.some(item => item.target === "page:hydraulic"), "specific product words can match without a generic product filename")
assert.ok(!namedProduct.selected.some(item => item.target === "cases"), "product photos are not relabelled as customer cases")
const hidden: SiteLayout = { ...layout, nav: layout.nav.map(item => item.key === "cases" ? { ...item, visible: false } : item) }
assert.ok(selectAutomaticSiteImages(hidden, candidates).selected.every(item => item.target !== "cases" && item.target !== "page:hangzhou-case"))
assert.deepEqual(selectAutomaticSiteImages(layout, candidates).selected.map(item => [item.target, item.candidate.key]),
  selectAutomaticSiteImages(layout, [...candidates].reverse()).selected.map(item => [item.target, item.candidate.key]), "matching is deterministic")
console.log("PASS auto images: contextual matching, explicit logo, manual preservation, missing fallback, generated/private/poster exclusion, page visibility and deterministic selection")
