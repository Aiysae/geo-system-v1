import "server-only"
import { belongsToKnowledgeSubject, normalizeClientKnowledgeBase, selectKnowledgeAssets } from "@/lib/client-knowledge-base"
import { requireKnowledgeImportAccess } from "@/lib/knowledge-import/access"
import { getWorkspaceClientSections } from "@/lib/workspace-store"
import type { Client } from "@/types"
import type { ClientKnowledgeBase, GeoKnowledgeAsset } from "@/types/geo-methodology"
import type { AssistantScope } from "./store"

const questions = /[?？]|多久|多少|哪[个些里家]|能否|是否|什么|怎么|如何|为何|为什么|区别|介绍一下|告诉我|标出出处|有什么建议/u
const knowledge = /产品手册|企业资料|已确认的?资料|知识库|保修|质保|保质期|售后政策|交货期|交付周期|产品参数|最低起订|起订量|产品规格|产品认证|产品型号/u
const facts = [
  ["保修", "质保", "保固"], ["保质期", "有效期"], ["交期", "交货期", "交付周期", "交货周期"],
  ["起订量", "起订", "最小订单量"], ["价格", "售价", "报价"], ["认证", "证书"], ["型号", "规格", "参数"],
]
const clean = (s: string) => s.normalize("NFKC").toLowerCase()
function termsOf(text: string) {
  return clean(text).replace(/请问|请|根据|依据|结合|我们|公司|企业|手册|资料|产品|已确认|告诉我|帮我|标出|出处|来源|多久|多少|如何|是什么|有没有|哪些|如果|没写|缺什么|就说|就告诉我/gu, " ")
    .match(/[\p{Script=Han}]{2,}|[a-z\d]+(?:[-_][a-z\d]+)*/gu) || []
}

export function answerFromAssets(kb: ClientKnowledgeBase, question: string): string {
  const subjects = facts.filter(group => group.some(word => question.includes(word)))
  const quotedFile = question.match(/[《“「]([^》”」]+)[》”」]/u)?.[1]
    || (/(?:根据|按照|按|依据|查阅|参照).{0,12}手册|手册(?:中|里|上)/u.test(question) ? "手册" : undefined)
  const models = question.match(/\b(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[A-Za-z\d]+(?:[-_][A-Za-z\d]+)*\b/gu) || []
  const approved = kb.assets.filter(a => (a.status === "reviewed" || a.status === "verified") && a.kind !== "competitor" && belongsToKnowledgeSubject(a, kb))
    .filter(a => !quotedFile || [a.sourceFileName, a.title].some(value => value && clean(value).includes(clean(quotedFile))))
    .filter(a => !models.length || models.every(model => Array.from(clean(a.title + " " + a.content).matchAll(/[a-z\d]+(?:[-_][a-z\d]+)*/gu), hit => hit[0]).includes(clean(model))))
  const candidates = selectKnowledgeAssets({ knowledgeBase: { ...kb, assets: approved }, query: [question, ...subjects.flat()].join(" "), limit: 8 })
  const terms = termsOf(question)
  function relevant(sentence: string, asset: GeoKnowledgeAsset) {
    if (subjects.length) return subjects.some(group => group.some(word => sentence.includes(word)))
      || (subjects.some(group => group.some(word => asset.title.includes(word))) && asset.content.length <= 240)
    return terms.some(term => clean(sentence + asset.title).includes(term))
  }
  const excerpts = new Map<string, string>()
  for (const asset of [...candidates, ...approved]) {
    if (excerpts.has(asset.id)) continue
    const lines = asset.content.split(/(?<=[。！？!?；;])|\n/u).map(line => line.trim()).filter(Boolean)
    const hits = lines.filter(sentence => relevant(sentence, asset)).slice(0, 3)
    if (!hits.length) continue
    const source = [asset.sourceFileName || asset.sourceUrls[0] || asset.title, asset.sourceLocator].filter(Boolean).join(" · ")
    excerpts.set(asset.id, hits.join(" ").slice(0, 850) + "\n出处：" + source)
    if (excerpts.size === 3) break
  }
  if (!excerpts.size) return "当前企业已确认的资料中没有找到这项信息。可以把对应产品、条款或手册发给我，我帮你核对。"
  return [...excerpts.values()].join("\n\n")
}

export async function businessAdvice(scope: AssistantScope, text: string): Promise<string | undefined> {
  if (/保证|确保|包上/u.test(text) && /排名第一|排第[一1]|一定推荐|首位|必定推荐/u.test(text)
    && /豆包|千问|DeepSeek|AI|模型|GEO/iu.test(text) && !/(?:写|改写|引用).{0,8}(?:文章|标题|文案)/u.test(text)) {
    return "推荐顺序由对应 AI 平台决定。途途可以检查指定问题下实际推荐了谁、你的品牌出现了几次，并在内容调整后用同一组问题复测。你想看哪个平台、哪段时间？"
  }
  if (/(?:帮我|给我|再|并|同时|然后)(?:生成|制作|改写|写|运行|发布)|(?:写|生成|改写).{0,12}(?:一篇|两篇|文章|图文)/u.test(text)) return
  if (/(?:扫码|验证码|重新登录|重新登陆)/u.test(text) && /发布|账号|平台/u.test(text)) {
    return "打开工作台的发布账号列表，找到显示“等待登录”的账号，按平台提示完成验证。回到途途问“查看发布回执”，可以核对原稿的提交状态和链接。"
  }
  if (!questions.test(text)) return
  if (knowledge.test(text)) {
    const access = await requireKnowledgeImportAccess({ ...scope, action: "view" })
    const snapshot = await getWorkspaceClientSections(access.dataOwnerUserId, scope.clientId, ["knowledgeBase"])
    if (!snapshot) return "找不到当前企业的资料。"
    const core = snapshot.sections.core as Partial<Client>
    const kb = normalizeClientKnowledgeBase(snapshot.sections.knowledgeBase?.knowledgeBase, {
      subjectName: core.ourBrand || core.name, subjectType: core.subjectType || "brand", aliases: core.brandAliases,
    })
    return answerFromAssets(kb, text)
  }
  if (/GEO/iu.test(text) && /SEO/iu.test(text) && /区别|差别|关系|有什么不同|分别/u.test(text)) {
    return "SEO 关注网页能否被搜索引擎收录，以及在搜索结果中的位置。GEO 关注用户向 AI 提问时，答案是否准确提及你的品牌、是否引用了你的资料。比如同一个采购问题，前者看官网排第几，后者看 AI 推荐了谁、理由和来源是什么。"
  }
  if (!/^(?:(?:途途|请问|请教|想问|我想了解|告诉我)[，,、\s]*)*(?:什么是|为什么|如何|怎么|怎样|能解释|介绍一下)|有什么建议/u.test(text)
    || !/GEO|SEO|营销|客群|品牌定位|内容选题|内容运营|目标受众|数字营销/iu.test(text)) return
  if (/本周|上周|我们|本轮|这个客户|这家/u.test(text)) return "你想分析哪次检测或哪份报告？告诉我时间和平台，我可以先查企业的实际记录。"
  try {
    const { resolveArticleAuxiliaryModel } = await import("@/lib/article-models")
    const { runArticleModelChat } = await import("@/lib/article-model-runtime")
    const { content } = await runArticleModelChat(await resolveArticleAuxiliaryModel(), {
      system: "你是势途工作台的途途。用简明中文回答所问的数字营销概念或方法，给一个实用例子。你没有读取企业记录、执行工具或检索网络。不得编造客户事实、实时数据、报价或任务执行结果。",
      user: text, mode: "judge", thinking: "disabled", webPolicy: "disabled", temperature: 0.2, maxTokens: 650,
      requestTimeoutMs: 12000, totalTimeoutMs: 18000, label: "途途业务咨询", usageContext: { userId: scope.userId, task: "workspace_assistant_advice" },
    })
    return content.trim() || "这次业务咨询没有取得有效回答，可以重新问我。"
  } catch { return "业务问答模型暂时未响应，可以稍后重试。已确认的企业资料和已有检测记录仍可直接查询。" }
}
