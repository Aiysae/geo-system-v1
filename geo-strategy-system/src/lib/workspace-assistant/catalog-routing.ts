import { AGENT_ACTIONS } from "@/lib/agent/action-catalog"
import { planAgentRequest } from "@/lib/agent/intent-planner"
import type { AgentActionName } from "@/types/agent"

export const catalogDefinitions = AGENT_ACTIONS.filter(action => !action.deprecated)
export const catalogByName = new Map(catalogDefinitions.map(def => [def.name, def]))
export const shortCatalogTitle = (title: string) => title.split(/[；;]/u)[0].trim()

// Frequent operations have unambiguous conversational names even when the intent model is offline.
const aliases: [string, RegExp][] = [
  ["report.create", /(?:生成|导出|制作|出一份|写一份).{0,14}(?:综合|诊断|渗透率|难度|关键词|独立调研|专业|PDF).{0,6}报告|(?:生成|导出).{0,8}报告.{0,5}PDF/iu],
  ["diagnosis.run", /(?:给|对|为)?.{0,12}(?:官网|网站).{0,8}(?:做个|做一次|跑次|跑一次|做下|跑|做)?(?:诊断|体检|可读性检查)|(?:诊断|体检|检查.{0,4}可读性).{0,10}(?:官网|网站)/u],
  ["difficulty.run", /(?:评估|测评|测一下|算算|测算|评一评).{0,20}(?:难度|GEO.{0,4}成本)|(?:GEO|优化).{0,5}(?:难度|成本).{0,4}(?:测评|评估|测算)/iu],
  ["research.run", /(?:做|跑|运行|开展|启动|生成|进行|搞).{0,16}(?:独立|行业|品牌|市场|竞争格局)调研/u],
  ["video.image.run", /(?:重绘|重做|重画|重新生成).{0,16}(?:视频|口播).{0,12}(?:封面|配图|图片)/u],
  ["video.delete", /(?:停止|删除).{0,10}(?:视频任务|视频作品|口播视频)/u],
  ["video.get", /(?:查看|看看|读|打开).{0,6}(?:这条|这个|第.{1,3}条).{0,6}(?:视频|口播)/u],
  ["video.list", /(?:有哪些|列出|看下|查看|看看|打开).{0,9}(?:视频列表|视频作品|视频生产列表|口播列表)/u],
  ["video.run", /(?:生成|做|写|制作|起草|出一条).{0,35}(?:视频文案|数字人口播|口播稿|图文视频|短视频脚本|口播脚本)/u],
  ["image-text.image.run", /(?:重绘|重做|重画|重生|重新(?:生成|画)).{0,30}(?:图文|配图|插图)|(?:图文|图卡).{0,25}(?:重绘|重画)/u],
  ["image-text.list", /(?:列出|看看|查看|显示).{0,8}(?:图文列表|图文作品|图文素材)/u],
  ["image-text.render", /(?:重新排版|开始排版|排版).{0,10}(?:这个|这份|这组|已有)?图文/u],
  ["premium.balance.get", /(?:高级版|高级积分|商业媒体次数|新闻次数).{0,10}(?:余额|剩|还有|有效期)|(?:查|看).{0,12}(?:高级版余额|高级版权益|高级积分余额)/u],
  ["site.deployment.get", /(?:查询|查看|看看|查查).{0,10}官网.{0,8}(?:上线状态|部署状态)/u],
  ["site.deployment.run", /(?:运行|执行|做|开始).{0,8}官网.{0,4}上线检查/u],
  ["site.builder.publish", /(?:发布|上线).{0,8}官网草稿/u],
  ["site.builder.get", /(?:看|查|打开|列出).{0,10}官网(?:草稿|版本|生成记录)/u],
  ["site.builder.prepare", /(?:准备|整理).{0,12}(?:建站资料|官网(?:可用)?资料)/u],
  ["site.builder.generate", /(?:生成|做|搭建|建).{0,8}(?:官网草稿|品牌官网|企业官网)|(?:生成|搭建)官网$/u],
  ["site.article.generate", /(?:写|撰写|生成|起草|创作).{0,30}官网文章|(?:在|给|为).{0,10}官网.{0,7}(?:写|发起创作).{0,7}文章/u],
  ["site.article.manage", /(?:发布|撤回|审核|定时发布|编辑).{0,12}官网文章/u],
  ["site.get", /(?:查看|看看|查询|打开|列出).{0,8}(?:企业官网|官网线索|官网文章|官网配置)$/u],
  ["media.catalog.list", /(?:列出|看看|查|有).{0,15}(?:新闻|商业|投放|媒体).{0,6}(?:媒体渠道|栏目|可投媒体)|(?:可投|可选)(?:放的)?媒体有哪些/u],
  ["media.order.get", /(?:查|看).{0,8}(?:这笔|这份|这个|指定|第.{1,3}笔).{0,6}媒体订单/u],
  ["media.order.list", /(?:查|看|列出).{0,12}(?:新闻|商业)?媒体订单/u],
  ["media.order.create", /(?:提交|创建|新建).{0,10}(?:媒体订单|商业媒体定稿|新闻媒体定稿)/u],
  ["penetration.questions.generate", /(?:生成|拟|出).{0,14}(?:检测问题|检测疑问句)/u],
  ["penetration.automation.set-status", /(?:暂停|恢复|启用).{0,10}(?:定时|自动)(?:检测|监测)/u],
  ["penetration.automation.delete", /(?:删除|移除).{0,10}(?:定时|自动)(?:检测|监测)/u],
  ["penetration.automation.get", /(?:查|看|列出).{0,8}(?:定时|自动)(?:检测|监测)(?:计划|设置)/u],
  ["penetration.automation.save", /(?:设置|安排|创建|开启).{0,20}(?:定时|自动)(?:检测|监测)|(?:每天|每隔.{1,3}天).{0,14}(?:检测|监测)/u],
  ["keyword.questions.run", /(?:生成|创建|扩展).{0,12}(?:关键词疑问句|疑问句池|关键词问题池)/u],
  ["keyword.advantages", /(?:提炼|整理|生成).{0,10}(?:品牌|产品|企业|核心)?优势(?:资产|素材|清单)/u],
  ["article.source.extract", /(?:读取|提取|抓取).{0,12}(?:链接|原文).{0,6}正文/u],
  ["article.materials.list", /(?:查看|列出|有哪些).{0,8}(?:疑问句素材|优势素材|写作素材)/u],
  ["publishing.plan.get", /(?:查|看|列出|打开).{0,8}(?:发文|发布)(?:规划|计划)/u],
  ["publishing.plan.create", /(?:制定|生成|创建|新建|做).{0,8}(?:发文|发布)(?:规划|计划)(?:草案)?/u],
  ["publishing.plan.recommend", /(?:推荐|建议).{0,8}(?:发文|发布|分发)平台/u],
  ["publishing.tasks.list", /(?:列出|看看|查看|查查).{0,12}(?:今日|今天|本周)?发布任务/u],
  ["publishing.local.read", /(?:列出|看看|查看|查询|查一下).{0,8}(?:发布账号|分发稿件|发布库(?:的|里)?稿件)/u],
  ["publishing.local.run", /(?:给|把|为).{0,12}(?:发布)?账号.{0,12}(?:分组|改组|设为)|(?:把|将).{1,35}(?:提交|发布|分发)到?.{0,20}账号|(?:保存|存入).{0,12}(?:本机发布库|分发稿件)/u],
  ["publishing.local.read", /(?:列出|看看|查看|查询).{0,10}(?:本机|本地)发布(?:队列|状态|账号)/u],
  ["feedback.report.create", /(?:生成|写|做|起草|出|整理).{0,12}(?:月报|月度报告)/u],
  ["feedback.action.create", /(?:补录|新增|登记|记录).{0,18}(?:执行动作|执行记录|执行证据)/u],
  ["office.presentation.create", /(?:做|生成|制作|写|创建|帮我出).{0,30}(?:PPT|演示稿|演示文稿|幻灯片)/iu],
  ["office.meeting.create", /(?:做|生成|整理|写|创建|帮我出).{0,18}(?:会议纪要|会议记录)/u],
  ["office.card.save", /(?:做|生成|制作|编辑|保存|新建).{0,10}(?:电子|数字|企业|员工)?名片/u],
  ["office.list", /(?:查看|看看|列出|打开).{0,8}(?:办公文件|数字名片|办公任务|办公材料)/u],
  ["office.file.download", /下载.{0,16}(?:办公文件|会议纪要|演示文稿|PPT|名片素材)/iu],
  ["office.file.delete", /删除.{0,16}(?:办公文件|会议纪要文件|演示文稿文件|PPT文件|名片素材)/iu],
  ["office.job.get", /(?:查|看).{0,12}(?:纪要|PPT|演示文稿).{0,8}(?:情况|进度|状态)/iu],
  ["site.lead.update", /(?:更新|修改|调整|标记).{0,8}(?:客户|官网)?线索/u],
  ["site.settings.get", /(?:查看|看看|查查|打开).{0,8}(?:官网客服|官网对外资料)/u],
  ["site.settings.save", /(?:设置|保存|修改|更新).{0,8}(?:官网客服|官网对外资料)/u],
  ["brand.vocabulary.export", /导出.{0,8}(?:品牌词库|品牌词表)/u],
  ["brand.vocabulary.import", /导入.{0,8}(?:品牌词库|品牌词表)/u],
  ["brand.vocabulary.list", /(?:看|查|列出|打开).{0,8}(?:品牌词库|品牌词表)/u],
  ["site.domain.bind", /绑定.{0,8}(?:官网)?域名/u], ["site.domain.verify", /验证.{0,8}(?:官网)?域名/u],
  ["site.domain.remove", /(?:解绑|删除).{0,8}(?:官网)?域名/u],
  ["site.satellites.list", /(?:查|看|列出).{0,6}(?:卫星站|矩阵站)/u],
  ["site.satellites.sync", /同步.{0,6}(?:卫星站|矩阵站)/u],
  ["site.images.match", /(?:匹配|推荐).{0,8}官网配图/u],
]
const domains = /图文作品|图文版本|重新排版|重绘|配图|口播|视频|官网|网站|建站|站点|域名|线索|PPT|幻灯片|演示[稿文]|会议纪要|名片|品牌词库|媒体订单|媒体栏目|媒体渠道|高级版|难度|调研|发布(?:库|队列|规划|计划|任务|平台)|定时|自动检测|自动报送|月报|报告基线|专业报告|执行记录|执行证据|执行动作|动作录入|品牌榜|检测分享|检测历史|检测问题|疑问句池|疑问句素材|优势素材|第三方网站|成稿|重新生成|生产批次|文章批次|上传素材|转入发布|参考原文|文案分析|文章链接|PDF|办公任务/iu
const polite = /^(?:途途[，, ]*)?(?:(?:请问|请|给我|替我|帮我|麻烦你?|只|现在|我想|我需要|能否)\s*)*/u
function tidy(text: string) { return text.replace(polite, "").replace(/[。？！?!\s]+$/gu, "").replace(/\s/g, "").toLowerCase() }
export function localCatalogAction(text: string): AgentActionName | undefined {
  const clean = tidy(text)
  const literal = catalogDefinitions.find(d => clean === tidy(shortCatalogTitle(d.title)) || clean === d.name)
  if (literal) return literal.name
  for (const [name, expression] of aliases) {
    if (expression.test(text) && catalogByName.has(name as AgentActionName)) return name as AgentActionName
  }
}
export function reservedCatalogTurn(text: string) {
  if (/[《“「]/u.test(text) && /(?:写|创作|起草).{0,12}(?:篇|文章)/u.test(text.replace(/[《“「][^》”」]*[》”」]/gu,"")) && !/官网文章/u.test(text.replace(/[《“「][^》”」]*[》”」]/gu,""))) return true
  return /(?:完整.{0,5}GEO|一轮.{0,6}(?:GEO|运营)|上(?:上)?周.{0,10}(?:提及率|品牌表现)|上(?:一)?轮.{0,15}(?:运营|稿件|检测|问题)|(?:写|创作).{0,10}篇.{0,15}(?:关于|围绕).{0,35}的?文章|关于.{1,50}的(?:文章|图文)|(?:(?:第|另一|这|那).{0,3}篇).{0,10}(?:转|做成)图文)/iu.test(text) && !/官网文章/u.test(text)
}
export function isCatalogSpecific(text: string) {
  if (reservedCatalogTurn(text)) return false
  return Boolean(localCatalogAction(text)) || domains.test(text)
}
export function suggestedActions(text: string) {
  const plan = planAgentRequest({ request: text })
  return [...new Set([plan.primaryWorkflow, ...plan.alternatives].filter(w => w.score > 0).flatMap(w => w.actions))]
}
