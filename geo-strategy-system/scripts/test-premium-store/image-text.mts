import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import type { Pool } from "pg"
import type { PremiumScope } from "../../src/lib/premium/types"

// Called by the disposable PostgreSQL/Redis ledger fixture. HTTP responses are
// local stand-ins for already persisted deliverables; no model is contacted.
export async function verifyImageTextBilling(scope: PremiumScope, db: Pool) {
  assert.equal(new URL(process.env.DATABASE_URL!).hostname, "127.0.0.1")
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/premium_test")
  const { createBackgroundJob, cancelBackgroundJob, getBackgroundJob, runBackgroundJobFromWorker } = await import("../../src/lib/background-jobs")
  const { getPremiumSubscription } = await import("../../src/lib/premium/store")
  const { getCredits, adjustCreditsByAdmin } = await import("../../src/lib/credits")
  const { listCreditLedgerForUser } = await import("../../src/lib/credit-ledger")
  const { getInternalApiUserId } = await import("../../src/lib/internal-api")
  const { getSystemOutputRecord } = await import("../../src/lib/system-output/store")
  const balance = async () => (await getPremiumSubscription(scope))!.balances.credits
  const before = await balance()
  assert.equal(before.granted, 60000)
  const ordinary = await getCredits(scope.ownerUserId)
  if (ordinary) await adjustCreditsByAdmin({ userId: scope.ownerUserId, operatorUserId: "fixture-admin", operationId: randomUUID(), delta: -ordinary })
  assert.equal(await getCredits(scope.ownerUserId), 0)
  const ordinaryJournal = await listCreditLedgerForUser(scope.ownerUserId)
  const originalFetch = globalThis.fetch
  let calls = 0
  let spent = before.spent
  const cases = [
    { kind: "imageTextGeneration", outcome: "succeeded" },
    { kind: "imageTextGeneration", outcome: "failed" },
    { kind: "imageTextGeneration", outcome: "cancelled" },
    ...Array.from({ length: 8 }, (_, index) => ({ kind: "imageTextImage", outcome: index < 6 ? "succeeded" : "failed" })),
  ] as const
  try {
    for (const [index, test] of cases.entries()) {
      const kind = test.kind as "imageTextGeneration" | "imageTextImage"
      const cost = kind === "imageTextGeneration" ? 5 : 1
      const requestId = randomUUID()
      const input = { ...scope, kind, requestId, payload: {
        itemId: "fixture-image-text", pageId: "page-" + index, requestId,
        imageRequestId: requestId, imageTextJob: { clientId: "forged-client", ownerUserId: "forged-owner" },
      } }
      const [created, replay] = await Promise.all([createBackgroundJob(input), createBackgroundJob(input)])
      assert.ok(created.ok && replay.ok)
      assert.equal(replay.job.id, created.job.id)
      assert.equal(Number(created.reused) + Number(replay.reused), 1)
      const changed = await createBackgroundJob({ ...input, payload: { ...input.payload, pageId: "different-page" } })
      assert.ok(!changed.ok && changed.response.status === 409)
      assert.equal((await balance()).held, cost)
      const callsBefore = calls
      globalThis.fetch = async (url, init) => {
        const request = new Request(url, init)
        assert.equal(new URL(request.url).pathname, kind === "imageTextGeneration" ? "/api/image-text/run" : "/api/image-text/images/run")
        assert.equal(getInternalApiUserId(request, "background-job"), scope.ownerUserId)
        const body = await request.json()
        assert.deepEqual(body.imageTextJob, {
          id: created.job.id, clientId: scope.clientId, requestId,
          ownerUserId: scope.ownerUserId, workspaceOwnerUserId: scope.ownerUserId,
        }, "Only persisted queue identity may authorize an image-text item")
        calls++
        return test.outcome === "failed"
          ? Response.json({ error: "fixture generation failed" }, { status: 400 })
          : Response.json({ itemId: input.payload.itemId, assetId: "saved-asset-" + index })
      }
      if (test.outcome === "cancelled") await cancelBackgroundJob(created.job.id, scope.ownerUserId)
      await runBackgroundJobFromWorker(created.job.id)
      const job = await getBackgroundJob(created.job.id, scope.ownerUserId)
      assert.equal(job?.status, test.outcome)
      assert.equal(calls - callsBefore, test.outcome === "cancelled" ? 0 : 1)
      if (test.outcome === "succeeded") {
        spent += cost
        assert.ok(job?.outputRecordId)
        const output = await getSystemOutputRecord(scope.ownerUserId, job.outputRecordId)
        assert.equal(output?.module, "article")
        assert.equal(output?.kind, kind === "imageTextGeneration" ? "image_text_generation" : "image_text_image")
      }
      const { rows } = await db.query("SELECT status,credits FROM geo_premium_operations WHERE owner_user_id=$1 AND client_id=$2 AND request_id=$3", [scope.ownerUserId, scope.clientId, requestId])
      assert.deepEqual(rows, [{ status: test.outcome === "succeeded" ? "settled" : "released", credits: cost }])
      const doneReplay = await createBackgroundJob(input)
      assert.ok(doneReplay.ok && doneReplay.reused && doneReplay.job.id === created.job.id)
      await runBackgroundJobFromWorker(created.job.id)
      assert.equal(calls - callsBefore, test.outcome === "cancelled" ? 0 : 1)
      assert.deepEqual(await balance(), { ...before, available: before.granted - spent, held: 0, spent })
      assert.equal(await getCredits(scope.ownerUserId), 0)
      assert.deepEqual(await listCreditLedgerForUser(scope.ownerUserId), ordinaryJournal)
    }
  } finally {
    globalThis.fetch = originalFetch
    const state = globalThis as typeof globalThis & { __geoSystemOutputPool?: Pool }
    await state.__geoSystemOutputPool?.end()
    delete state.__geoSystemOutputPool
  }
  assert.equal(spent - before.spent, 11)
  console.log("PASS image-text: premium 60000 / ordinary 0; one group 5 + six saved images 6; two image failures and cancelled/failed groups release; concurrent/terminal replays and forged runtime context are contained")
}
