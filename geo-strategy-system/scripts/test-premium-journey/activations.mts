// Run through bash scripts/test-premium-journey.sh --activations (disposable local DB only).
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { openSync, closeSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import { checkLegacyMigration } from './activation-legacy.mjs'
assert.match(path.basename(process.cwd()), /^geo-premium-journey\./)
assert.equal(new URL(process.env.DATABASE_URL!).hostname, '127.0.0.1')
assert.equal(new URL(process.env.DATABASE_URL!).pathname, '/geo_premium_journey')
const { createUser, createSession } = await import('../../src/lib/auth')
const { createWorkspaceClient } = await import('../../src/lib/workspace-store')
const { createTeam, saveTeamMember, saveTeamClientShare, deleteTeamClientShare, closeTeamStoreConnection } = await import('../../src/lib/team-store')
const { closeKvConnection } = await import('../../src/lib/kv')
const { paymentStorePool } = await import('../../src/lib/payment-store')
const { ensurePremiumSchema, reservePremiumOperation, releasePremiumOperation, getPremiumSubscription } = await import('../../src/lib/premium/store')
const db = paymentStorePool()
const evidence = process.env.PREMIUM_FIXTURE_EVIDENCE!
const probe = createServer().listen(0, '127.0.0.1')
await once(probe, 'listening')
const address = probe.address()
assert.ok(address && typeof address === 'object')
const origin = `http://127.0.0.1:${address.port}`
await new Promise<void>(r => probe.close(() => r()))
let next: ChildProcess | undefined
const passed: string[] = []
function pass(s: string) { passed.push(s); console.log('PASS', s) }
try {
  const admin = await createUser({ email: 'operator@fixture.invalid', password: 'FixtureAdminOnly-437!' })
  const member = await createUser({ email: 'member@fixture.invalid', password: 'FixtureMemberOnly-437!' })
  const outsider = await createUser({ email: 'outsider@fixture.invalid', password: 'FixtureOutsiderOnly-437!' })
  const cookies = { admin: 'geo_session=' + (await createSession(admin.id)).cookieValue,
    member: 'geo_session=' + (await createSession(member.id)).cookieValue }
  for (const [owner, id, name] of [[admin.id,'same-brand','管理员自有客户'],[admin.id,'paid-brand','管理员付费客户'],
    [member.id,'same-brand','成员共享客户'],[member.id,'paid-shared','成员付费共享客户'],[outsider.id,'hidden','未共享客户'],[admin.id,'legacy','历史付费客户'],[admin.id,'browser-brand','页面验收客户']] as const) {
    await createWorkspaceClient(owner, { id, name, ourBrand: name, industry: '本地验收' })
  }
  await checkLegacyMigration(db,admin.id)
  pass('旧版付费订阅升级后，合同、金额、剩余额度和消耗记录完全一致')
  const team = await createTeam({ ownerUserId: admin.id, name: '管理员验收团队' })
  await saveTeamMember({ teamId: team.id, operatorUserId: admin.id, userId: member.id, role: 'member', permissionKeys: ['article.view','article.execute'] })
  for (const clientId of ['same-brand','paid-shared']) await saveTeamClientShare({ teamId: team.id, operatorUserId: member.id,
    clientOwnerUserId: member.id, clientId, clientName: clientId, scope: 'all' })
  const log = openSync('fixture-next.log', 'a')
  next = spawn(process.execPath, ['node_modules/next/dist/bin/next','dev','--webpack','-H','127.0.0.1','-p',String(address.port)],
    { env: { ...process.env, NODE_ENV: 'development' }, stdio: ['ignore',log,log], detached: true })
  closeSync(log)
  for (let i=0;i<120;i++) { try { if ((await fetch(origin+'/api/desktop/health')).ok) break } catch {} await delay(500) }
  async function api(cookie: string, body: unknown, status = 200) {
    const r = await fetch(origin+'/api/admin/premium/activations', { method:'POST', headers: { cookie,'Content-Type':'application/json' }, body:JSON.stringify(body) })
    const data = await r.json(); assert.equal(r.status,status,JSON.stringify(data)); return data
  }
  const page = await fetch(origin+`/admin/users/${admin.id}/premium`, { headers: {cookie:cookies.admin} })
  assert.equal(page.status,200,'管理员自己的开通页面必须可访问')
  const html=await page.text()
  assert.ok(html.includes('管理员自有客户') && html.includes('成员共享客户') && html.includes('成员付费共享客户'))
  assert.ok(!html.includes('未共享客户'))
  const detail=await fetch(origin+`/admin/users/${admin.id}`, { headers:{cookie:cookies.admin} })
  assert.match(await detail.text(), /为该主账号的品牌开通 GEO 高级版/)
  pass('管理员入口、开通页面、自有和团队共享客户列表')
  const internal = { ownerUserId: member.id, clientId:'same-brand', contextUserId:admin.id, activationKind:'internal',
    requestId:'internal-one', activationNote:'公司内部验收使用', confirmed:true, paidCents:0 }
  await api('',internal,401); await api(cookies.member,internal,403)
  await api(cookies.admin,{...internal,ownerUserId:outsider.id,clientId:'hidden'},404)
  await api(cookies.admin,{...internal,activationNote:''},400)
  await api(cookies.admin,{...internal,paidCents:930000},400)
  await api(cookies.admin,{...internal,contractRef:'伪造合同'},400)
  const copies=await Promise.all(Array.from({length:8},()=>api(cookies.admin,internal)))
  assert.equal(new Set(copies.map(v=>v.subscription.id)).size,1)
  const shared = copies[0].subscription
  assert.equal(shared.scope.ownerUserId,member.id)
  assert.equal(shared.activationKind,'internal'); assert.equal(shared.paidCents,0)
  assert.equal(shared.contractRef,null); assert.equal(shared.paymentReference,null)
  assert.equal(shared.activationNote,'公司内部验收使用')
  assert.equal(shared.balances.credits.available,60000); assert.equal(shared.balances.news.available,200)
  assert.equal(shared.balances.commercial.available,7200)
  await api(cookies.admin,{...internal,requestId:'another'},409)
  await api(cookies.admin,{...internal,activationNote:'改变用途'},409)
  assert.equal((await db.query('SELECT count(*)::int AS n FROM geo_premium_subscriptions WHERE client_id<>\'legacy\'')).rows[0].n,1)
  pass('内部开通零收款、真实归属、八次并发只发一份额度、重复和篡改请求校验')
  const own = await api(cookies.admin,{...internal,ownerUserId:admin.id,requestId:'own-admin'})
  assert.notEqual(own.subscription.id,shared.id)
  pass('同名ID的管理员自有与成员共享客户额度相互独立')
  const paid = { ownerUserId:admin.id, clientId:'paid-brand', contractRef:'REAL-LOCAL-CONTRACT',paymentReference:'LOCAL-RECEIPT',
    termsVersion:'signed-9300',paidCents:930000,confirmed:true }
  await api(cookies.admin,{...paid,paidCents:0},400)
  const contract=await api(cookies.admin,paid)
  assert.equal(contract.subscription.activationKind,'paid-contract'); assert.equal(contract.subscription.paidCents,930000)
  assert.equal(contract.subscription.activationNote,null)
  const paidShared = await api(cookies.admin,{...paid,ownerUserId:member.id,clientId:'paid-shared',contextUserId:admin.id,
    contractRef:'SHARED-CONTRACT',paymentReference:'SHARED-RECEIPT'})
  assert.equal(paidShared.subscription.scope.ownerUserId,member.id)
  const retry=await api(cookies.admin,paid); assert.equal(retry.subscription.id,contract.subscription.id)
  const rows=(await db.query('SELECT activation_kind,paid_cents FROM geo_premium_subscriptions WHERE client_id<>\'legacy\' ORDER BY paid_cents')).rows
  assert.deepEqual(rows.map(r=>r.paid_cents),[0,0,930000,930000])
  pass('付费开通仍核对9300元、管理员和共享品牌均支持、内部与付费记录分开')
  const media=await fetch(origin+`/account/premium/same-brand/media?teamId=${team.id}`,{headers:{cookie:cookies.admin}})
  assert.equal(media.status,200); assert.match(await media.text(),/选择稿件|选购媒体/)
  const held=await reservePremiumOperation({scope:shared.scope,actorKey:'activation-fixture',requestId:'one-ai-call',action:'public_text_answer',inputDigest:'a'.repeat(64)})
  assert.equal((await getPremiumSubscription(shared.scope))!.balances.credits.available,59999)
  await releasePremiumOperation({scope:shared.scope,actorKey:'activation-fixture',operationId:held.operation.id})
  assert.deepEqual((await getPremiumSubscription(shared.scope))!.balances,shared.balances)
  pass('内部高级版同样按原账本预占1积分，中断返还后恢复60000积分')
  await deleteTeamClientShare({ teamId:team.id,clientOwnerUserId:member.id,clientId:'same-brand',operatorUserId:member.id })
  await api(cookies.admin,internal,404)
  await ensurePremiumSchema()
  writeFileSync('activation-browser.json',JSON.stringify({origin,evidence,cookie:cookies.admin,adminId:admin.id,teamId:team.id}))
  const browser=spawnSync('python3',['scripts/test-premium-journey/activations.py','activation-browser.json'],{stdio:'inherit',env:process.env,timeout:180000})
  assert.equal(browser.status,0,'实际页面操作验收失败')
  pass('页面表单切换、实际内部开通、记录查询及共享客户媒体入口')
  writeFileSync(path.join(evidence,'result.json'),JSON.stringify({passed,rows},null,2))
  console.log('Evidence',evidence)
} finally {
  if(next?.pid && next.exitCode===null){ const done=once(next,'exit');process.kill(-next.pid,'SIGTERM');await done }
  await db.end()
  await closeTeamStoreConnection()
  await closeKvConnection()
  await (globalThis as typeof globalThis & { __geoWorkspacePool?: { end(): Promise<void> } }).__geoWorkspacePool?.end()
}
