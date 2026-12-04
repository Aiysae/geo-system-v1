import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
const imported = await import('../src/lib/agent/action-catalog')
const { AGENT_ACTIONS, parseAgentActionInput, estimateAgentAction } = ('default' in imported ? imported.default : imported) as typeof import('../src/lib/agent/action-catalog')
const base = { clientId: 'fixture', requestId: 'alignment_fixture_0001', ourBrand: '测试', questions: ['问题'], models: ['doubao'] }
const all = ['doubao', 'deepseek', 'qwen', 'kimi', 'ernie', 'hunyuan', 'zhipu']
assert.doesNotThrow(() => parseAgentActionInput('penetration.run', { ...base, models: all }))
const sampled = parseAgentActionInput('penetration.run', { ...base, samplesPerQuestion: 3 })
assert.equal(estimateAgentAction('penetration.run', sampled).units, 3)
assert.doesNotThrow(() => parseAgentActionInput('penetration.run', { ...base, operation: 'model_rerun', rerunMode: 'compare' }))
assert.throws(() => parseAgentActionInput('penetration.run', { ...base, operation: 'model_rerun', models: all }))
assert.equal(estimateAgentAction('penetration.run', { ...sampled, slotSelection: [{ model: 'doubao', questionIndex: 1 }] }).units, 1)
const names = new Set(AGENT_ACTIONS.map(a => a.name as string))
for (const name of ['video.list','video.run','video.get','video.update','video.delete','video.image.run','penetration.history.list','penetration.history.get','penetration.history.delete','penetration.share.list','penetration.share.create','penetration.share.delete','penetration.exclusions.update','penetration.rerun.decide','article.batch.retry','article.batch.restart','publishing.local.read','publishing.local.run','publishing.local.asset.upload','publishing.local.asset.import']) assert.ok(names.has(name), name)
const cli = await fs.readFile('cli/shitu-geo.mjs','utf8')
const aliases = [...cli.matchAll(/\["[^"\n]+:[^"\n]+", "([^"\n]+)"\]/g)].map(m=>m[1])
for(const action of AGENT_ACTIONS.filter(a=>!a.deprecated)) assert.ok(aliases.includes(action.name), `Missing CLI alias: ${action.name}`)
console.log('Agent alignment contracts passed.')
