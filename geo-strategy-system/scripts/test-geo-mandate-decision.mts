import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { GeoWorkflowRun, GeoWorkflowStep } from "../src/lib/geo-workflow/types"
import type { ModelKey } from "../src/types"

const directory = await mkdtemp(join(tmpdir(), "geo-mandate-decision-"))
process.env.WORKSPACE_STORE = "file"
process.env.WORKSPACE_FILE = join(directory, "customers.json")
delete process.env.DATABASE_URL
const { decideMandateRound } = await import("../src/lib/geo-workflow/mandate-decision")
const { applyMandateDecision } = await import("../src/lib/geo-workflow/mandate")
const { createWorkspaceClient, patchWorkspaceClient } = await import("../src/lib/workspace-store")

const models: ModelKey[] = ["qwen", "doubao"]
const topic = "真空泵的保修期是多久？"
const owner = "mandate-test-owner"
const quote = "真空泵的保修期为两年。"
const asset = { id: "pump-warranty", title: "真空泵保修期", kind: "service", content: quote,
  subjectName: "样例泵业", status: "verified", sourceFileName: "保修手册.pdf", sourceLocator: "第 3 页" }
const fieldQuestion = "样例泵业 A12 的额定压力是多少？"
const specification = "样例泵业 A12 的额定压力为 2.5 MPa。"

function step(id: GeoWorkflowStep["id"], data: Record<string, unknown>): GeoWorkflowStep {
  return { id, label: id, status: "succeeded", requestId: id, admittedCredits: 0, estimatedCredits: 0, children: [], outputRefs: [], data }
}

function detection(id: "baseline" | "retest", hits: number[], totals = [1, 1], question = topic, tested = models) {
  const answers = totals.reduce((sum, count) => sum + count, 0)
  const ourMentions = hits.reduce((sum, count) => sum + count, 0)
  const row = { question, answers, ourMentions, perModel: tested.map((model, i) => ({ model, mentions: hits[i], total: totals[i] })) }
  const sample = step(id, { result: { aggregated: { questionStats: [row], totalSlots: answers, ourMentions } } })
  sample.children.push({ kind: "penetration", id: id + "-job", requestId: id, status: "succeeded" })
  return sample
}

try {
  const badAssets = [
    { ...asset, id: "other-brand", subjectName: "其他品牌" },
    { ...asset, id: "unreviewed", status: "provided" },
    { ...asset, id: "near-miss", content: "压滤机的保修期为一年。" },
    { ...asset, id: "question-only", content: topic },
  ]
  const saved = await createWorkspaceClient(owner, { id: "pump", name: "样例泵业", ourBrand: "样例泵业",
    knowledgeBase: { assets: badAssets } })
  const publication = step("publishing", { receipts: [{ id: "pub-1", url: "https://example.test/articles/1" }] })
  const before = detection("baseline", [0, 0])
  const now = "2026-11-20T09:30:00.000Z"
  const run: GeoWorkflowRun = {
    id: "run-1", requestId: "req-1", inputHash: "fixture", ownerUserId: owner, actorUserId: owner, billingUserId: owner,
    clientId: "pump", clientName: "样例泵业", clientSnapshot: saved.client,
    input: { clientId: "pump", maxCredits: 100, models, questions: [topic],
      mandate: { targetMentionPercent: 50, maxRounds: 2, deadline: "2030-01-01T00:00:00.000Z" } },
    steps: [step("questions", { questions: [topic] }), before, step("planning", {}), step("content", {}), step("transfer", {}),
      publication, step("delay", {}), detection("retest", [0, 0]), step("report", {})],
    status: "running", stage: "fixture", outputRefs: [], mandate: { round: 1, history: [] },
    progressPercent: 90, estimatedCredits: 20, admittedCredits: 20, maxCredits: 100, newsPublishes: 0, createdAt: now, updatedAt: now,
  }
  const stopped = structuredClone(run)
  const handoff = await decideMandateRound(stopped)
  assert.equal(handoff.action, "handoff", "a retrieval hit alone is insufficient")
  applyMandateDecision(stopped, handoff, now)
  assert.equal(stopped.status, "blocked")
  assert.deepEqual(stopped.steps, run.steps)
  await patchWorkspaceClient({ userId: owner, clientId: run.clientId, expectedVersions: saved.versions, unsetFields: [],
    patch: { knowledgeBase: { ...saved.client.knowledgeBase!, assets: [ ...saved.client.knowledgeBase!.assets,
      { ...saved.client.knowledgeBase!.assets[0], ...asset, kind: "service", status: "verified" },
      { ...saved.client.knowledgeBase!.assets[0], id: "A12-spec", kind: "product", title: "A12 出厂规格",
        subjectName: "样例泵业", evidenceLevel: "primary", content: specification } ] } } })
  const revision = await decideMandateRound(run)
  assert.equal(revision.action, "revise")
  assert.equal(revision.topic, topic)
  assert.deepEqual(revision.evidenceIds, [asset.id])
  assert.equal(revision.evidenceQuote, quote, "manual KB change visible without changing workflow snapshot")
  const resumed = await decideMandateRound(stopped)
  assert.deepEqual(resumed, revision)
  applyMandateDecision(stopped, resumed, now)
  assert.equal(stopped.status, "queued")
  assert.equal(stopped.mandate?.round, 2)
  assert.deepEqual(stopped.mandate?.history.map(entry => entry.decision), ["handoff", "revise"])
  assert.deepEqual(stopped.articleTasks, [{ question: topic, matchedAdvantage: quote, knowledgeAssetIds: [asset.id] }])
  const stepOf = (workflow: GeoWorkflowRun, id: GeoWorkflowStep["id"]) => workflow.steps.find(item => item.id === id)!
  assert.deepEqual(stepOf(stopped, "baseline").children, stepOf(run, "retest").children)
  for (const id of ["planning", "content", "transfer", "publishing", "delay", "retest", "report"] as const) {
    assert.equal(stepOf(stopped, id).status, "pending")
    assert.notEqual(stepOf(stopped, id).requestId, stepOf(run, id).requestId)
    assert.deepEqual(stepOf(stopped, id).children, [])
  }
  const observed = structuredClone(run)
  applyMandateDecision(observed, { action: "observe", reason: "按原口径复测" }, now)
  assert.deepEqual(observed.steps.filter(item => item.status === "pending").map(item => item.id), ["delay", "retest", "report"])
  assert.notEqual(stepOf(observed, "retest").requestId, stepOf(run, "retest").requestId)
  assert.deepEqual(stepOf(observed, "baseline"), stepOf(run, "baseline"))
  assert.deepEqual(stepOf(observed, "publishing"), publication)
  for (const limit of ["budget", "round_limit"] as const) {
    const limited = structuredClone(run)
    if (limit === "budget") limited.maxCredits = limited.admittedCredits
    else limited.mandate!.round = limited.input.mandate!.maxRounds
    applyMandateDecision(limited, revision, now)
    assert.equal(limited.status, "succeeded")
    assert.equal(limited.mandate?.stopReason, limit)
    assert.equal(limited.mandate?.history.at(-1)?.decision, "revise")
    assert.deepEqual(limited.steps, run.steps, "termination must not schedule new writing, publishing or measurements")
    assert.equal(limited.admittedCredits, run.admittedCredits)
  }
  assert.equal((await decideMandateRound({ ...run, mandate: { round: 2, history: [
    { decision: "revise", round: 1, at: now, refs: [], admittedCredits: 20,
      reason: revision.reason, topic, evidenceQuote: quote, evidenceIds: [asset.id] },
  ] } })).action, "observe", "do not republish the same evidence for the same question")

  const decide = (retest: GeoWorkflowStep, publish = publication) => decideMandateRound({ ...run, steps: [before, publish, retest] })
  assert.equal((await decide(detection("retest", [1, 0]))).action, "complete", "the exact target is sufficient")
  assert.equal((await decide(detection("retest", [0, 0], [2, 1]))).action, "observe", "changed sample weights")
  assert.equal((await decide(detection("retest", [1], [1], topic, ["qwen"]))).action, "observe", "missing model")
  assert.equal((await decide(detection("retest", [0, 0], [1, 1], "其他问题"))).action, "observe", "changed question")
  assert.equal((await decide(detection("retest", [0, 0], [1, 1], topic, ["qwen", "qwen"]))).action, "observe", "duplicate cell")
  assert.equal((await decide(detection("retest", [2, 0]))).action, "observe", "invalid mention count")
  const duplicate = detection("retest", [1, 0])
  duplicate.children[0].id = before.children[0].id
  assert.equal((await decide(duplicate)).action, "observe", "an original job cannot serve as its own independent retest")
  assert.equal((await decide(detection("retest", [1, 0]), step("publishing", { receipts: [{ id: "pub-1", url: "" }] }))).action, "handoff")
  async function decideParameter(answer: string) {
    const retest = detection("retest", [1, 1], [1, 1], fieldQuestion)
    Object.assign(retest.data.result as object, { byModel: Object.fromEntries(models.map(model =>
      [model, [{ question: fieldQuestion, answer }]])) })
    return decideMandateRound({ ...run, input: { ...run.input, questions: [fieldQuestion] },
      steps: [detection("baseline", [0, 0], [1, 1], fieldQuestion), publication, retest] })
  }
  const correction = await decideParameter("样例泵业 A12 的额定压力为 3 MPa。")
  assert.equal(correction.action, "revise", "brand mention alone does not establish parameter accuracy")
  assert.deepEqual(correction.evidenceIds, ["A12-spec"])
  assert.equal(correction.evidenceQuote, specification)
  assert.equal((await decideParameter(specification)).action, "complete")
  assert.equal((await decideParameter("样例泵业 A120 的额定压力为 3 MPa。")).action, "handoff", "different product")
  assert.equal((await decideParameter("样例泵业 A12 的额定压力为 3 mPa。")).action, "handoff", "unit case is significant")
  assert.equal((await decideParameter("同类品牌 A12 的额定压力为 3 MPa。")).action, "handoff", "different brand")
  console.log("GEO mandate decisions passed")
} finally {
  await rm(directory, { recursive: true, force: true })
}
