import assert from "node:assert/strict"
import { fork } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { once } from "node:events"
import { fileURLToPath } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import type { Pool } from "pg"
import type { PremiumScope } from "../../src/lib/premium/types"
export async function verifyNewBilling(scope: PremiumScope, db: Pool) {
  const { reconcilePremiumContentHandoffs } = await import("../../src/lib/premium/job-handoff")
  const { getContentPremiumSubscription } = await import("../../src/lib/premium/content-billing")
  const { getPremiumSubscription, reservePremiumOperation, releasePremiumOperation, settlePremiumOperation,
    settlePremiumOperationInTransaction, withPremiumBrandTransaction } = await import("../../src/lib/premium/store")
  const { cancelBackgroundJob, createBackgroundJob } = await import("../../src/lib/background-jobs")
  const { kv } = await import("../../src/lib/kv")
  const { jobIdFromRequest } = await import("../../src/lib/job-request-idempotency")
  const subscriber=(await getPremiumSubscription(scope))!
  await db.query("UPDATE geo_premium_balances SET spent=0 WHERE subscription_id=$1 AND resource='credits'",[subscriber.id])
  const balance=async()=> (await getPremiumSubscription(scope))!.balances.credits
  const digest=createHash("sha256").update("fixture").digest("hex")
  const reserve=(action: Parameters<typeof reservePremiumOperation>[0]["action"], units=1)=>reservePremiumOperation({
    scope,actorKey:"billing-fixture",action,requestId:randomUUID(),inputDigest:digest,units})
  const reference=(id:string)=>({scope,actorKey:"billing-fixture",operationId:id})
  assert.equal(await getContentPremiumSubscription({...scope,teamId:"delegated-team"}),null)
  assert.equal(await getContentPremiumSubscription({...scope,workspaceOwnerUserId:"different-actor"}),null)
  assert.equal(await getContentPremiumSubscription({...scope,billingUserId:"different-payer"}),null)
  for (const action of ["employee_presentation","employee_meeting"] as const) {
    const {operation}=await reserve(action)
    assert.equal(operation.credits,100)
    await withPremiumBrandTransaction(scope,db=>settlePremiumOperationInTransaction(db,{...reference(operation.id),result:{fileId:operation.id}}))
    await settlePremiumOperation({...reference(operation.id),result:{fileId:operation.id}})
  }
  const one=await reserve("employee_voice_answer")
  assert.equal(one.operation.credits,1)
  const more=await Promise.all(Array.from({length:4},()=>reserve("public_text_answer")))
  await assert.rejects(reserve("employee_voice_answer"),(e: unknown)=>e instanceof Error && "code" in e && e.code==="PUBLIC_CONCURRENCY_LIMIT")
  await Promise.all(more.map(item=>releasePremiumOperation(reference(item.operation.id))))
  await settlePremiumOperation({...reference(one.operation.id),result:{audioId:one.operation.id}})
  const held=await reserve("keywordQuestionUnit",10)
  await settlePremiumOperation({...reference(held.operation.id),result:{jobId:"partial",delivered:3},usedCredits:3})
  assert.equal((await balance()).spent,204)
  await assert.rejects(reserve("employee_meeting",2))
  console.log("PASS premium PPT/meeting 100 each, voice and text share concurrency, partial question delivery returns unused units in the same transaction")

  for (const [kind,payload,cost] of [["diagnosis",{website:"https://fixture.invalid"},1],
    ["research",{mode:"hypothesis"},5],["research",{mode:"ai"},8]] as const) {
    const input={...scope,ownerUserId:scope.ownerUserId,kind,payload,requestId:randomUUID()}
    const before=await balance()
    const created=await createBackgroundJob(input)
    assert.ok(created.ok)
    const replay=await createBackgroundJob(input)
    assert.ok(replay.ok && replay.reused && replay.job.id===created.job.id)
    assert.equal((await balance()).held,before.held+cost)
    const { rows:[receipt] }=await db.query("SELECT status,credits FROM geo_premium_operations WHERE owner_user_id=$1 AND client_id=$2 AND request_id=$3",
      [scope.ownerUserId,scope.clientId,input.requestId])
    assert.deepEqual(receipt,{status:"reserved",credits:cost})
    await cancelBackgroundJob(created.job.id,scope.ownerUserId)
    assert.deepEqual(await balance(),before)
  }
  console.log("PASS normal task creation, replay and cancellation of website diagnosis 1 and industry research 5/8 on the signed balance")

  const { verifyImageTextBilling } = await import("./image-text.mjs")
  await verifyImageTextBilling(scope, db)

  for (const kill of [true,false]) {
    const requestId="single_"+randomUUID()
    const jobId=jobIdFromRequest("bgjob",scope.ownerUserId,JSON.stringify(["articleGeneration",scope.clientId,requestId]))
    const key="geo:background-job-requests:"+scope.ownerUserId+":articleGeneration:"+requestId
    const before=await balance()
    const child=fork(fileURLToPath(new URL("./handoff-creator.mts",import.meta.url)),[scope.ownerUserId,scope.clientId,requestId],{
      stdio:["ignore","ignore","inherit","ipc"],execArgv:["--conditions=react-server","--import","tsx"],
    })
    try {
      const exit=once(child,"exit")
      const [message]=await Promise.race([once(child,"message"),exit.then(()=>{throw Error("Creator exited before the handoff")})])
      assert.equal(message.paused,true)
      assert.equal(await kv.get("geo:background-jobs:"+jobId),null)
      assert.equal((await balance()).held,before.held+5)
      await db.query("UPDATE geo_premium_operations SET created_at=statement_timestamp()-interval '5 minutes' WHERE request_id=$1",[requestId])
      await kv.del(key) // simulate expired creation lease while the producer still holds its database lock
      const reconcile=reconcilePremiumContentHandoffs()
      for(let i=0;;i++){
        const waiting=await db.query("SELECT 1 FROM pg_stat_activity WHERE query LIKE 'SELECT pg_advisory_xact_lock(hashtextextended($1,%' AND cardinality(pg_blocking_pids(pid))>0")
        if(waiting.rowCount) break
        assert.ok(i<100,"reconciler did not wait for live creator")
        await delay(20)
      }
      if(kill) child.kill("SIGKILL")
      else child.send("continue")
      await exit
      await reconcile
      if(!kill){
        assert.equal((await balance()).held,before.held+5,"live creator lost its reservation")
        await cancelBackgroundJob(jobId,scope.ownerUserId)
      } else {
        assert.equal(await kv.get("geo:background-jobs:"+jobId),null)
        const retry=await createBackgroundJob({...scope,requestId,kind:"articleGeneration",payload:{promptKey:"pitfallGuide",modelProvider:"qwen",model:"qwen-plus"}})
        assert.ok(!retry.ok && retry.response.status===409)
      }
      await reconcilePremiumContentHandoffs()
      assert.deepEqual(await balance(),before)
    } finally { if(child.exitCode===null && child.signalCode===null) child.kill("SIGKILL") }
  }
  console.log("PASS actual SIGKILL after committed single-article PG hold and before first Redis record: autonomous sweep releases once; live producer past its Redis lease is never refunded")
}
