import "server-only"
import { z } from "zod"
import { namedModels, type NativeRequest } from "./native-language"
import { geoNumberValue } from "./geo-language"

const domains = {
  competitors: /竞品|同行|对手/u, keywords: /关键词|搜索词|长尾词/u,
  detect: /豆包|千问|提及|渗透率|推荐率|可见度|DeepSeek|Kimi/iu,
  rewrite: /稿件|文案|篇|原稿|《[^》]+》/u, report: /周报|周度|一周.*(?:简报|报告)/u,
}
const choice = z.discriminatedUnion("kind", [
  z.strictObject({ kind:z.literal("competitors"), names:z.array(z.string().min(1).max(200)).min(1).max(5) }),
  z.strictObject({ kind:z.literal("detect") }), z.strictObject({ kind:z.literal("keywords") }),
  z.strictObject({ kind:z.literal("report") }), z.strictObject({ kind:z.literal("rewrite") }),
  z.strictObject({ kind:z.literal("clarify") }),
])
const instructions = "你识别中文工作台用户明确委托的新任务，只输出 JSON。竞品联网对比返回 {kind:'competitors',names:[原话出现的竞品名称]}；品牌提及新检测 detect，关键词策略 keywords，上周或本周的周报草稿 report，指定稿件修改 rewrite，其他返回 clarify。除竞品名称外只返回 kind。使用双引号。禁止猜测名称；咨询、只想查询既有资料、费用、否定、需执行多件事、超出这些动作均返回 clarify。"
function hint(text: string): NativeRequest {
  const scope = domains.competitors.test(text) ? "可以比较当前企业和指定竞品。请告诉我参与对比的企业名称和关注点。"
    : domains.keywords.test(text) ? "你是想查看已有关键词，还是重新生成关键词策略？"
      : domains.detect.test(text) ? "你是想看已有检测记录，还是重新检测？如需新检测，请说明模型和检测问题。"
        : domains.report.test(text) ? "你想看已有周报，还是生成新的周报草稿？"
          : "要改哪一篇稿件？请告诉我稿名或序号，以及要改的地方。"
  return { kind: "help", text: scope }
}
export function canInterpretNativeRequest(text: string) {
  if (text.length > 600 || !Object.values(domains).some(pattern => pattern.test(text))) return false
  if (!/^(?:途途[，, ]*)?(?:帮我|替我|请你|麻烦你?|我(?:想|需要)让你|给我)/u.test(text)) return false
  if (/(?:不用|先不|暂不|不要|别|假如|如果|能不能|你能|是什么|为什么|如何操作|怎么操作|多少钱|多少积分|历史|最近|[本这上前]周|上上周|[本这上前]月|上个月|这星期|上星期|昨天|前天|[本这上前]一?轮|这一组|上一次|上次|查询|查看|已有|以前|原先|原来的结果|然后|同时|顺便|再给|再帮|发布|发送|发给|删除|充值|完整\s*GEO|预算)/iu.test(text)) return false
  if (/把.+做成图文|写.{0,15}(?:篇|文章)|做.{0,5}图文/u.test(text)) return false
  return /查查|比比|看看|找找|弄|研究|梳理|盘(?:一)?盘|盘点|整理|测|跑|改|调(?:整)?|重做|重来|换|润|出一份|做一份|查一遍/u.test(text)
}
async function classify(text: string, userId: string) {
  const { resolveArticleAuxiliaryModel } = await import("@/lib/article-models")
  const { runArticleModelChat } = await import("@/lib/article-model-runtime")
  const response = await runArticleModelChat(await resolveArticleAuxiliaryModel(), {
    system: instructions, user: JSON.stringify({message:text}), jsonMode:true, mode:"judge", thinking:"disabled", webPolicy:"disabled",
    temperature:0, maxTokens:160, requestTimeoutMs:6_000, totalTimeoutMs:8_000, label:"工作台单项任务识别",
    usageContext:{ userId, task:"workspace_assistant_native_intent" },
  })
  return JSON.parse(response.content.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/giu, ""))
}

export async function interpretNativeRequest(text: string, userId: string, infer = classify): Promise<NativeRequest | undefined> {
  if (!canInterpretNativeRequest(text)) return
  let picked: z.infer<typeof choice>
  try { picked = choice.parse(await infer(text,userId)) } catch { return hint(text) }
  if (picked.kind === "clarify" || !domains[picked.kind].test(text)) return hint(text)
  if (picked.kind === "competitors") {
    if (!picked.names.every(name => text.includes(name))) return hint(text)
    return { kind:"competitors", names:picked.names, decisionFocus:/采购决策|选购|决策|怎么选/u.test(text) }
  }
  if (picked.kind === "detect") {
    if (!/(?:测|重新跑|新跑|跑一遍)/u.test(text) || /题|问题|[“「"]|采样|每次|每题|\d/u.test(text)) return hint(text)
    return { kind:"detect", models:namedModels(text) }
  }
  if (picked.kind === "keywords") return { kind:"keywords", brief:text }
  if (picked.kind === "report") {
    if (/\d|前年|去年|上上周|前几周|前一周/u.test(text)) return hint(text)
    return { kind:"report", previousWeek:/上周|上星期/u.test(text) }
  }
  const ordinal = text.match(/第([零一二两三四五六七八九十\d]+)篇/u)?.[1]
  return { kind:"rewrite", ordinal:ordinal ? geoNumberValue(ordinal) : undefined, title:text.match(/《([^》]+)》/u)?.[1], instruction:text }
}
