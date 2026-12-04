import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import type { AssistantConversation } from "../../src/lib/workspace-assistant/types"
import { until, type Fixture } from "./harness.mjs"

export async function checkGeoIntake(f: Fixture) {
  const clientId = "geo-chat-intake"
  const cookie = f.memberCookie
  const command = "给当前企业跑一轮完整 GEO 运营，只存草稿"
  const source = "ASSISTANT-V2-INTAKE 隔离探针的受众访谈。探针独有已核实的校准码 FIXTURE-SIGNED-4731。采购负责人关注随箱校准记录。"
  await f.api("/api/workspace/clients", { cookie, statuses: [201], body: { client: {
    id: clientId, name: "隔离探针", ourBrand: "隔离探针", industry: "仪器", competitors: [],
    questions: ["采购探针怎么核验随箱校准记录？"], selectedModels: ["qwen"], knowledgeBase: { schemaVersion: 2, assets: [] },
  } } })
  const send = async (message: string, attachmentId?: string, requestId: string = randomUUID()): Promise<AssistantConversation> =>
    (await f.api("/api/workspace-assistant", { cookie, body: { requestId, message, clientId, attachmentId } })).data.conversation
  const read = async (): Promise<AssistantConversation> => (await f.api("/api/workspace-assistant?clientId=" + clientId, { cookie })).data.conversation
  const runs = async () => (await f.api("/api/geo-workflows?clientId=" + clientId, { cookie })).data.runs
  const balance = () => f.getCredits(f.member.id)
  const credit = (delta: number) => f.adjustCreditsByAdmin({ userId: f.member.id, operatorUserId: f.admin.id, operationId: randomUUID(), delta })
  const last = (conversation: AssistantConversation) => conversation.messages.at(-1)?.text || ""
  const form = new FormData()
  form.set("clientId", clientId)
  form.set("requestId", randomUUID())
  form.set("files", new File([source], "受众访谈.txt", { type: "text/plain" }))
  const attachment = (await f.api("/api/workspace-assistant/attachments", { cookie, body: form })).data.attachment
  const price = attachment.estimatedCredits as number
  assert.ok(price > 0)
  const initial = await balance()
  if (initial) await credit(-initial)
  assert.match(last(await send(command, attachment.id)), /积分上限/)
  assert.match(last(await send("开始提取")), /积分上限/)
  assert.match(last(await send("预算 0 积分")), /超过总预算/)
  assert.match(last(await send("预算 100 积分")), /余额不足/)
  assert.equal((await runs()).length, 0)
  assert.equal(await balance(), 0)
  await credit(200)
  assert.match(last(await send("开始提取")), /开始提取.*核对资料/)
  assert.equal(await balance(), 200)
  assert.equal((await send("开始提取")).status, "running")
  await until(async () => {
    const state = await read()
    assert.notEqual(state.status, "failed", last(state))
    return state.messages.at(-1)?.materials?.some(item => item.selectable)
  }, "GEO attachment awaiting formal review")
  assert.equal(200 - await balance(), price)
  assert.equal((await runs()).length, 0)
  assert.match(last(await send("确认发布")), /确认资料/)
  const receipt = randomUUID()
  const approved = await send("确认资料", undefined, receipt)
  assert.match(last(approved), new RegExp("预算上限 " + (100 - price) + " 积分"))
  assert.deepEqual(await send("确认资料", undefined, receipt), approved)
  assert.equal((await runs()).length, 0)

  await f.stopService("worker")
  try {
    const runId = (await send("开始")).workflow?.id
    assert.ok(runId)
    const run = (await runs())[0]
    assert.equal(run.id, runId)
    assert.equal(run.input.maxCredits, 100 - price)
    assert.equal(run.input.knowledge.mode, "reuse")
    await send("取消 GEO 运营")
    await send("确认取消")
  } finally { f.startWorker() }
  await until(async () => (await runs())[0]?.status === "cancelled", "cancel isolated native run before dispatch")
  assert.equal(200 - await balance(), price)

  const reuse = await send(command + "，预算 100 积分", attachment.id)
  assert.match(last(reuse), /本批资料提取预计 0 积分/)
  assert.equal((await send("开始提取")).status, "running")
  await until(async () => {
    const restored = await read()
    return restored.status === "waiting" && /预算上限 100 积分/.test(last(restored))
  }, "already reviewed attachment returns directly to a fresh GEO preview")
  assert.equal((await runs()).length, 1)
  assert.equal(200 - await balance(), price)
  await send("取消")

  const inline = command + "，预算 100 积分\n资料如下：\n" + source
  assert.match(last(await send(inline)), /开始提取/)
  assert.match(last(await send("取消")), /已撤回/)
  assert.equal(200 - await balance(), price)
  assert.match(last(await send(inline)), /开始提取/)
  await send("开始提取")
  await until(async () => {
    const state = await read()
    assert.notEqual(state.status, "failed", last(state))
    return state.status === "idle" && /本轮 GEO 运营已停止/.test(last(state))
  }, "duplicate-only new batch stops GEO without using old facts")
  await send("开始")
  assert.equal((await runs()).length, 1)
  assert.equal(200 - await balance(), 2 * price)
  return { attachment: attachment.files[0].name, totalBudget: 100, extractionCredits: price, nativeBudget: 100 - price,
    completedReuseCredits: 0, combinedQuotesChecked: true, duplicateOnlyStopped: true }
}
