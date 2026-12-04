const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const sharp = require('sharp')
const { Store } = require('../store.cjs')

test('contract platforms have tenant-scoped bindings, eligible content types and durable scheduled tasks', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'geo-contract-platforms-'))
  const store = new Store(directory)
  t.after(() => { store.close(); fs.rmSync(directory, { recursive: true, force: true }) })
  const owner = 'synthetic-company'
  store.getAsset = (owner, id) => store.asset(owner, id)
  const incoming = path.join(directory, 'incoming', createHash('sha256').update(owner).digest('hex').slice(0, 20))
  fs.mkdirSync(incoming, { recursive: true })
  const uploadId = randomUUID()
  await sharp({create: {width: 16, height: 16, channels: 3, background: '#669977'}}).png().toFile(path.join(incoming, uploadId))
  const image = await store.registerAsset(owner, {uploadId, kind: 'image', name: '样品.png'})
  const article = store.saveArticle(owner, {title: '合同验收文章', markdown: '已审核的合成定稿。', html: '<p>已审核的合成定稿。</p>'})
  const note = store.saveArticle(owner, {title: '合同验收图文', markdown: '已审核的合成图文。',
    metadata: {contentType: 'imageText', assetIds: [image.id]}})
  const scheduledAt = Date.now() + 86400000
  for (const platform of ['SouHuHao', 'WangYiHao', 'TouTiaoHao', 'XiaoHongShu']) {
    const account = store.addAccount(owner, platform, platform)
    store.saveSession(owner, account.id, {cookies: []}, {id: 'fixture-' + platform})
    const input = {accountIds: [account.id], articleIds: [platform === 'XiaoHongShu' ? note.id : article.id],
      mode: 'publish', requestKey: randomUUID(), scheduledAt}
    const check = store.preflightBatch(owner, input)
    assert.ok(check.ok, JSON.stringify(check.errors))
    assert.ok(check.warnings.some(w => w.code === 'PLATFORM_UNVERIFIED'))
    assert.ok(!store.preflightBatch('different-company',input).ok)
    const first = store.createBatch(owner,input)
    assert.equal(store.createBatch(owner,input).id, first.id)
    if (platform === 'XiaoHongShu') assert.ok(!store.preflightBatch(owner,{...input,articleIds:[article.id]}).ok)
  }
  const result = store.snapshot(owner)
  assert.equal(result.accounts.length,4)
  assert.equal(result.tasks.length,4)
  assert.deepEqual(result.tasks.map(task=>task.next_run),Array(4).fill(scheduledAt))
  assert.ok(result.tasks.every(task=>!task.remote_url && !task.published_at))
  assert.equal(store.claim('before-schedule'),null)
})
