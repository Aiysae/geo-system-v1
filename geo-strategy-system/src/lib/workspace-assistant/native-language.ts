import type { ModelKey } from "@/types"
import { geoNumberValue } from "./geo-language"

export type NativeIntent =
  | { kind: "detect"; models: ModelKey[]; questions?: string[]; count?: number; samples?: number }
  | { kind: "competitors"; names?: string[]; industry?: string; decisionFocus?: boolean }
  | { kind: "keywords"; brief?: string }
  | { kind: "rewrite"; ordinal?: number; title?: string; instruction: string }
  | { kind: "report"; previousWeek: boolean; targetDate?: string }
export type NativeRequest = NativeIntent | { kind: "receipts"; channel: "all" | "owned" | "media" }
  | { kind: "help"; text: string }
const aliases: [ModelKey, RegExp][] = [
  ["doubao", /豆包|doubao/i], ["deepseek", /深度求索|deepseek/i], ["kimi", /kimi|月之暗面/i],
  ["qwen", /千问|qwen/i], ["hunyuan", /元宝|混元|hunyuan/i], ["ernie", /文心|ernie/i], ["zhipu", /智谱|zhipu/i],
]
export const namedModels = (text: string): ModelKey[] => aliases.filter(([, pattern]) => pattern.test(text)).map(([model]) => model)
const asked = /(?:我想(?:问|知道|了解)|(?:怎么|如何|怎样)(?:才能)?(?:生成|制定|做|写|检测|查|改写)|(?:能不能|可不可以|是否可以|是否需要))|^(?:请问|如果|假如|假设|是否|能否|你能|你会|能不能|可以吗|怎么样|怎么|为什么)|(?:[能可]以吗|多少钱|多少(?:钱|积分)|几个积分|费用|多久|会怎样|怎么做|怎么操作|如何操作|是什么)[？?。！!]*$/u
const negated = /(?:先不|不要|别|不必|暂不|不用|无需)(?:再)?(?:帮我)?(?:查|对比|改|重写|写|生成|检测|运行|做|测)/u
const editing = /改写|重写|润色|改(?:得|成|为)|写得|更口语|口语化|调整(?:一下)?(?:语气|风格)|控制在.{0,10}字|(?:改短|精简|缩短|压缩).{0,8}\d+\s*字/u
const article = /(?:另一|另外一|剩下那)篇|第[零一二两三四五六七八九十\d]+[篇份]|[这那]篇|[该此]稿|《[^》]+》/u
export function parseNativeRequest(raw: string): NativeRequest | undefined {
  const text = raw.normalize("NFKC").trim()
  const outside = text.replace(/“[^”]*”|「[^」]*」|《[^》]*》|"[^"]*"/gu, "标题")
  if (negated.test(outside) || /完整\s*GEO|一轮.{0,8}(运营|优化)/iu.test(outside)) return
  if (/回执|发布链接/u.test(text) && !/这轮|本轮|上轮|上一轮|上次运营/u.test(text)
    && !/生成|撰写|改写|给.{0,10}写|创建|提交|录入|伪造|删除/u.test(outside)) {
    if (/(?:如何|怎么|是什么|指什么|为什么)/u.test(outside)) return
    return { kind: "receipts", channel: /自有|自媒体/u.test(text) ? "owned" : /媒体|新闻|订单/u.test(text) ? "media" : "all" }
  }
  if (/(?:写|起草|生成|撰写|创作)(?:.{0,65})(?:的文章|的稿件|的文案)|关于.{1,60}(?:文章|图文)|(?:改|转|做|做成|改成|转成|改为)(?:一份|一套|一组)?图文/u.test(outside)) return
  if (!article.test(text) && /(?:之前|上周|上次|前一周|本周|这周|昨天|历史|最近).{0,30}(?:提及|渗透|检测结果)/u.test(outside) && !/重新测|再测|跑一次/u.test(outside)) return
  if (/^(?:请|帮我|麻烦)?(?:查看|看看|查询|查一下|打开|给我看|展示|列出)/u.test(outside) && !/重新(?:生成|检测|测)|再测|新做/u.test(outside)) return
  let intent: NativeIntent | undefined
  if (article.test(text) && editing.test(outside)) {
    const ordinal = text.match(/第([零一二两三四五六七八九十\d]+)[篇份]/u)?.[1]
    intent = { kind: "rewrite", ordinal: ordinal ? geoNumberValue(ordinal) : undefined, title: text.match(/《([^》]+)》/u)?.[1], instruction: text }
  } else if (/周报/u.test(text) && /生成|写|起草|做|出一份|整理/u.test(outside)) {
    intent = { kind: "report", previousWeek: /上周|上星期|上礼拜/u.test(text), targetDate: text.match(/\b\d{4}-\d{2}-\d{2}\b/u)?.[0] }
  } else if (/(?:竞品|竞争对手).*(?:对比|对照|比一比|分析)|(?:对比|比较|比一比|分析).*(?:竞品|竞争对手)/u.test(outside)) {
    const named = text.match(/(?:竞品|竞争对手)[：:\s]*(.+?)(?:进行)?(?:的)?(?:对比|分析|比较)[。！!]*$/u)?.[1]
      || text.match(/(?:竞品|竞争对手)[：:\s]*([^，。；;]+)$/u)?.[1]
    const names = named?.trim().replace(/^(?:对比|分析|比较)[：:\s]*/u, "").replace(/[。？?！!]$/u, "")
    intent = { kind: "competitors", ...(names && !/对比|分析|比较|有哪些|一下|[我们我它]们/u.test(names) ? { names: splitNativeList(names) } : {}) }
  } else if (/关键词(?:布局|规划|策略|方案)/u.test(text) && /生成|给|做|规划|制定|重做|出一份/u.test(outside)) {
    intent = { kind: "keywords", brief: text }
  } else if (/(?:检测|测一[下次]|测测|测一下|测一测|单独测|只测|重新测|测.{0,10}提及率)/u.test(outside)
    && /提及|渗透率|品牌能见度|可见度|单独.{0,8}检?测|只检测|豆包|千问|deepseek|kimi/iu.test(outside)) {
    const quoted = [...text.matchAll(/“([^”]+)”|「([^」]+)」|"([^"]+)"/gu)].map(m => m[1] || m[2] || m[3])
    const question = text.match(/(?:用(?:这(?:个|道))?问题|检测问题|问题是|问题为|问题[：:])[：:\s]*(.+)$/u)?.[1]
    if (/(?:排除|除了|仅限|跳过|不(?:用|要|含|选|测)|别测|海外|其他所有).{0,8}(?:豆包|千问|元宝|混元|文心|智谱|kimi|deepseek|模型)/iu.test(outside))
      return { kind: "help", text: "请列出要参与本次检测的模型，例如“只测豆包和千问”。" }
    const count = outside.match(/([零一二两三四五六七八九十百\d]+)\s*(?:道|个|条)(?:检测)?(?:问题|疑问句)/u)?.[1]
    const samples = outside.match(/(?:采样|每题(?:检测|测|采样)?)([零一二两三四五六七八九十\d]+)次/u)?.[1]
    intent = { kind: "detect", models: namedModels(outside), questions: quoted.length ? quoted : question ? [question] : undefined,
      ...(count ? { count: geoNumberValue(count) } : {}), ...(samples ? { samples: geoNumberValue(samples) } : {}) }
  }
  if (!intent) return
  if (asked.test(outside)) return { kind: "help", text: /多少钱|多少(?:钱|积分)|几个积分|费用/u.test(outside) ? "可以先询价。请回复“询价”加上要做的具体事项，我会列出预计积分。" : "这是工作台已有的功能。可以在这里说明要处理的企业资料、检测模型或稿件，途途会先列出范围和积分供你核对。" }
  if (/(?:[，,；;。]|然后|顺便|并且|再|同时)\s*(?:还要|帮我|把|将)?(?:给.{0,12}写|再?写|发布|发到|提交|删除|检测|改写|生成|导出)/u.test(outside)
    || /(?:并|且|再|然后|顺便)(?:直接)?(?:发布|发到|提交|删除)/u.test(outside)) {
    return { kind: "help", text: "这句话包含多个操作。请先指定第一步，我会在动手前列出它的范围。" }
  }
  if (intent.kind === "report" && /发布|分享|发送|报送|发给/u.test(outside)) return { kind: "help", text: "我可以先生成周报草稿供你核对。请回复“生成周报”，并在看过草稿后决定分享对象。" }
  return intent
}
export function splitNativeList(raw: string) {
  return [...new Set(raw.split(/[、,，；;\n]|(?:以及|和)/u).map(s => s.trim()).filter(Boolean))]
}
