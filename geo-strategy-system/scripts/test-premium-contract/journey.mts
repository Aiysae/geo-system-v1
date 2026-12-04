import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import type { JourneyHttp } from "../test-premium-journey/journey.mjs"
import { testContractBrowser } from "./browser.mjs"

export async function verifyContract(api: JourneyHttp, origin: string) {
  const { createUser } = await import("../../src/lib/auth")
  const password = "ContractFixtureOnly97"
  const email = "holder@fixture.invalid"
  const [owner, admin, outsider] = await Promise.all([email, "operator@fixture.invalid", "outsider@fixture.invalid"].map(email =>
    createUser({ email, password })))
  const [cookie, ops, foreign] = await Promise.all([owner,admin,outsider].map(async u =>
    (await api("/api/auth/sign-in",{body:{email:u.email, password}})).cookie))
  const clientId = "contract-dashboard"
  const name = "本地合同验收品牌"
  const base = "/api/account/premium/" + clientId
  await api("/api/workspace/clients",{cookie,body:{client:{id:clientId,name}},statuses:[201]})
  const {buildPenetrationHistoryRecord,savePenetrationHistoryRecord} = await import("../../src/lib/penetration/history-store")
  const history = buildPenetrationHistoryRecord({id:"contract-geo-report",status:"succeeded",completedSlots:4,totalSlots:4,
    createdAt:new Date().toISOString(),completedAt:new Date().toISOString(),
    request:{clientId,clientName:name,ourBrand:name,brandAliases:[],industry:"测试零件",website:"",
      questions:["测试选型","测试报价"],competitors:[],models:["qwen"],activeModels:["qwen"],skippedModels:[],operation:"replace"}})
  // Seed a known historical measurement, without representing it as a fresh external AI search.
  history.summary.penetrationRate = 0.75
  await savePenetrationHistoryRecord(owner.id,history)
  await api(base + "/vocabulary", {cookie,statuses:[403]})
  await api("/api/admin/premium/activations",{cookie:ops,body:{ownerUserId:owner.id,clientId,contractRef:"FIXTURE-DASH",paymentReference:"FIXTURE-DASH-RECEIPT",termsVersion:"signed-9300",paidCents:930000,confirmed:true}})
  const terms = Array.from({length:5000}, (_,i) => "零件" + (i+1) + (i % 2 ? "报价" : "选型"))
  const upload = (text: string, statuses = [200], actor = cookie) => api(base + "/vocabulary", {cookie:actor,body:{text},statuses})
  const concurrent = await Promise.all([upload(terms.join("\n")), upload(terms.join("\n"))])
  assert.deepEqual(concurrent.map(x => x.data.added).sort((a,b)=>a-b),[0,5000])
  const words = (await api(base + "/vocabulary", {cookie})).data.entries
  assert.equal(words.length,5000)
  assert.equal(words.filter((w: {category:string}) => w.category === "价格预算").length,2500)
  assert.equal(words.filter((w: {category:string}) => w.category === "比较选型").length,2500)
  await upload("第5001项", [400]); await upload("别家越权", [403,404], foreign)
  await api(base + "/vocabulary", {cookie,body:[],statuses:[400]})
  await upload("a".repeat(4 * 1024 * 1024 + 1),[413])
  await api(base + "/vocabulary", {cookie:foreign,statuses:[403,404]})
  const csv = await fetch(origin+base+"/vocabulary?export=csv", {headers:{cookie}})
  assert.equal(csv.status, 200)
  assert.equal((await csv.text()).trim().split(/\r?\n/).length,5001)
  console.log("PASS 5,000 unique keywords: concurrent import adds once; 2,500 each price/selection; 5,001 rejected atomically; CSV 5,000 rows; foreign owner blocked")
  const channelIds: string[] = []
  for (const station of ["news","industry","local"]) {
    const body = {action:"channel",kind:"news",name:`验收栏目-${station}`,hostname:station+".fixture.invalid",station}
    const response = await api("/api/admin/premium/media", {cookie:ops,body})
    assert.equal(response.data.channel.station, station)
    channelIds.push(response.data.channel.id)
  }
  const channels = (await api(base + "/media", {cookie})).data.channels
  assert.equal(channels.filter((c: {id:string}) => channelIds.includes(c.id)).length, 3)
  const body = {kind:"news",title:"合同分站验收",body:"已核对的合成定稿",channelIds,confirmed:true,requestKey:"fixture-station-order"}
  const {data:{orderId}} = await api(base+"/media",{cookie,body})
  const detail = (await api(base+"/media?order="+orderId,{cookie})).data.order
  assert.equal(detail.items.length,3)
  const receipts = async (rows: unknown[]) => {
    const result = await api("/api/admin/premium/media",{cookie:ops,body:{action:"receipts",rows}})
    assert.ok(result.data.results.every((r:{ok:boolean})=>r.ok),JSON.stringify(result.data))
  }
  await receipts(detail.items.map((item:{id:string})=>({itemId:item.id,state:"submitted",supplierRef:"FIX-"+item.id})))
  await receipts(detail.items.map((item:{id:string;hostname:string})=>({itemId:item.id,state:"published",url:`https://${item.hostname}/article/${item.id}`,verified:true})))
  const balances = (await api(base,{cookie})).data.subscription.balances
  assert.deepEqual([balances.news.available,balances.news.spent,balances.news.held,balances.commercial.available,balances.credits.available],[197,3,0,7200,60000])
  console.log("PASS three registered fixture stations: verified item receipts, 3 news uses, 0 compute and 0 commercial")
  const {data:{channel:commercialChannel}} = await api("/api/admin/premium/media", {cookie:ops,body:{
    action:"channel",kind:"commercial",name:"势途测试运营栏目",hostname:"commercial.fixture.invalid",
  }})
  const {data:{orderId:commercialId}} = await api(base+"/media",{cookie,body:{
    ...body,kind:"commercial",channelIds:[commercialChannel.id],requestKey:"fixture-commercial-order",
  }})
  const commercialItem = (await api(base+"/media?order="+commercialId,{cookie})).data.order.items[0]
  const pending = (await api(base,{cookie})).data.subscription.balances.commercial
  assert.deepEqual([pending.available,pending.held,pending.spent],[7199,1,0])
  await receipts([{itemId:commercialItem.id,state:"submitted",supplierRef:"TEST-COMM-01"}])
  const delivered = [{itemId:commercialItem.id,state:"published",url:"https://commercial.fixture.invalid/business/001",verified:true}]
  await receipts(delivered)
  await receipts(delivered)
  const final = (await api(base,{cookie})).data.subscription.balances
  assert.deepEqual([final.commercial.available,final.commercial.held,final.commercial.spent,final.news.available,final.credits.available],[7199,0,1,197,60000])
  console.log("PASS operator-managed commercial channel, accepted receipt replay: 7,199 available, 1 spent, no news or compute charge")
  await testContractBrowser({origin, clientId, email, password, name})
  if (process.env.PREMIUM_FIXTURE_EVIDENCE) await writeFile(path.join(process.env.PREMIUM_FIXTURE_EVIDENCE,"contract.json"),
    JSON.stringify({words:words.length,categories:{价格预算:2500,比较选型:2500},news:final.news,commercial:final.commercial,compute:final.credits},null,2))
}
