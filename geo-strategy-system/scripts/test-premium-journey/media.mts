import assert from "node:assert/strict"
import { JSDOM } from "jsdom"
import type { Pool } from "pg"
import type { JourneyHttp } from "./journey.mjs"

export async function testMedia(api: JourneyHttp, db: Pool, fixture: {
  origin: string; scopeA: string; scopeB: string; ownerB: string; ownCookie: string; otherCookie: string; adminCookie: string
}) {
  const { origin, scopeA, scopeB, ownerB, ownCookie, otherCookie, adminCookie } = fixture
  const adminPath = "/api/admin/premium/media"
  const ownMedia = `/api/account/premium/${scopeA}/media`
  const otherMedia = `/api/account/premium/${scopeB}/media`
  const hostname = "press.fixture.invalid"
  const channels = await Promise.all(Array.from({ length: 20 }, (_, i) => api(adminPath, {
    cookie: adminCookie, body: { action: "channel", name: `虚构栏目${i + 1}`, kind: "news", hostname },
  })))
  const channelIds: string[] = channels.map(c => c.data.channel.id)
  const batch = { requestKey: "fixture-news-20", kind: "news", title: "虚构定稿",
    body: "验收使用的虚构正文", channelIds, confirmed: true }
  const place = (body: unknown, statuses = [200]) => api(ownMedia, { cookie: ownCookie, body, statuses })
  await place({ ...batch, confirmed: false }, [400])
  await place({ ...batch, channelIds: [...channelIds, channelIds[0]] }, [400])
  const placements = await Promise.all([place(batch), place(batch), place({ ...batch, channelIds: [...channelIds].reverse() })])
  const orderId = placements[0].data.orderId
  assert.equal(placements.filter(r => r.data.created).length, 1)
  assert.equal(new Set(placements.map(r => r.data.orderId)).size, 1)
  await place({ ...batch, title: "替换原定稿" }, [409])
  await api(`${ownMedia}?order=${orderId}`, { cookie: otherCookie, statuses: [403, 404] })
  await api(otherMedia, { cookie: otherCookie, body: batch, statuses: [403] })
  const items: { id: string; state: string }[] = (await api(`${ownMedia}?order=${orderId}`, { cookie: ownCookie })).data.order.items
  assert.equal(items.length, 20)
  assert.ok(items.every(item => item.state === "queued"))
  async function balances(clientId: string, cookie: string) {
    return (await api(`/api/account/premium/${clientId}`, { cookie })).data.subscription.balances
  }
  async function checkNews(available: number, held: number, spent: number) {
    const b = await balances(scopeA, ownCookie)
    assert.deepEqual(b.news, { granted: 200, available, held, spent, expired: 0 })
    assert.equal(b.commercial.available, 7200)
    assert.deepEqual([b.credits.available, b.credits.spent, b.credits.held], [59999, 1, 0])
  }
  await checkNews(180, 20, 0)
  type Row = { itemId: string; state: string; supplierRef?: string; url?: string; verified?: boolean; note?: string }
  async function receipts(rows: Row[], expected = true) {
    const { data } = await api(adminPath, { cookie: adminCookie, body: { action: "receipts", rows } })
    assert.equal(data.results.length, rows.length)
    for (const result of data.results) assert.equal(result.ok, expected, JSON.stringify(result))
    return data.results as { changed: boolean }[]
  }
  const url = (i: number) => `https://${hostname}/news/${i}`
  const publish = (i: number): Row => ({ itemId: items[i].id, state: "published", verified: true, url: url(i) })
  await api(adminPath, { cookie: ownCookie, body: { action: "receipts", rows: [publish(0)] }, statuses: [403] })
  await receipts([publish(0)], false)
  await receipts(items.map((item, i) => ({ itemId: item.id, state: "submitted", supplierRef: "SUP-" + i })))
  await receipts([{ ...publish(0), verified: false }, { ...publish(0), url: "https://wrong.fixture.invalid/news/0" }], false)
  const reject: Row = { itemId: items[18].id, state: "rejected", verified: true, note: "虚构渠道已确认退稿" }
  await receipts([...items.slice(0, 18).map((_, i) => publish(i)), reject,
    { itemId: items[19].id, state: "unknown", supplierRef: "SUP-19" }])
  await checkNews(181, 1, 18)
  const detail = (await api(`${ownMedia}?order=${orderId}`, { cookie: ownCookie })).data.order
  assert.doesNotMatch(JSON.stringify(detail), /SUP-/)
  async function customerReceiptSection(suffix: string) {
    const target = `${origin}/account/premium/${encodeURIComponent(scopeA)}/media${suffix || "?tab=orders"}`
    if (suffix) {
      const legacy = await fetch(`${origin}/account/premium?brand=${encodeURIComponent(scopeA)}&${suffix.slice(1)}`, {
        headers: { cookie: ownCookie }, redirect: "manual", signal: AbortSignal.timeout(90_000),
      })
      assert.equal(legacy.status, 307)
      assert.equal(new URL(legacy.headers.get("location")!, origin).href, target + "#media")
    }
    const page = await fetch(target, {
      headers: { cookie: ownCookie }, redirect: "manual", signal: AbortSignal.timeout(90_000),
    })
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.doesNotMatch(html, /SUP-/)
    const section = new JSDOM(html).window.document.querySelector("#media")
    assert.ok(section)
    return section
  }
  const [orderPage, listPage] = await Promise.all([customerReceiptSection(`?order=${orderId}`), customerReceiptSection("")])
  assert.match(orderPage.textContent, /已退稿 · 已返还 1 次/)
  assert.match(orderPage.textContent, /待核实 · 预占 1 次/)
  const links = [...orderPage.querySelectorAll("a")].filter(a => a.textContent === "查看见刊原文").map(a => a.getAttribute("href"))
  assert.equal(links.length, 18)
  assert.deepEqual(new Set(links), new Set(items.slice(0, 18).map((_, i) => url(i))))
  assert.match(listPage.textContent, /新闻\s*20\s*条\s*·\s*已见刊\s*18\s*·\s*已退稿\s*1\s*·\s*处理中\s*1/)
  const replay = await receipts([...items.slice(0, 18).map((_, i) => publish(i)), reject])
  assert.ok(replay.every(r => !r.changed))
  await receipts([{ ...reject, itemId: items[0].id, note: "与已核验见刊相冲突的退稿通知" }], false)
  await receipts([{ ...publish(19), url: url(0) + "?utm_source=replayed#copy" }], false)
  await checkNews(181, 1, 18)
  const late = publish(19)
  const copies = (await Promise.all(Array.from({ length: 20 }, () => receipts([late])))).flat()
  assert.equal(copies.filter(r => r.changed).length, 1)
  await checkNews(181, 0, 19)
  console.log("PASS media customer list and 18 verified links / 1 rejected / 1 unknown; 20 identical late receipts change exactly once, 181/0/19")

  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
  const activateB = (key: string) => api("/api/admin/premium/activations", { cookie: adminCookie, body: {
    ownerUserId: ownerB, clientId: scopeB, contractRef: "CONTRACT-B-" + key, paymentReference: "RECEIPT-B-" + key,
    termsVersion: "signed-supplement", paidCents: 930000, confirmed: true, expiresOn: tomorrow,
  } })
  const originalB = (await activateB("ORIG")).data.subscription.id
  const placed = await api(otherMedia, { cookie: otherCookie, body: { ...batch, channelIds: [channelIds[0]] } })
  const b = (await api(`${otherMedia}?order=${placed.data.orderId}`, { cookie: otherCookie })).data.order.items[0]
  await receipts([{ itemId: b.id, state: "submitted", supplierRef: "SUP-B" }])
  await receipts([{ itemId: b.id, state: "unknown", supplierRef: "SUP-B" }])
  await receipts([{ itemId: b.id, state: "published", url: url(0), verified: true }], false)
  assert.equal((await balances(scopeB, otherCookie)).news.held, 1)
  // Advance only the independent B subscription's dates in the disposable database.
  await db.query(`UPDATE geo_premium_subscriptions SET started_at=now()-interval '2 days',
    expires_at=now()-interval '1 day' WHERE id=$1`, [originalB])
  const renewal = (await activateB("RENEW")).data.subscription.id
  assert.notEqual(renewal, originalB)
  await receipts([{ itemId: b.id, state: "published", url: `https://${hostname}/news/late-b`, verified: true }])
  const rows = await db.query(`SELECT subscription_id, held, spent FROM geo_premium_balances
    WHERE subscription_id IN ($1,$2) AND resource='news'`, [originalB, renewal])
  assert.equal(rows.rows.length, 2)
  const oldRow = rows.rows.find(row => row.subscription_id === originalB)
  assert.deepEqual([oldRow?.held, oldRow?.spent], [0, 1])
  assert.deepEqual((await balances(scopeB, otherCookie)).news,
    { granted: 200, available: 200, held: 0, spent: 0, expired: 0 })
  await checkNews(181, 0, 19)
  console.log("PASS cross-brand evidence reuse rejected, late receipt settled once against the expired original term; renewed term remains at 200")
}
