import assert from "node:assert/strict"
const knowledgeModule = await import("../src/lib/client-knowledge-base") as typeof import("../src/lib/client-knowledge-base") & { default?: typeof import("../src/lib/client-knowledge-base") }
const { normalizeClientKnowledgeBase } = knowledgeModule.default ?? knowledgeModule
const materialModule = await import("../src/lib/premium-site/builder-materials") as typeof import("../src/lib/premium-site/builder-materials") & { default?: typeof import("../src/lib/premium-site/builder-materials") }
const { builderSourceOptions } = materialModule.default ?? materialModule
const generationModule = await import("../src/lib/premium-site/builder-generation") as typeof import("../src/lib/premium-site/builder-generation") & { default?: typeof import("../src/lib/premium-site/builder-generation") }
const { parseGeneratedSite, validateBuilderLayout, validateBuilderFeatures } = generationModule.default ?? generationModule
const typeModule = await import("../src/lib/premium-site/types") as typeof import("../src/lib/premium-site/types") & { default?: typeof import("../src/lib/premium-site/types") }
const { defaultLayout, defaultSiteFeatures } = typeModule.default ?? typeModule
const imageModule = await import("../src/lib/premium-site/image-references") as typeof import("../src/lib/premium-site/image-references") & { default?: typeof import("../src/lib/premium-site/image-references") }
const { siteImageIds, visibleSiteImageIds } = imageModule.default ?? imageModule
const satelliteModule = await import("../src/lib/premium-site/satellites") as typeof import("../src/lib/premium-site/satellites") & { default?: typeof import("../src/lib/premium-site/satellites") }
const { satelliteDraft } = satelliteModule.default ?? satelliteModule
import type { SourceOption } from "../src/lib/premium-public/types"

const options: SourceOption[] = [
  { assetId: "identity", version: "1".repeat(64), title: "企业介绍", text: "测试企业提供工程监理与总部项目支持。" },
  { assetId: "case", version: "2".repeat(64), title: "客户案例", text: "测试企业承担某项目监理，项目在建。" },
]
const section = (body = "测试企业围绕工程建设需求提供工程监理服务，由总部协调项目人员与专业支持。") => ({ body, sourceIds: ["identity"] })
const output = {
  theme: "editorial", nav: ["home", "products", "cases", "news", "about", "contact"],
  sections: { intro: section(), products: section(), cases: { body: "", sourceIds: [] }, about: section() },
  pages: ["service", "support", "faq", "about"].map(slug => ({ slug, title: "项目服务介绍", description: "了解监理服务和合作条件。",
    body: "测试企业根据项目情况组织工程监理服务。项目启动前可通过咨询入口沟通工程类型与工作范围，由双方结合实际需要确认合作安排。", kind: "service", sourceIds: ["identity"] })),
}
const generated = parseGeneratedSite(output, options, null, { ...defaultLayout, features: { ...defaultSiteFeatures } })
assert.equal(generated.layout.pages?.length, 4)
assert.deepEqual(generated.fieldSources.pages?.faq, [{ assetId: "identity", version: options[0].version }])
assert.notEqual(generated.layout.intro, options[0].text, "new content is coherent prose, not only exact excerpts")
assert.equal(generated.layout.nav.find(item => item.key === "cases")?.visible, false)
assert.throws(() => parseGeneratedSite({ ...output, pages: output.pages.map(page => ({ ...page, sourceIds: ["private"] })) }, options, null, defaultLayout))
assert.throws(() => parseGeneratedSite({ ...output, sections: { ...output.sections, cases: section("虚构客户案例") } }, options, null, defaultLayout))
assert.throws(() => parseGeneratedSite({ ...output, pages: output.pages.slice(0, 3) }, options, null, defaultLayout))
assert.throws(() => validateBuilderLayout({ ...generated.layout, pages: generated.layout.pages!.map(page => ({ ...page, slug: "../private" })) }))
assert.throws(() => validateBuilderLayout({ ...generated.layout, officialUrl: "javascript:alert(1)" }))
assert.throws(() => validateBuilderFeatures({ ...defaultSiteFeatures, unknown: true }))

const image = (id: number) => ({ assetId: "amia_" + id.toString(16).padStart(32, "0"), alt: `企业图片 ${id}` })
const pictures = { logo: image(1), hero: image(2), products: image(3), cases: image(4), about: image(5) }
const pictured = validateBuilderLayout({ ...generated.layout, images: pictures,
  pages: generated.layout.pages!.map((page, index) => ({ ...page, image: image(index + 6) })) })
assert.deepEqual(pictured.images, pictures)
assert.deepEqual(pictured.pages?.[0].image, image(6))
assert.deepEqual(validateBuilderLayout(pictured), pictured, "uploaded image descriptors survive draft/publication validation")
const satellitePage = { ...pictured.pages![0], slug: "hangzhou", kind: "city" as const,
  title: "杭州服务站", body: "服务介绍。".repeat(650), image: image(10) }
const child = satelliteDraft({ version: 2, layout: pictured, sources: generated.fieldSources.intro,
  field_sources: { ...generated.fieldSources, pages: { ...generated.fieldSources.pages, hangzhou: generated.fieldSources.intro } } }, satellitePage)
assert.equal(child.layout.intro, satellitePage.description)
assert.equal(child.layout.pages![0].body, satellitePage.body, "the independent site retains the whole source page")
assert.equal(child.layout.products.length, 3000)
assert.equal(child.layout.pages![0].kind, "service", "the source becomes a detail page inside its own independent site")
assert.equal(child.layout.features?.cities, false)
assert.equal(child.layout.features?.thirdParty, false)
assert.deepEqual(child.layout.images, { logo: image(1), hero: image(10), about: image(5) })
assert.deepEqual(child.fieldSources.intro, generated.fieldSources.intro)
assert.deepEqual(child.fieldSources.pages!.hangzhou, generated.fieldSources.intro)
assert.deepEqual(child.sources, generated.fieldSources.intro)
assert.deepEqual(pictured.images, pictures, "copying an independent site leaves the source draft untouched")
assert.throws(() => satelliteDraft({ version: 1, layout: pictured, sources: [],
  field_sources: { intro: [], products: [], cases: [], about: [] } }, satellitePage), /资料依据/)
assert.throws(() => satelliteDraft({ version: 1, layout: pictured, sources: generated.fieldSources.intro,
  field_sources: generated.fieldSources }, pictured.pages![0]), /城市或第三方/)
for (const invalid of ["https://example.invalid/photo.png", "data:image/png;base64,AAAA", "../private", "amia_" + "z".repeat(32)]) {
  assert.throws(() => validateBuilderLayout({ ...pictured, images: { hero: { assetId: invalid, alt: "图片" } } }))
  assert.throws(() => validateBuilderLayout({ ...pictured,
    pages: [{ ...pictured.pages![0], image: { assetId: invalid, alt: "图片" } }] }))
}
assert.throws(() => validateBuilderLayout({ ...pictured, images: { hero: { ...image(2), url: "https://example.invalid/photo.png" } } }))
assert.throws(() => validateBuilderLayout({ ...pictured, images: { unknown: image(1) } }))
const regenerated = parseGeneratedSite({ ...output,
  pages: output.pages.map((page, index) => index === 1 ? { ...page, slug: "support-new" } : page) }, options, null, pictured)
assert.deepEqual(regenerated.layout.images, pictures, "whole-site generation keeps manually uploaded section images")
assert.deepEqual(regenerated.layout.pages?.find(page => page.slug === "service")?.image, image(6))
assert.equal(regenerated.layout.pages?.find(page => page.slug === "support-new")?.image, undefined,
  "a renamed generated page does not inherit another page's image")
const sectionRegenerated = parseGeneratedSite({ sections: { products: section("重新整理后的产品与服务介绍。") } }, options, "products", pictured)
assert.deepEqual(sectionRegenerated.layout.images, pictures)
assert.deepEqual(sectionRegenerated.layout.pages, pictured.pages)

const visibilityLayout = validateBuilderLayout({ ...pictured, nav: defaultLayout.nav,
  pages: ["service", "case", "about", "faq", "city", "third-party"].map((kind, index) => ({
    ...generated.layout.pages![0], kind, slug: `picture-${kind}`, image: image(index + 6),
  })) })
assert.equal(siteImageIds(visibilityLayout).length, 11)
assert.deepEqual(visibleSiteImageIds(visibilityLayout), Array.from({ length: 9 }, (_, index) => image(index + 1).assetId),
  "disabled city and third-party pages do not expose their image files")
const hiddenSections = { ...visibilityLayout,
  nav: visibilityLayout.nav.map(item => ["products", "cases", "about"].includes(item.key) ? { ...item, visible: false } : item) }
assert.deepEqual(visibleSiteImageIds(hiddenSections), [image(1).assetId, image(2).assetId, image(9).assetId],
  "hidden sections remove both section and corresponding detail-page image access")
assert.equal(visibleSiteImageIds({ ...visibilityLayout,
  features: { ...defaultSiteFeatures, cities: true, thirdParty: true } }).length, 11)
assert.deepEqual(siteImageIds({ ...defaultLayout, images: { logo: image(1), hero: image(1) } }), [image(1).assetId])

const city = { ...output.pages[0], slug: "city-hangzhou", kind: "city" }
assert.throws(() => parseGeneratedSite({ ...output, pages: [...output.pages, city] }, options, null, defaultLayout))
const cityLayout = parseGeneratedSite({ ...output, pages: [...output.pages, city] }, options, null,
  { ...defaultLayout, features: { ...defaultSiteFeatures, cities: true } })
assert.equal(cityLayout.layout.pages?.length, 5)
assert.throws(() => parseGeneratedSite(output, options, null, { ...defaultLayout, features: { ...defaultSiteFeatures, thirdParty: true } }))

const legacy = parseGeneratedSite({ theme: "plain", nav: output.nav,
  sections: { intro: [{ assetId: "identity", quote: options[0].text }], products: [], cases: [], about: [] } }, options, null, defaultLayout)
assert.equal(legacy.layout.intro, options[0].text)
assert.equal(legacy.layout.pages, undefined)
assert.throws(() => parseGeneratedSite({ sections: { products: [] } }, options, "products", legacy.layout))

const kb = normalizeClientKnowledgeBase({ assets: [
  { id: "identity", kind: "identity", title: "企业介绍", content: options[0].text, status: "provided" },
  { id: "case", kind: "case", title: "杭州项目监理", content: options[1].text, status: "provided" },
  { id: "private", kind: "product", title: "内部备注", content: "PRIVATE_MATERIAL_SENTINEL", status: "provided" },
  { id: "boundary", kind: "boundary", title: "待改善事项", content: "内部组织情况", status: "provided" },
] }, { subjectName: "测试企业", subjectType: "brand" })
const catalog = { name: "测试企业", kb, options: new Map([...options, { assetId: "private", version: "3".repeat(64), title: "内部备注", text: "PRIVATE_MATERIAL_SENTINEL" }].map(item => [item.assetId, item])), versions: {} as never }
const automatic = builderSourceOptions(catalog)
assert.deepEqual(automatic.map(item => item.assetId), ["identity", "case"])
assert.ok(!JSON.stringify(automatic).includes("PRIVATE_MATERIAL_SENTINEL"))
assert.deepEqual(builderSourceOptions(catalog, [{ assetId: "identity", version: options[0].version }]).map(item => item.assetId), ["identity"])
console.log("PASS site prose/pages provenance, image reference validation and visibility, picture retention on regeneration, feature/page validation, legacy excerpt compatibility, private-source exclusion and manual subset")
