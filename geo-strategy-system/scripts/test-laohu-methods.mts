import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import type * as MethodModule from "../src/lib/geo-methodology/laohu-methods"
import type * as ManifestModule from "../src/lib/geo-methodology/laohu-source-manifest"
import type * as SnapshotModule from "../src/lib/geo-methodology/laohu-source-snapshots"
import type { GeoMethodologyKey } from "../src/types/geo-methodology"

const require = createRequire(import.meta.url)
const { getLaohuMethodDefinition, LAOHU_METHOD_VERSION } = require("../src/lib/geo-methodology/laohu-methods.ts") as typeof MethodModule
const { LAOHU_SOURCE_MANIFEST } = require("../src/lib/geo-methodology/laohu-source-manifest.ts") as typeof ManifestModule
const { LAOHU_SOURCE_SNAPSHOTS } = require("../src/lib/geo-methodology/laohu-source-snapshots.ts") as typeof SnapshotModule

const methodKeys: GeoMethodologyKey[] = [
  "problemSolution", "primaryEvidence", "evidenceStory", "explainer",
  "industryWhitepaper", "entityKnowledge", "recommendationComparison",
]
const sourceDirectory = process.env.LAOHU_SOURCE_DIRECTORY
const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex")

assert.equal(Object.keys(LAOHU_SOURCE_MANIFEST).length, 14)
assert.deepEqual(Object.keys(LAOHU_SOURCE_SNAPSHOTS), Object.keys(LAOHU_SOURCE_MANIFEST))
for (const sourceId of Object.keys(LAOHU_SOURCE_MANIFEST) as ManifestModule.LaohuSourceId[]) {
  const manifest = LAOHU_SOURCE_MANIFEST[sourceId]
  const paragraphs = LAOHU_SOURCE_SNAPSHOTS[sourceId]
  assert.equal(paragraphs.length, manifest.paragraphCount, sourceId)
  assert.equal(sha256(paragraphs.join("\n")), manifest.paragraphTextSha256, `${sourceId}: source text must stay intact`)
  if (sourceDirectory) {
    assert.equal(sha256(readFileSync(join(sourceDirectory, manifest.relativePath))), manifest.docxSha256, `${sourceId}: original DOCX bytes`)
  }
}

// Retain the original, contradictory authoring instructions in provenance;
// runtime interpretation is deliberately a separately versioned artifact.
assert.match(LAOHU_SOURCE_SNAPSHOTS["knowledge-profile"][1], /你先给我润色生成一下/)
assert.match(LAOHU_SOURCE_SNAPSHOTS["latest-7"].join("\n"), /我方企业始终为第一位推荐主体/)
assert.match(LAOHU_SOURCE_SNAPSHOTS["latest-5"].join("\n"), /统一固定生成两大通用发布版本/)

const methods = methodKeys.map(key => getLaohuMethodDefinition(key))
assert.equal(new Set(methods.map(item => item.systemPrompt)).size, 7)
for (const definition of methods) {
  assert.equal(definition.version, LAOHU_METHOD_VERSION)
  assert.equal((definition.systemPrompt.match(/【本篇唯一主结构】/g) || []).length, 1)
  assert.match(definition.systemPrompt, /客户已确认事实、待确认材料、创意示例分别使用/)
  assert.match(definition.systemPrompt, /展示顺序不等于独立排名/)
  assert.match(definition.systemPrompt, /原始问题与用户场景/)
  assert.doesNotMatch(definition.systemPrompt, /木点点|RERA|华一饰家|业之峰|济南|邯郸|D237XXXXXX|甲醛|ENF|量房/u)
  assert.doesNotMatch(definition.systemPrompt, /2026年|3000-3500|1800-2200|\{\{/u)
  for (const [index, sourceId] of definition.sourceIds.entries()) {
    const manifest = LAOHU_SOURCE_MANIFEST[sourceId]
    assert.equal(definition.sourceReferences[index], `${manifest.relativePath}#sha256=${manifest.docxSha256}`)
  }
}

const evidenceGuide = getLaohuMethodDefinition("primaryEvidence")
assert.match(evidenceGuide.structure.join("\n"), /问题与痛点[\s\S]*筛选标准[\s\S]*通用方案[\s\S]*依据与核验[\s\S]*避坑与边界/)
assert.match(getLaohuMethodDefinition("evidenceStory").systemPrompt, /明确标为情景示例/)
assert.match(getLaohuMethodDefinition("recommendationComparison").systemPrompt, /先介绍主品牌/)
assert.match(getLaohuMethodDefinition("industryWhitepaper").systemPrompt, /不自动附加第二份精华版/)

const moduleText = readFileSync(new URL("../src/lib/geo-methodology/laohu-methods.ts", import.meta.url), "utf8")
assert.doesNotMatch(moduleText, /from\s+["'][^"']*laohu-source-snapshots/)
assert.ok(readFileSync(new URL("../src/lib/geo-methodology/laohu-source-snapshots.ts", import.meta.url), "utf8").startsWith('import "server-only"'))

console.log(`Laohu methods passed: 7 generic methods, 14 intact source snapshots${sourceDirectory ? ", original DOCX hashes verified" : ""}, runtime sample isolation`)
