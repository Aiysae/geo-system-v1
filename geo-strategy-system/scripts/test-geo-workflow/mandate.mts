import assert from "node:assert/strict"
import { writeFile, unlink } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import { until, type Fixture } from "./harness.mjs"
import type { GeoWorkflowInput, GeoWorkflowRun } from "../../src/lib/geo-workflow/types"
import { gunzipSync } from "node:zlib"

export async function verifyMandate(fixture: Fixture, oneRound: GeoWorkflowInput) {
  const { api, ownCookie: cookie } = fixture
  const question = "隔离探针的校准码是什么？"
  const input: GeoWorkflowInput = { ...oneRound, questions: [question],
    mandate: { deadline: new Date(Date.now() + 86400000).toISOString(), targetMentionPercent: 100, maxRounds: 2 } }
  const post = (body: GeoWorkflowInput, statuses = [200]) => api("/api/geo-workflows", {cookie, body, statuses})
  await api("/api/workspace/clients/" + input.clientId, { cookie, method: "PATCH", body: {
    force: true, patch: { articleGeneration: { modelProvider: input.modelProvider, model: input.model } },
  } })
  const date = input.mandate!.deadline.slice(0,10)
  const quoted = (await api("/api/workspace-assistant", {cookie, body:{clientId:input.clientId, requestId:randomUUID(),
    message:`开始 GEO 托管，截止 ${date}，最多 2 轮，提及率目标 90%，预算 100 积分，检测问题：隔离探针的校准码是什么？，账号：${fixture.account.label}`}})).data.conversation
  assert.match(quoted.messages.at(-1).text,/最多 2 轮/u)
  assert.match(quoted.messages.at(-1).text,/90%/u)
  assert.equal(quoted.workflow,undefined)
  const confirmed = (await api("/api/workspace-assistant", { cookie, body: { clientId: input.clientId,
    requestId: randomUUID(), message: "确认发布", replyTo: quoted.messages.at(-1).id } })).data.conversation
  assert.ok(confirmed.workflow?.id, confirmed.messages.at(-1).text)
  const chatPath = "/api/geo-workflows/" + confirmed.workflow.id
  const chatRun = (await api(chatPath, { cookie })).data.run as GeoWorkflowRun
  assert.equal(chatRun.input.mandate?.targetMentionPercent, 90)
  assert.deepEqual(chatRun.input.accountIds, [fixture.account.id])
  await api(chatPath, { cookie, method: "PATCH", body: { action: "cancel" } })
  const invalid = (await post({...input, publishMode:"drafts", dryRun:true})).data.preview
  assert.equal(invalid.canStart, false)
  const expired = (await post({...input, mandate:{...input.mandate!, deadline:"2000-01-01T00:00:00Z"}, dryRun:true})).data.preview
  assert.equal(expired.canStart, false)

  const copies = await Promise.all([post(input,[200,202]), post(input,[200,202])])
  const id = copies[0].data.run.id
  assert.equal(copies[1].data.run.id, id)
  const path = "/api/geo-workflows/" + id
  const read = async () => (await api(path, {cookie})).data.run as GeoWorkflowRun
  const control = (action: string) => api(path, {cookie, method:"PATCH", body:{action}})
  const wait = (predicate: (r: GeoWorkflowRun) => boolean, description: string) => until(async () => {
    const run = await read()
    if (predicate(run)) return run
    assert.ok(!["failed","blocked","cancelled","succeeded"].includes(run.status), run.error || run.stage)
    return false
  },description,240000)
  await api(path,{cookie:fixture.ordinaryCookie,statuses:[403,404]})
  await control("handoff")
  const expiring = (await post({ ...input, requestId: randomUUID(),
    mandate: { ...input.mandate!, deadline: new Date(Date.now() + 30_000).toISOString() },
  }, [200,202])).data.run as GeoWorkflowRun
  const expiringPath = "/api/geo-workflows/" + expiring.id
  const pausedBeforeWork = (await api(expiringPath, { cookie, method: "PATCH", body: { action: "pause" } })).data.run
  assert.equal(pausedBeforeWork.status, "paused")
  await writeFile("workflow-mandate-weak","1")
  fixture.startWorker()
  const paused = await wait(r => r.status === "paused", "handoff before posting")
  const asset = paused.steps.find(s => s.id === "transfer")?.outputRefs.find(r => r.kind === "publishing_article")
  assert.ok(asset)
  assert.equal(paused.steps.find(s => s.id === "publishing")?.startedAt, undefined)
  const original = fixture.publisherStore.article(fixture.owner.id, asset.id)
  assert.ok(original?.markdown)
  const edited = original.markdown + "\n\n人工复核编号 HANDOFF-2891"
  await api("/api/local-publishing",{cookie,body:{action:"article.save",input:{id:asset.id,title:original.title,markdown:edited,metadata:original.metadata}}})
  // The data import yields reviewable facts. Mark the fixture's source as verified
  // exactly as an operator can do after inspecting the manual.
  const { listWorkspaceClients, patchWorkspaceClient } = await import("../../src/lib/workspace-store")
  const owner = fixture.owner.id
  const client = (await listWorkspaceClients(owner)).find(c => c.client.id === input.clientId)!
  const kb = client.client.knowledgeBase!
  assert.ok(kb.assets.some(a=>a.content.includes("FIXTURE-SIGNED-4731")))
  await patchWorkspaceClient({userId:owner,clientId:input.clientId,expectedVersions:client.versions,unsetFields:[],patch:{
    knowledgeBase:{...kb,assets:kb.assets.map(a => ({...a,status:"verified" as const}))}
  }})
  await control("resume")
  const next = await wait(r => r.mandate?.round === 2, "autonomous second round")
  assert.equal(next.mandate!.history[0].decision, "revise")
  const links = next.mandate!.history[0].refs
  const receipt = links.find(ref => ref.kind === "publishing_task")!
  assert.match(receipt.url,/^https?:\/\//u)
  assert.equal(fixture.publisherStore.task(owner,receipt.id).snapshot.markdown, edited)
  await unlink("workflow-mandate-weak")
  const result = await wait(r => r.status === "succeeded", "second round completes")
  assert.equal(result.mandate!.stopReason,"target")
  assert.deepEqual(result.mandate!.history.map(h=>h.decision),["revise","complete"])
  assert.equal(new Set(result.mandate!.history.flatMap(h=>h.refs.filter(ref=>ref.kind==="publishing_task").map(ref=>ref.id))).size,2)
  const revision = result.mandate!.history[0]
  const revisionBatch = result.steps.find(s => s.id === "content")!.children.find(c => c.kind === "articleBatch")!
  const { getOwnedStoredArticleBatch } = await import("../../src/lib/article-batches/store")
  const { kv } = await import("../../src/lib/kv")
  const batch = await getOwnedStoredArticleBatch(revisionBatch.id, owner)
  assert.equal(batch?.items.length,1)
  const job = await kv.get<{payloadGzip:string}>("geo:background-jobs:" + batch!.items[0].jobId)
  assert.ok(job)
  const payload = JSON.parse(gunzipSync(Buffer.from(job.payloadGzip,"base64")).toString("utf8"))
  assert.equal(payload.coreQuestion, revision.topic)
  assert.deepEqual(payload.knowledgeAssetIds, revision.evidenceIds)
  assert.equal(payload.advantages, revision.evidenceQuote)
  const ledger = await fixture.db.query("SELECT request_id FROM geo_premium_operations WHERE owner_user_id=$1 AND client_id=$2 AND action LIKE 'article%' AND status='settled'", [owner,input.clientId])
  assert.equal(ledger.rowCount,2)
  assert.ok(result.admittedCredits <= result.maxCredits)
  assert.equal((await fixture.wallet()).credits.held,0)
  assert.equal((await post(input,[200])).data.reused,true)
  const expiredWhilePaused = await until(async () => {
    const candidate = (await api(expiringPath, { cookie })).data.run as GeoWorkflowRun
    return candidate.status === "cancelled" ? candidate : false
  }, "paused mandate settles automatically at deadline")
  assert.equal(expiredWhilePaused.mandate?.stopReason, "deadline")
  assert.equal(expiredWhilePaused.admittedCredits, 0)
  assert.ok(expiredWhilePaused.steps.every(step => step.children.length === 0))
  console.log("PASS mandate: original editor, stable receipts, scoped evidence and autonomous second round")

  const cap = (await post({...input,requestId:randomUUID(),publishAuthorized:false,dryRun:true})).data.preview
  assert.equal(cap.canStart,false)
}
