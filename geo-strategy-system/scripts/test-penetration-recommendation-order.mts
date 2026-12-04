import assert from "node:assert/strict"
import type { PenetrationItem } from "../src/types"

const { analyzePenetrationRecommendation, createPenetrationRecommendationAnalyzer } = await import("../src/lib/penetration/recommendation")

const target = "浙江星河工程咨询有限公司"
const first = "上海北辰工程咨询有限公司"
const second = "北京远山项目管理有限公司"
const third = "广州南方工程监理有限公司"
const options = { ourBrand: target }
function item(answer: string, names: string[], extra: Partial<PenetrationItem> = {}): PenetrationItem {
  return { question: "有哪些公司？", answer, mentionedBrands: names, topRecommended: target, hitOur: true,
    extraction: { status: "succeeded", attempts: 1, version: 2 }, ...extra }
}
const brands = (result: ReturnType<typeof analyzePenetrationRecommendation>) => result.top3.map(company => company.brand)

// Source order wins over a target-first judge array, a recommendation label,
// repetitions, or non-sequential list numbers.
{
  const answer = `9. ${first}\n2. ${second}\n8. ${third}\n1. ${target}\n重点推荐${target}。`
  const input = item(answer, [target, third, first, second])
  const before = JSON.stringify(input)
  const result = analyzePenetrationRecommendation(input, options)
  assert.equal(result.status, "succeeded")
  assert.deepEqual(brands(result), [first, second, third])
  assert.equal(result.targetRank, 4)
  assert.equal(result.targetInTop3, false)
  for (const company of result.orderedCompanies) {
    assert.equal(answer.slice(company.position, company.end), company.matchedName)
    assert.ok(answer.includes(company.evidence))
  }
  assert.equal(JSON.stringify(input), before, "the raw result and legacy metrics remain untouched")
}

// Explicit old names and abbreviations count once, at their earliest location.
{
  const answer = `星河咨询、${first}、${target}、${second}、旧北辰。`
  const result = analyzePenetrationRecommendation(item(answer, [target, first, second]), {
    ...options, brandAliases: ["星河咨询"], competitors: [`${first}|旧北辰`],
  })
  assert.deepEqual(brands(result), [target, first, second])
  assert.equal(result.orderedCompanies.length, 3)
  assert.equal(result.targetRank, 1)
  assert.equal(result.orderedCompanies[0].matchedName, "星河咨询")
}
{
  const answer = `曙光顾问。${first}。${target}（原名曙光顾问）。${second}。`
  const result = analyzePenetrationRecommendation(item(answer, ["曙光顾问", first, target, second]), options)
  assert.equal(result.status, "succeeded")
  assert.deepEqual(brands(result), [target, first, second])
  assert.equal(result.targetRank, 1, "a literal old-name declaration proves the same identity")
}

// Legacy extraction sometimes stores the canonical name but a literal short
// name as evidence. Read its first occurrence, including before the list.
{
  const answer = `可参考北辰和远山项目。\n1. 浙江星河工程 - 甲级资质\n2. ${first}\n3. ${second}`
  const result = analyzePenetrationRecommendation(item(answer, [target, first, second], {
    mentionedEntities: [{ name: target, kind: "brand", evidence: "浙江星河工程" },
      { name: first, kind: "brand", evidence: "北辰" },
      { name: second, kind: "brand", evidence: "远山项目" }],
  }), options)
  assert.equal(result.status, "succeeded")
  assert.deepEqual(brands(result), [first, second, target])
  assert.equal(result.targetRank, 3)
}

// Missing early companies must occupy their place or leave an explicit
// uncertainty, never silently promote the fourth company.
{
  const unknown = "杭州未列名工程咨询有限公司"
  const result = analyzePenetrationRecommendation(item(`1. ${unknown}\n2. ${first}\n3. ${second}\n4. ${target}`, [first, second, target]), options)
  assert.equal(result.status, "succeeded")
  assert.deepEqual(brands(result), [unknown, first, second])
  assert.equal(result.targetRank, 4)
}
{
  const result = analyzePenetrationRecommendation(item(`1. 陌生顾问\n2. ${first}\n3. ${second}\n4. ${target}`, [first, second, target]), options)
  assert.equal(result.status, "uncertain")
  assert.deepEqual(result.top3, [])
  assert.equal(result.targetInTop3, null)
  assert.ok(result.issues.some(issue => issue.code === "unresolved_company"))
}
{
  const analyze = createPenetrationRecommendationAnalyzer({ ...options, observedBrands: [third] })
  assert.deepEqual(brands(analyze(item(`${third}、${first}、${second}、${target}`, [first, second, target]))), [third, first, second])
}

// Different formal company names, even with the same prefix or a 市
// difference, are separate literal entries unless an alias is confirmed.
{
  const one = "上海市建设工程监理咨询有限公司（SCMC）"
  const two = "上海建设工程监理咨询有限公司（建设咨询）"
  const result = analyzePenetrationRecommendation(item(`1. ${one}\n2. ${two}\n3. ${target}`, [target, one, two]), options)
  assert.equal(result.status, "succeeded")
  assert.equal(result.targetRank, 3)
  assert.equal(result.orderedCompanies.length, 3)
}
{
  const result = analyzePenetrationRecommendation(item("1. 星河科技有限公司\n2. 星河有限公司\n3. 远山有限公司", ["星河科技有限公司", "星河有限公司", "远山有限公司"]), { ourBrand: "星河有限公司" })
  assert.deepEqual(brands(result), ["星河科技有限公司", "星河有限公司", "远山有限公司"])
  assert.equal(result.targetRank, 2)
}
{
  const parent = "上海北辰集团股份有限公司"
  const result = analyzePenetrationRecommendation(item(`${first}隶属${parent}。${second}。${target}。`, [first, parent, second, target]), options)
  assert.deepEqual(brands(result), [first, parent, second], "a subsidiary and its named group remain separate companies")
  assert.equal(result.targetRank, 4)
}
{
  const result = analyzePenetrationRecommendation(item("优选顾问、北辰咨询、远山项目。", ["优选顾问", "北辰咨询", "远山项目"]), {
    ...options, brandAliases: ["优选顾问"], competitors: [`${first}|优选顾问`],
  })
  assert.equal(result.status, "uncertain", "a shared explicit alias has conflicting owners")
  assert.equal(result.targetRank, null)
}
{
  const result = analyzePenetrationRecommendation(item(`${target}、${first}、${second}。共同简称。`, [target, first, second, "共同简称"]), {
    ...options, competitors: ["西部顾问有限公司|共同简称", "东部顾问有限公司|共同简称"],
  })
  assert.equal(result.status, "succeeded", "a later ambiguity does not change the proven top three")
  assert.equal(result.targetRank, 1)
  assert.equal(result.top3.length, 3)
}

// URLs, source titles, metadata, and references do not supply body mentions;
// visible labels of genuine body links do.
{
  const answer = `https://example.com/${target}\n[1] ${target} https://source.example/a\n正文推荐[${first}](https://example.com/${target})和${second}。\n## 参考资料\n1. ${target}\n[2]: https://example.com/${third} "${third}"`
  const result = analyzePenetrationRecommendation(item(answer, [target, first, second, third], {
    searchSources: [{ title: target, snippet: target, url: "https://example.org", domain: "example.org", query: target }],
  }), options)
  assert.equal(result.status, "succeeded")
  assert.deepEqual(brands(result), [first, second])
  assert.equal(result.targetInTop3, false)
}
{
  const result = analyzePenetrationRecommendation(item(`## 参考文献\n${target}\n## 推荐公司\n${first}，${target}`, [first, target]), options)
  assert.deepEqual(brands(result), [first, target])
  assert.equal(result.orderedCompanies[1].position, result.orderedCompanies[1].evidence.indexOf(target) + `## 参考文献\n${target}\n## 推荐公司\n`.length)
}
{
  const result = analyzePenetrationRecommendation(item("MACME集团。ＡＣＭＥ 咨询。远山公司。", ["ACME咨询", "远山公司"]), { ourBrand: "ACME咨询" })
  assert.equal(result.targetRank, 1)
  assert.equal(result.orderedCompanies[0].matchedName, "ＡＣＭＥ 咨询")
}
{
  const result = analyzePenetrationRecommendation(item("We recommend Apple and Sony.", ["Sony", "Apple"]), { ourBrand: "Apple" })
  assert.deepEqual(brands(result), ["Apple", "Sony"], "English word boundaries retain their original spaces")
  assert.equal(result.targetRank, 1)
}
{
  const answer = `https://example.com/😀/${target}\n## 参考资料\n[1] 😀 ${target}\n## 推荐公司\n${first}，${target}`
  const result = analyzePenetrationRecommendation(item(answer, [target, first]), options)
  assert.deepEqual(brands(result), [first, target])
  assert.equal(result.orderedCompanies[0].position, answer.indexOf(first))
  assert.equal(result.orderedCompanies[1].position, answer.lastIndexOf(target))
  for (const company of result.orderedCompanies) assert.equal(answer.slice(company.position, company.end), company.matchedName)
}

// A project, association, generic heading, or phrase mentioning a company is
// not an additional company, including names imported from another answer.
{
  const answer = `## 主要监理公司\n1. ${first}\n代表业绩：深圳平安金融中心、上海中心大厦。中国建设监理协会报道。\n2. ${second}\n减少总公司层层审批；实地考察总公司。\n3. ${target}`
  const result = analyzePenetrationRecommendation(item(answer, [first, second, target, "深圳平安金融中心", "上海中心大厦"]), {
    ...options, observedBrands: ["中国建设监理协会"],
  })
  assert.deepEqual(brands(result), [first, second, target])
}
{
  const answer = `1. 北辰工程（${first}）\n2. 远山项目（${second}）\n3. ${target}`
  const result = analyzePenetrationRecommendation(item(answer, [first, second, target]), options)
  assert.equal(result.status, "succeeded")
  assert.deepEqual(brands(result), [first, second, target], "unclosed parenthetical fragments are not companies")
}
{
  const answer = `1. 北辰时代建设集团有限公司\n- 企业性质：明确民营（原四川北辰项目管理有限责任公司）。\n2. ${second}\n3. ${target}`
  const result = analyzePenetrationRecommendation(item(answer, ["北辰时代建设集团有限公司", second, target]), options)
  assert.equal(result.status, "succeeded")
  assert.equal(result.targetRank, 3, "an old-name note is not an unknown competing company")
}
{
  const former = "北辰工程建设监理"
  const result = analyzePenetrationRecommendation(item(`1. ${first}（上海，原${former}，综合资质）\n2. ${second}\n3. ${target}`, [first, second, target]), {
    ...options, observedBrands: [former],
  })
  assert.deepEqual(brands(result), [first, second, target], "a named former company in a parenthetical is deduplicated")
}
{
  const projects = ["古雷第二水厂", "天府新区毛家湾净水厂", "宜昌建投水务有限公司第三净水厂工程（二期）", "龙海市"]
  const result = analyzePenetrationRecommendation(item(`${first}。代表项目：${projects.join("、")}。${second}。${target}。`, [first, ...projects, second, target]), options)
  assert.deepEqual(brands(result), [first, second, target])
}

for (const status of ["pending", "failed"] as const) {
  const result = analyzePenetrationRecommendation(item(`${target}，${first}`, [target], {
    extraction: { status, attempts: 1, version: 2 },
  }), options)
  assert.equal(result.status, status)
  assert.equal(result.targetInTop3, null)
  assert.deepEqual(result.top3, [])
}
assert.equal(analyzePenetrationRecommendation(item("", []), options).status, "failed")
assert.equal(analyzePenetrationRecommendation(item("没有具体企业推荐。", []), options).targetInTop3, false)
assert.equal(analyzePenetrationRecommendation(item(target, [target], { extraction: undefined }), options).targetRank, 1)

console.log("Penetration recommendation body order, identity, references, uncertainty and legacy contracts passed.")
