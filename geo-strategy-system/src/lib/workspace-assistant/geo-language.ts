import type { GeoWorkflowInput } from "@/lib/geo-workflow/types"
import type { ModelKey } from "@/types"

export type GeoChatOptions = Partial<Pick<GeoWorkflowInput, "maxCredits" | "articleCount" | "questionCount" | "questions" |
  "writing" | "models" | "platforms" | "publishMode" | "retestDelayHours" | "dateFrom" | "maxNewsPublishes" | "goal">> & {
  accountNames?: string[]
  mediaNames?: string[]
  imageText?: boolean
  site?: boolean
  mandate?: Partial<NonNullable<GeoWorkflowInput["mandate"]>>
}
export type GeoTurn = { kind: "configure"; patch: GeoChatOptions; newRun: boolean }
  | { kind: "help"; text: string }
  | { kind: "status" | "pause" | "resume" | "cancel" | "confirmCancel" | "confirm" | "confirmPublish" }

const workflowName = /(?:GEO\s*托管|客户托管)(?:委托|任务)?|(?:完整|全套|全流程|全链路|全自动|跨模块|一站式)?\s*GEO\s*(?:全流程|全链路|全套|自动化|完整)?\s*(?:运营(?:任务|流程|工作流)?|工作流|闭环)|GEO\s*(?:全流程|全链路)|(?:完整|跨模块)(?:的)?运营工作流/iu
const lifecycle = /(?:资料|检测|诊断).{0,20}策略.{0,20}(?:生产|创作|写稿|写文章).{0,20}(?:发布|复测|报告)/u
const startPrefix = /^(?:(?:请|麻烦|帮我|我想|我要|请你|现在|再|先|为|给|替|当前|该|本|这家|企业|公司|客户|品牌|我|我们|来|做|跑|启动|开始|运行|预览|创建|新建|新开|开启|执行|进行|新一轮|新的|(?:用|根据|依据|基于|结合|参考)(?:这份|这批|这些|这个|刚才的|上传的|已有|本轮)?(?:企业|客户|品牌)?(?:资料|材料|文档|文件|附件)|一[轮套次遍个]|一次完整的|的|把|整套|整个)\s*)*$/u
const scope = /^(?:请|帮我|我要|我想|麻烦|先|现在|把|将|这个|本次|这轮|当前|这次|刚才的|上一轮|上一次|上次|最近的|最新的|的|完整|一下|运营|计划|流程|工作流|任务|GEO|\s)+/iu
const help = (text: string): GeoTurn => ({ kind: "help", text })
const numberToken = "(-?(?:\\d+(?:\\.\\d+)?|[零〇一二两三四五六七八九十百千万]+))"
const valueList = (raw: string) => {
  const strips = (s: string) => s.trim().replace(/^[“「《"'‘]|[”」》"'’]$/gu, "").trim()
  return raw.split(/(?:[、;；\n]|(?<=\uE001)\s*(?:和|与|及|还有)\s*(?=\uE000))/u).map(strips).filter(Boolean)
}
export function geoNumberValue(raw: string) {
  if (!raw) return NaN
  if (/^-?\d/u.test(raw)) return Number(raw)
  const digits = "零一二三四五六七八九"
  const normalized = raw.replaceAll("两", "二").replaceAll("〇", "零")
  // Disallow informal or ambiguous counts such as “三四篇” and “一万二”.
  if (!/^(?:(?:[一二三四五六七八九](?:十[一二三四五六七八九]?)?|十[一二三四五六七八九]?)万)?(?:[一二三四五六七八九]千)?(?:零?[一二三四五六七八九]百)?(?:零?[一二三四五六七八九]?十)?零?[一二三四五六七八九]?$/u.test(normalized)
    || /[万千百][一二三四五六七八九]$/u.test(normalized)) return NaN
  let total = 0, group = 0, digit = 0
  for (const char of normalized) {
    if (char === "万") { total += group * 10000 + digit * 10000; group = 0; digit = 0 }
    else if (char === "千" || char === "百" || char === "十") { group += (digit || 1) * ({ 千: 1000, 百: 100, 十: 10 })[char]; digit = 0 }
    else digit = digits.indexOf(char)
  }
  return total + group + digit
}
const platforms = { zhihu: "知乎|zhihu", baijiahao: "百家号|baijiahao", sohu: "搜狐(?:号)?|sohu", toutiao: "今日头条|头条(?:号)?|toutiao", xiaohongshu: "小红书|xiaohongshu", netease: "网易(?:号)?|netease" }
const models: Record<ModelKey, string> = { deepseek: "DeepSeek|深度求索", qwen: "通义千问|千问|Qwen", doubao: "豆包|Doubao", kimi: "Kimi", hunyuan: "腾讯元宝|腾讯混元|元宝|混元|Hunyuan", ernie: "文心一言|文心|Ernie", zhipu: "智谱清言|智谱|Zhipu" }
export function modelsInGeoText(text: string): ModelKey[] {
  return (Object.keys(models) as ModelKey[]).filter(key => new RegExp(models[key], "iu").test(text))
}

const negative = "(?:不(?:要|用|必|需|想)?|别|无需|不要再|跳过|去掉|取消)"
const contextHint = "可以说“跑一轮完整 GEO 运营，预算 100 积分，只存草稿”，也可以指定自有账号或新闻栏目。"

function controls(message: string, active: boolean, named: boolean): GeoTurn | undefined {
  if (!active && !named) return
  const words = message.replace(workflowName, "").replace(/GEO\s*(?:任务)?/iu, "").replace(/[\s,，]/gu, "").replace(scope, "").replace(/(?:这个|本次|这轮|该|的|运营|流程|任务|工作流|计划|一下|吧|了)+$/u, "")
  const statusRequest = words.replace(/^(?:查看|看看|查询|查一下|查下|看一下|看下|看)\s*/u, "").replace(scope, "")
  if (/^(?:进度|状态|到哪一步|怎么样|结果|成果|效果|提及率|渗透率|复测结果|基线结果|报告|做完了吗|完成了吗)(?:如何|怎么样|是多少|呢)?$/u.test(statusRequest)) return { kind: "status" }
  if (/^(?:确认|确定)(?:取消|停止|终止)$/u.test(words)) return { kind: "confirmCancel" }
  if (/^(?:取消|终止|停止|放弃|不做了|算了)$/u.test(words)) return { kind: "cancel" }
  if (/^(?:暂停|先停一下|停一下|停一停)$/u.test(words)) return { kind: "pause" }
  if (/^(?:继续|恢复|重新尝试|重试)(?:运行|执行)?$/u.test(words)) return { kind: "resume" }
  if (/^(?:确认|同意|授权)(?:本次)?(?:对外)?发布(?:并(?:开始|执行|启动)(?:运营)?)?$/u.test(words)) return { kind: "confirmPublish" }
  if ((active || !named) && /^(?:好|好的|开始|执行|确认(?:开始|启动|执行)?|可以开始|按(?:这|原)(?:个)?(?:方案|预算|计划)执行)$/u.test(words)) return { kind: "confirm" }
}

function configure(raw: string, newRun: boolean): GeoTurn {
  const patch: GeoChatOptions = {}
  function put<K extends keyof GeoChatOptions>(key: K, value: GeoChatOptions[K]) {
    if (patch[key] !== undefined && JSON.stringify(patch[key]) !== JSON.stringify(value)) throw new Error("同一项运营设置有两个不同取值，请说明要采用哪一个。")
    patch[key] = value
  }
  function numeric(field: "maxCredits" | "articleCount" | "questionCount" | "maxNewsPublishes" | "retestDelayHours", value: string, min: number, max: number, label: string, multiplier = 1) {
    const n = geoNumberValue(value) * multiplier
    if (!Number.isFinite(n) || (field !== "retestDelayHours" && !Number.isInteger(n)) || n < min || n > max) throw new Error(`请给出${min} 到 ${max} 之间的${label}。`)
    put(field, n)
  }
  const platformKeys = new Set<string>(), modelKeys = new Set<ModelKey>()
  // Quoted names, questions and article titles are data, even when they contain commands or commas.
  const quoted: string[] = []
  const encoded = raw.replace(/“([^”]*)”|「([^」]*)」|《([^》]*)》|"([^"]*)"/gu, (_m, ...parts: string[]) => {
    quoted.push(parts.slice(0, 4).find(part => part !== undefined) || "")
    return `\uE000${quoted.length - 1}\uE001`
  })
  const decode = (s: string) => s.replace(/\uE000(\d+)\uE001/gu, (_match, index: string) => quoted[Number(index)])
  for (let clause of encoded.split(/[,，。；;\n]/u).map(c => c.trim()).filter(Boolean)) {
    const named = clause.match(workflowName)
    if (newRun && named && startPrefix.test(clause.slice(0, named.index))) {
      if (named[0].includes("托管")) { patch.mandate ||= {}; put("publishMode", "owned") }
      clause = clause.slice(named.index! + named[0].length)
    }
    clause = clause.replace(/^(?:然后|还有|另外|并且|接着|同时|并|再|请|麻烦|帮我|把|将)\s*/u, "")
    if (!clause) continue
    const deadline = /^(?:托管)?截止(?:日期|时间|到|至)?[：:\s]*(\d{4}-\d{2}-\d{2})$/u.exec(clause)
    if (deadline) {
      const date = new Date(deadline[1] + "T00:00:00Z")
      if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== deadline[1]) throw new Error("请提供有效的托管截止日期")
      patch.mandate = { ...patch.mandate, deadline: deadline[1] + "T23:59:59+08:00" }
      continue
    }
    const rounds = /^(?:最多|至多|上限)\s*([2-8二两三四五六七八])\s*轮$/u.exec(clause)
    if (rounds) { patch.mandate = { ...patch.mandate, maxRounds: geoNumberValue(rounds[1]) }; continue }
    const target = /^(?:目标)?(?:品牌)?提及率(?:目标)?\s*(?:为|达到|达|至少|[：:])?\s*(\d+(?:\.\d+)?)\s*[%％]$/u.exec(clause)
    if (target) { patch.mandate = { ...patch.mandate, targetMentionPercent: Number(target[1]) }; continue }
    const accountAtPlatform = /^(?:发布到|发到|发至|使用|选择)(知乎|百家号|搜狐|头条|今日头条|小红书|网易)(?:上的?)?(?:自有)?(?:账号|帐号)[:：]?\s*(.+)$/u.exec(clause)
    if (accountAtPlatform) {
      const platform = Object.entries(platforms).find(([, aliases]) => new RegExp(aliases, "iu").test(accountAtPlatform[1]))
      if (platform) platformKeys.add(platform[0])
      put("publishMode", "owned")
      put("accountNames", valueList(accountAtPlatform[2]).map(decode))
      continue
    }
    const chosenAccount = /^(?:选择|选用|就选)\s*(.+(?:账号|帐号))$/u.exec(clause)
    if (chosenAccount && !/^自有(?:账号|帐号)$/u.test(chosenAccount[1])) {
      put("publishMode", "owned")
      put("accountNames", [decode(chosenAccount[1])])
      continue
    }
    const names = /^(?:(?:发(?:布)?到|投(?:放)?到|选择|选用|使用|用|选|改用|改为)\s*)?(?:这个|本次|以下|指定的?)?(自有账号|自有帐号|账号|帐号|新闻媒体|新闻栏目|媒体栏目|新闻渠道|媒体)(?:名称)?(?:是|为|选|用)?\s*[:：]?\s*(.+)$/u.exec(clause)
    if (names && !/^(?:发布|发稿|投放|模式|次数|上限)/u.test(names[2])) {
      const account = /账号|帐号/u.test(names[1])
      put("publishMode", account ? "owned" : "news")
      const values = valueList(names[2]).map(decode)
      if (!values.length) throw new Error("请告诉我要使用的发布账号或新闻栏目名称。")
      put(account ? "accountNames" : "mediaNames", values)
      continue
    }
    const literal = /^(检测(?:的)?问题|检测疑问句|问题|选题|写作主题|文章主题|写作关键词|主题|目标|围绕|关于)\s*(?:改为|改成|设为|用|为|是|[:：])?\s*(.+)$/u.exec(clause)
    if (literal && !/^(?:数(?:量)?|个数|上限)/u.test(literal[2]) && !/^[\d零一二两三四五六七八九十]+\s*[个道条]/u.test(literal[2])) {
      const values = valueList(literal[2]).map(decode)
      if (literal[1] === "目标") put("goal", decode(literal[2]))
      else if (/问题|疑问句/u.test(literal[1])) put("questions", values)
      else put("writing", { source: "custom", topics: values })
      continue
    }
    if (/(?:跳过|去掉|省略|不要|不做|不用|别做)(?:基线|策略|关键词|复测|报告|文章)|(?:官网|网站).{0,3}(?:上线|发布)|(?:上线|发布)(?:官网|网站)|发朋友圈|发送邮件|发邮件|生成视频|定时循环|每天|每周|每月/u.test(clause)) throw new Error("这项要求超出当前这轮运营支持的范围，请明确要执行的步骤或调整指令。")
    if (new RegExp("(?:" + Object.values(models).join("|") + ")\\s*(?:写|创作|出稿)|(?:写作|创作)模型", "iu").test(clause)) {
      throw new Error("当前对话可以指定检测模型，文章使用本企业的创作模型。要继续，请说明想用哪些模型做检测。")
    }
    function take(pattern: RegExp, apply: (...parts: string[]) => void) {
      clause = clause.replace(pattern, (...matched: string[]) => { apply(...matched.slice(1, -2)); return " " })
    }
    const change = "(?:(?:改|设|调|换|控制)(?:在|为|成|到)|是|为|不要超过|别超过|不高于|不超过|上限|最多|不多于|[:：])?\\s*"
    take(new RegExp("(?:积分预算|预算(?:上限)?|积分上限|限额|最多(?:用|花))\\s*" + change + numberToken + "\\s*(?:个?积分|分)?|(?:最多|至多|不超过|不要超过)?\\s*"+numberToken+"\\s*个?积分(?:以内|之内)?", "gu"), (a,b) => numeric("maxCredits", a || b, 0, 1e6, "预算积分"))
    take(new RegExp("(?:每(?:个)?平台(?:各)?|各)?(?:最多|至多|不超过)?(?:写|生成|做|产出|准备|来|出)?\\s*" + numberToken + "\\s*篇(?:文章|稿件|新闻稿|稿|内容)?", "gu"), n => numeric("articleCount", n, 1, 30, "每平台文章数"))
    take(new RegExp("(?:检测问题数(?:量)?|问题数(?:量)?)\\s*"+change+numberToken+"|"+numberToken+"\\s*(?:个|道|条)(?:检测)?(?:问题|疑问句)", "gu"), (a,b) => numeric("questionCount", a || b, 1, 84, "检测问题数"))
    take(new RegExp("(?:新闻(?:发布|投放)?(?:次数)?(?:上限|最多)|最多(?:提交|投放))\\s*" + numberToken + "\\s*(?:次|家|个)?", "gu"), n => numeric("maxNewsPublishes", n, 0, 20, "新闻投放次数"))
    take(new RegExp("新闻(?:投放|发布)\\s*" + numberToken + "\\s*(?:次|家|个)", "gu"), n => { put("publishMode", "news"); numeric("maxNewsPublishes", n, 0, 20, "新闻投放次数") })
    take(/(?:发布后)?(?:立即|马上|立刻|即刻)(?:做)?复测/gu, () => put("retestDelayHours", 0))
    take(new RegExp("(?:发布后|等待|间隔)?\\s*"+numberToken+"\\s*(小时|天|分钟)(?:之?后)?(?:做|再|进行)?复测|复测(?:间隔|延迟|时间)\\s*"+change+numberToken+"\\s*(小时|天|分钟)", "gu"), (a,b,c,d) => {
      const unit = b || d
      numeric("retestDelayHours", a || c, 0, 2160, "复测间隔小时数", unit === "天" ? 24 : unit === "分钟" ? 1/60 : 1)
    })
    take(/(?:从|排期(?:从|为)?|发布日(?:期)?[:：为是]?)\s*(\d{4}-\d{2}-\d{2})(?:开始|起)?/gu, date => {
      const value = new Date(date + "T00:00:00Z")
      if (Number.isNaN(value.getTime()) || value.toISOString().slice(0,10) !== date) throw new Error("请提供有效的排期日期，例如 2026-12-01。")
      put("dateFrom", date)
    })
    take(new RegExp(negative+"(?:再|做|生成|制作|添加|生成一份)?(图文|官网(?:预览|草稿)?|网站(?:预览|草稿)?)","gu"), s => put(s === "图文" ? "imageText" : "site", false))
    take(/(?:也|附带|同时|顺便|再|并|加上|包含|需要)?(?:做|生成|制作|添加|要|加)?(?:一份|一套|一组|个)?(图文(?:草稿)?|官网(?:预览|草稿)?|网站(?:预览|草稿)?)/gu, s => put(s.startsWith("图文") ? "imageText" : "site", true))
    take(/(?:先|暂时|仅|只)?(?:保存|保留|生成|做|准备|存|留|出)?(?:为|成)?草稿|(?:暂不|不(?:要|用)?|别|无需|禁止)(?:自动|公开|对外|直接)?(?:发布|外发|投放|发稿|发出去)/gu, () => put("publishMode", "drafts"))
    take(/(?:通过|使用|用|发(?:布)?到|投放到|发至)?(?:自有(?:账号|帐号|账户|渠道)|已绑定(?:账号|帐号))(?:发布|发稿)?/gu, () => put("publishMode", "owned"))
    take(/(?:发(?:布)?到|投放(?:到)?|提交(?:到)?|走|选|通过)?新闻(?:媒体|栏目|渠道|投放|发布)(?:发稿|投放|发布)?/gu, () => put("publishMode", "news"))
    const toPlatform = /发(?:布)?到|发至|投放到/u.test(clause)
    function consumeNames<K extends string>(catalog: Record<K, string>, selected: Set<K>) {
      const entries = Object.entries(catalog) as [K, string][]
      clause = clause.replace(new RegExp(entries.map(([, aliases]) => aliases).join("|"), "giu"), value => {
        const match = entries.find(([, aliases]) => new RegExp("^(?:" + aliases + ")$", "iu").test(value))
        if (match) selected.add(match[0])
        return " "
      })
    }
    if (toPlatform && new RegExp(Object.values(platforms).join("|"), "iu").test(clause)) put("publishMode", "owned")
    consumeNames(platforms, platformKeys)
    consumeNames(models, modelKeys)
    clause = clause.replace(/(?:从|基于|沿用|使用|复用|根据|用|参考)?(?:本次|已有|现有|刚才确认的|已确认|当前)?(?:企业|客户|品牌)?(?:资料库|知识库|资料)(?:开始|入手|出发)?/gu, "")
    // Only vocabulary for native phases and joining words may remain after consuming settings.
    if (lifecycle.test(raw)) clause = clause.replace(/发布(?=[、与和,，。;；\s]|复测|$)/gu, "")
    const rest = clause.replace(/(?:给当前企业|当前客户|全自动|从|到|打通|基线检测|基线|检测问题|关键词策略|生成策略|提取策略|策略规划|策略|生产|内容生产|内容创作|生成文章|文章创作|发布回执|发布后复测|交付报告|生成报告|最后出报告|出报告|再复测|复测|报告|完整闭环|全流程|一遍|一轮|一套|跑完|全部跑|跑起来|开始执行|执行|运营|写作平台|创作平台|发布平台|文章平台|平台|模型|检测|问题数|检测问题数|发布到|发到|发至|投放到|先|后|测|然后|再|并且|同时|并|分别|各|每个|都|也|用|选|和|与|及|在|按|仅|只|写|做|跑|开始|一下|吧|的|为|是|改成|改为|设为|请|帮我|[:：、与+\s])/gu, "")
    if (rest) throw new Error(`请再说明“${decode(clause.trim()).slice(0,65)}”想设置什么。例如“预算 100 积分”“账号：品牌官方号”或“写作主题：产品选型”。`)
  }
  if (platformKeys.size) put("platforms", [...platformKeys])
  if (modelKeys.size) put("models", [...modelKeys])
  if (patch.publishMode === "drafts" && patch.retestDelayHours !== undefined) throw new Error("发布后复测需要选择发布范围。你想先保留草稿，还是指定账号或新闻栏目并复测？")
  return { kind: "configure", patch, newRun }
}

export function parseGeoTurn(raw: string, active = false, acceptSettings = active): GeoTurn | null {
  const text = raw.replace(/[０-９Ａ-Ｚａ-ｚ]/gu, c => c.normalize("NFKC")).trim().replace(/[。.!！?？]+$/u, "").trim()
  if (!text || text.length > 2000) return null
  // Quoted text belongs to an existing article, source document, or title; it does not start a workstream.
  const outsideQuotes = text.replace(/“[^”]*”|「[^」]*」|《[^》]*》|"[^"]*"/gu, "")
  const named = workflowName.exec(outsideQuotes)
  const clausePrefix = outsideQuotes.slice(0, named?.index).split(/[,，。;；]/u).at(-1) || ""
  const mentionsExistingWriting = /^(?:(?:请|帮我|麻烦)\s*)*(?:给[^，,。；;]{0,32}?)?(?:写|撰写|改写|整理画像|整理客群|整理资料)/u.test(outsideQuotes.slice(0,named?.index))
  const hasChain = !mentionsExistingWriting && lifecycle.test(outsideQuotes)
  const explicitControl = !!named || /GEO\s*(?:任务|进度|状态|结果|获客报告|报告|成果|效果|提及率|渗透率)|(?:暂停|恢复|继续|取消|终止)\s*GEO$/iu.test(outsideQuotes)
  if (!explicitControl && !hasChain && !active) return null
  const control = outsideQuotes === text ? controls(text, active, explicitControl) : undefined
  if (control && !(control.kind === "confirm" && named && /^开始/.test(text))) {
    if (control.kind !== "status" && /[?？]$/u.test(raw.trim())) return help("可以先问我“查看进度”。要执行时，请按预览中的确认词回复。")
    return control
  }
  const newRun = !!(named && !mentionsExistingWriting && startPrefix.test(clausePrefix)) || hasChain
  if ((named || hasChain) && /^(?:(?:请|我|想|先|暂时|暂|现在|如果|假设|假如|只是|问一下|请问|咱们|当前)\s*)*(?:不|别|能否|可以.{0,4}吗|如何|怎么|怎样|是否|想了解|是什么|介绍|咨询)|(?:流程|运营|工作流)(?:是(?:什么|怎么)|怎么|有什么|有哪些)/u.test(outsideQuotes)) return help(contextHint)
  if (named && !newRun && !mentionsExistingWriting && /(?:给|替|为|切(?:换|到)|使用).{1,65}(?:企业|公司|客户|品牌|跑|启动|运营)/u.test(clausePrefix)) {
    return help("这段对话对应当前企业。请确认使用当前企业资料，或在目标企业的工作台发起这轮运营。")
  }
  if (!newRun && (!active || !acceptSettings)) return null
  if (!newRun && /^(?:(?:请|帮我|麻烦)\s*)*(?:给.{0,20}写|把第|(?:做|制作|生成)(?:一组|一套)?关于|(?:改短|缩短|精简)(?:第|这|那)|从.{0,12}资料整理|整理客群|导入|确认已存(?:的)?草稿)/u.test(text)) return null
  if (!newRun && !named && !/(?:截止|提及率|最多.{0,4}轮|预算|积分|上限|篇|问题|主题|账号|帐号|媒体|栏目|发布|草稿|图文|官网|平台|检测|复测|选题|排期|资料库|目标|网站|模型|知识库|选用|知乎|百家号|小红书|搜狐|头条|网易)/u.test(text)) return null
  try { return configure(text, newRun) } catch (error) { return help(error instanceof Error ? error.message : contextHint) }
}
