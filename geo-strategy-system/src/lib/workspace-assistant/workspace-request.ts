import "server-only"
import { randomUUID } from "node:crypto"
import { requireOperationAccess } from "@/lib/team-access"
import { businessAdvice } from "./advice"
import { geoNumberValue } from "./geo-language"
import { readAssistantHistory } from "./history"
import { answer } from "./plans"
import type { AssistantState } from "./store"

const weakTopic = /薄弱(?:的)?(?:问题|选题|环节)|表现最差的(?:问题|选题)|提及率最低的(?:问题|选题)/u
const writeStart = /(?:给|面向|针对|为)[^，,。；;]{1,35}?(?=写|撰写|起草)|(?:写|撰写|起草)(?:[零一二两三四五六七八九十\d]+篇|一组|文章)/u

function cleanWriting(instruction: string) {
  return instruction.replace(/(图文|图卡)(?:发我|给我|供我|让我)?下载(?=[，,。；;\s]|$)/gu, "$1")
    .replace(/(?:[,，。；;]|^)(?:第[零一二两三四五六七八九十\d]+篇|其余|剩下的|其他稿件)?(?:先|只|暂时)?(?:保留|留作?|存为?|保存为?)草稿(?:就好|即可)?(?=[,，。；;]|$)/gu, "")
    .replace(/[,，。；;\s]+$/u, "")
}

// The read step must supply a real question before a paid writing plan can be offered.
export async function handleResearchWriting(state: AssistantState, text: string, write: (instruction: string, topic: string) => Promise<void>) {
  const weak = weakTopic.exec(text)
  const writing = writeStart.exec(text)
  if (!weak || !writing || /^(?:如果|假如|如何|怎么)|(?:多少积分|会收费吗|能做吗)[？?。]?$/u.test(text)) return false
  const clauses = text.slice(0, Math.min(weak.index, writing.index)).split(/[，,；;。]/u)
  while (clauses.length && /^(?:(?:请|再|然后|接着|并|帮我|从中|就|围绕|挑|选|找|一个|最|那个|刚才的|上面|据此|根据|的|\s))*$/u.test(clauses.at(-1)!)) clauses.pop()
  let topic = state.lastHistoryTopic
  if (clauses.length) {
    const history = await readAssistantHistory(state.scope, clauses.join("，"))
    if (!history) return false
    answer(state, history.text, history.links?.length ? { links: history.links } : undefined)
    state.lastHistoryTopic = topic = history.weakQuestion
  }
  if (!topic) {
    answer(state, "这次没有可据以选题的薄弱问题。可以指定检测平台和时间来查记录，也可以直接给我一个写作主题。")
    return true
  }
  const instruction = cleanWriting(text.slice(writing.index))
  if (!instruction) return false
  await write(instruction, topic)
  return true
}

async function deliverImage(state: AssistantState, text: string) {
  if (!/下载|打包/u.test(text) || !/图文|图卡|发布文案|图片/u.test(text) || /(?:写|生成|做成|制作).{0,20}(?:下载|打包)/u.test(text) && !/刚(?:刚)?(?:写|生成|做成|制作)/u.test(text)) return false
  await requireOperationAccess({ ...state.scope, module: "article", action: "export" })
  let images = state.outputs.filter(output => output.kind === "imageText" && output.version)
  const ref = /第\s*([零一二两三四五六七八九十\d]+)\s*(篇|份|套|组)/u.exec(text)
  const title = /[《“「]([^》”」]+)[》”」]/u.exec(text)?.[1]
  if (ref) {
    const index = geoNumberValue(ref[1]) - 1
    if (ref[2] === "篇") {
      const source = state.latestArticles[index]
      images = images.filter(image => source ? image.sourceId === source : !state.latestArticles.length && image.ordinal === index + 1)
    } else images = images.slice(index, index + 1)
  }
  if (title) images = images.filter(image => image.title.includes(title) || state.outputs.some(a => a.id === image.sourceId && a.title.includes(title)))
  if (/刚(?:才|刚)|最新|最后/u.test(text) && images.length) images = images.slice(-1)
  if (!images.length) answer(state, "当前对话还没有这份已完成的图文。可以先指定一篇文章做成图文。")
  else if (images.length > 1 && !/全部|所有|都(?:打包|下载)/u.test(text)) {
    const catalog = state.outputs.filter(output => output.kind === "imageText" && output.version)
    answer(state, "你想下载哪份？可以回复“下载第几份图文”。\n" + images.map(i => `第 ${catalog.indexOf(i) + 1} 份《${i.title}》`).join("、"))
  }
  else state.messages.push({ id: randomUUID(), role: "assistant", text: images.map(i => "《" + i.title + "》").join("、") + "的图片和发布文案已可下载。", downloadIds: images.map(i => i.id) })
  return true
}

export async function readSavedModuleResult(state: AssistantState, raw: string) {
  const text = raw.trim().replace(/^(?:请|帮我|途途[，, ]*)+/u,"")
  if (!/^(?:查看|看看|查询|查一下|看一下|读取|展示|打开)/u.test(text)
    || !/(?:结果|结论|评分|摘要|概览|报告|策略)[。？?]?$/u.test(text)
    || /[《“「]|(?:本轮|上一?轮|第.{1,4}轮|上周|本周|前天|昨天|历史|计划|清单|列表|下载|PDF|专业报告|生成|重新|再做|删除|然后|再把|接着)/iu.test(text)) return false
  const section = /竞品对比|竞品分析/u.test(text) ? "compare" : /官网诊断|网站诊断|诊断/u.test(text) ? "diagnosis"
    : /调研/u.test(text) ? "research" : /难度/u.test(text) ? "difficulty" : /关键词/u.test(text) ? "keywordStrategy" : undefined
  if (!section) return false
  const {deliveryView} = await import("./client-portal-data")
  const {runWithAgentActor} = await import("@/lib/agent/actor-context")
  const result=await runWithAgentActor({userId:state.scope.userId,tokenId:"workspace-assistant",traceId:randomUUID()},()=>deliveryView(state.scope).overview(section))
  answer(state,result)
  return true
}

export async function handleWorkspaceRequest(state: AssistantState, text: string, write: (instruction: string, topic: string) => Promise<void>) {
  if (await handleResearchWriting(state, text, write) || await deliverImage(state, text)) return true
  const advice = await businessAdvice(state.scope, text)
  if (advice !== undefined) { answer(state, advice); return true }
  return false
}
