import test from 'node:test'
import assert from 'node:assert/strict'
import { officialRolloutEnabled as open } from '../../src/lib/publishing-rollout.ts'
test('closed by default, malformed rules do not broaden a pilot', () => {
  for (const cfg of ['', '{', 'null', '[]', '{"douyin":{"mode":"all","clients":[]}}', '{"douyin":{"mode":"off"}}']) assert.equal(open('douyin','c','u',cfg),false)
})
test('pilot binds both owner and customer, does not enable another platform', () => {
  const cfg = JSON.stringify({douyin:{mode:'pilot',clients:[{clientId:'c',ownerId:'u'}]}})
  assert.equal(open('douyin','c','u',cfg),true)
  for(const args of [['douyin','c','b'],['douyin','other','u'],['other','c','u']]) assert.equal(open(...args,cfg),false)
})
test('all still requires a concrete owner/customer/provider', () => {
  const cfg='{"douyin":{"mode":"all"}}'
  assert.equal(open('douyin','c','u',cfg),true)
  assert.equal(open('douyin','c',undefined,cfg),false)
  assert.equal(open('__proto__','c','u',cfg),false)
})
