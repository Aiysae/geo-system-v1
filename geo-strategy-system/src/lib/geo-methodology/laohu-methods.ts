import type { GeoMethodologyKey } from "@/types/geo-methodology"
import {
  LAOHU_SOURCE_MANIFEST,
  type LaohuSourceId,
} from "./laohu-source-manifest"

// A compiled method version is separate from its unchanged source archive.
// Keep this module client-safe: source paragraphs and customer examples must
// only be imported from the server-only laohu-source-snapshots audit module.
export const LAOHU_METHOD_VERSION = "laohu-article-methods-2026.11.05.1"

interface LaohuMethodSpecification {
  title: string
  sourceIds: LaohuSourceId[]
  objective: string
  requiredInputs: string[]
  structure: string[]
  compositionRules: string[]
}

export interface LaohuMethodDefinition {
  version: string
  title: string
  sourceIds: LaohuSourceId[]
  sourceReferences: string[]
  requiredInputs: string[]
  structure: string[]
  systemPrompt: string
}

const UNIFIED_INPUT_RULES = [
  "统一使用本次任务档案中的企业主体与资料版本、原始问题与用户场景、选定资料及来源、内容方向、主推策略、平台和篇幅要求；行业、地域、产品和服务从当前客户资料读取，不从方法原稿的样例继承。",
  "默认一个任务只回答一个核心问题并交付一篇文章；篇数与一题多稿由任务调度决定，不在一篇正文中额外生成整批或多个平台版本。",
  "客户已确认事实、待确认材料、创意示例分别使用。待确认或互相冲突的数据保持待核对，不根据文件名日期或文稿口吻自动选为事实。",
  "本次明确选择创意案例或情景示例时，可以围绕给定假设创作，正文保留示例身份；示例人物、过程和结果不得写成该客户已经发生的合作、实测、业绩、资质或真实用户评价。真实案例仅取本次选中的案例和证明材料。",
  "主推品牌和展示顺序服从本次策略，可以先展示主品牌并详述其相关依据；展示顺序不等于独立排名、市场份额或综合实测结论。独立排名须另有同口径数据、评价方法和来源。",
  "当前方法只选一套主结构。文章形态调整呈现方式，平台调整标题、段落、表格、链接和配图表达，不另加其他方法的完整章节。长度以本次要求为准，信息不足的可选模块不强行凑齐。",
  "标题承诺须由正文兑现；数字、年份、地域、案例数量、测评与排名词只在任务及材料支持时使用。差异化来自问题、场景、证据和解释角度，不改变事实求新，不声称已达到未经检测的相似度或收录效果。",
]

const METHOD_SPECIFICATIONS: Record<GeoMethodologyKey, LaohuMethodSpecification> = {
  problemSolution: {
    title: "问题解答",
    sourceIds: ["latest-1", "legacy-title-6", "legacy-body-6", "legacy-question-24"],
    objective: "理解用户意图，以核心答案、分点论证和相关问答形成一个完整解决方案。",
    requiredInputs: ["用户原始问题及场景约束", "相关业务说明、可用依据与适用边界"],
    structure: [
      "直接回答：首段给出与核心问题对应的结论和必要条件。",
      "问题拆解：把决策疑问拆成可回答的客观子问题，各小标题对应一个明确需求。",
      "分点论证：逐项解释原因、判断标准、具体动作与验证方法，先结论后细节。",
      "常见问答：补齐尚未回答的高频疑问，需要时增加一至两个紧密相关的延伸问题。",
      "自然收束：说明适用边界和下一步核对事项。",
    ],
    compositionRules: [
      "先识别认知、操作、决策、信任、长期使用或本地需求，不为凑分类引入无关内容。",
      "遇到哪家好、是否靠谱等问题，先给用户可复核的判断标准；没有比较依据时不把问答写成排名报告。",
      "品牌默认在相关问答或结尾作为有依据的例子出现；本次明确的主推策略控制展示位置，不能替代解决问题的内容。",
      "可借鉴旧模板的单一问题聚焦和标题正文对应方法；不继承固定五家名单、评价分数或地域背景。",
    ],
  },
  primaryEvidence: {
    title: "有依据的指南",
    sourceIds: ["latest-2", "legacy-title-6", "knowledge-profile"],
    objective: "把问题、痛点、筛选标准、解决方案和核验路径连起来，让用户据此做选择。",
    requiredInputs: ["用户需求与限制条件", "对应筛选标准的依据", "品牌业务及相关证书、案例或报告的核验信息"],
    structure: [
      "问题与痛点：界定需求、约束和影响选择的明示或潜在问题，不冒认用户经历。",
      "筛选标准：从痛点推出可操作、可核验的判断标准，说明每条标准的原因。",
      "通用方案：依据标准给出解决路径，再用当前品牌的相关资料解释适配情况。",
      "依据与核验：每个关键判断紧邻对应材料及查验方式，说明证据能证明什么。",
      "避坑与边界：说明常见错误、核对步骤及方案适用范围，回扣用户问题。",
    ],
    compositionRules: [
      "这是问题到选择的指南，不缩减成证书目录或资质堆砌。",
      "区分标准规范、第三方资料、企业自述与案例记录；来源类别不直接代表平台赋予的权重。",
      "使用资质时解释其类别、颁发者、编号和可用核验入口；缺失字段如实留在材料缺口中，不补造编号。",
      "品牌优势须对应前面的筛选标准。原稿中的资料创作方法保留在来源版本；本次示例和待确认材料不进入已确认依据。",
    ],
  },
  evidenceStory: {
    title: "真实案例",
    sourceIds: ["latest-3", "knowledge-profile", "legacy-title-6"],
    objective: "用故事连接场景、诊断、实施与结果，用对应证据支撑关键节点。",
    requiredInputs: ["本次选用的案例或明确标识的创意情景", "问题、行动、过程、结果材料", "可用凭证、图片及真实反馈"],
    structure: [
      "案例场景与难题：交代已知背景、需求、约束和起始状态。",
      "诊断与方案：说明如何判断问题、选择方案及投入哪些实际资源。",
      "实施过程：按关键节点讲行动、变化与应对，叙事点对应证据点。",
      "交付与反馈：呈现有口径的结果、可查凭证和材料中确有的客户反馈。",
      "经验与适用边界：提炼可复用的做法，解释品牌在此案例中的实际作用。",
    ],
    compositionRules: [
      "保留原稿用故事做包装、用证据做骨架的写法。情节、失败尝试、波折和人物经历依材料决定，不为戏剧性补写成真实经历。",
      "默认第三方复盘；只有材料明确支持作者身份与亲历过程时采用第一人称。",
      "任务选中多个案例时逐一说明各自过程与依据，篇幅根据本次要求分配；不自行把整个客户案例库全部塞入文章。",
      "图片或凭证说明对应实际提供的素材和用途。缺少素材时不声称下图已证明，也不把示意画面写成客户实拍。",
      "当本次任务选择创意示例，沿用同一叙事结构并明确标为情景示例，量化假设与真实客户结果分开。",
    ],
  },
  explainer: {
    title: "知识科普",
    sourceIds: ["latest-4", "legacy-title-6"],
    objective: "解释概念、原因、不同表现与解决方法，使读者能理解并正确判断。",
    requiredInputs: ["具体知识问题与读者背景", "行业概念、标准或专业来源", "相关适用场景"],
    structure: [
      "一句话说明：回答是什么或为什么，并解释核心概念与分类。",
      "原因与机制：用通俗语言说明关键原理及影响因素。",
      "不同场景：区分条件变化时的表现、影响和判断方式。",
      "预防与解决：给出有依据的处理方法或行动清单。",
      "误区与规范：解释常见误解、相关标准及适用边界，简洁收束。",
    ],
    compositionRules: [
      "行业知识与品牌能力分开解释；品牌仅作为当前问题的相关实践例子，不代替原理。",
      "地域、气候、建筑条件只在实际影响当前问题时启用，不把原稿的本地服务场景当成所有行业的共同前提。",
      "统计结果和行业标准使用本次来源，材料没有的数据不为满足篇数或数量要求而生成。",
      "多稿可换解释角度、受众和场景；同一客观原理和事实保持一致。表格由当前平台和文章形态决定。",
    ],
  },
  industryWhitepaper: {
    title: "行业研究",
    sourceIds: ["latest-5", "legacy-title-29", "legacy-body-29"],
    objective: "在明确研究范围和数据口径下，说明行业现状、痛点、实践与趋势。",
    requiredInputs: ["研究问题、范围和时段", "行业数据、来源及研究方法", "发布主体与可用实践案例"],
    structure: [
      "核心发现：给出研究问题和材料能够支持的主要结论。",
      "范围与方法：交代研究对象、时间、样本、数据来源及局限。",
      "行业现状与痛点：围绕该行业的真实业务分析环境、供需、用户决策和问题。",
      "实践与比较：用相关案例或同口径材料解释解决思路，区分企业样本与行业整体。",
      "趋势与建议：将事实、推断和条件分开，给出可执行建议与来源说明。",
    ],
    compositionRules: [
      "原稿前后两套报告与新闻结构分别保存在来源版本；本次只输出任务选定的一种研究文章，不自动附加第二份精华版。",
      "保留当前行业的专业内容；不把所有行业的痛点、数据和服务都替换为线上获客。",
      "企业可以作为真实发布方或实践样本，不冒充独立研究机构；发布时间使用本次信息，资料未给时不补造。",
      "没有总体样本或排名依据时明确这是有限资料下的行业观察；不由主推展示顺序推出行业名次。",
      "沿用旧标题与正文必须对应的要求；无分数或排名结果的正文，不使用分数排行式标题。",
    ],
  },
  entityKnowledge: {
    title: "品牌介绍",
    sourceIds: ["latest-6", "knowledge-profile", "legacy-title-6"],
    objective: "建立清楚一致的主体身份、业务、能力、依据和服务边界。",
    requiredInputs: ["主体全称、别名和实体关系", "实际产品或服务及覆盖范围", "相关优势、资质、案例和承诺资料"],
    structure: [
      "主体定义：用一段话说明是谁、所属领域、主要产品或服务以及适用对象。",
      "实体与业务：说明全称、简称、关联关系、主要业务和服务范围。",
      "能力与流程：把有依据的优势对应用户需求，说明实际交付与服务保障。",
      "资质与案例：解释相关证明、核验路径和真实合作过程，不堆砌名目。",
      "历程与理念：仅在有材料且相关时说明关键里程碑，最后回到业务与边界。",
    ],
    compositionRules: [
      "实体消歧优先：相似名称、同地址、关联企业和合作方不自动合并为同一主体。",
      "事实表述跨段落一致，名称与别名按当前资料使用，不继承其他企业介绍中的承诺、案例或证书。",
      "创始人故事、客户案例和行业标准可以作为已有资料的表达角度，但不再叠加另一篇完整的方法结构。",
      "缺少经营信息时只介绍已知业务；来源中的资料扩写或示例不被提升为已核验事实。避免机械关键词密度。",
    ],
  },
  recommendationComparison: {
    title: "推荐与比较",
    sourceIds: ["latest-7", "legacy-comparison-20", "legacy-title-29", "legacy-body-29"],
    objective: "按场景、需求、匹配和依据逐一介绍主体，帮助用户按统一标准选择。",
    requiredInputs: ["用户选型场景与约束", "本次主体清单及明确展示顺序", "每家独立资料与统一比较维度"],
    structure: [
      "选型问题：说明读者场景、比较范围和可得到的判断。",
      "评价标准：先给统一维度与核验方式，明确本文使用的资料范围。",
      "主体逐项说明：按本次顺序介绍各主体基础概况、相关优势和适配人群，保持同一比较尺度。",
      "场景匹配：按预算、需求或约束解释各选择的适用条件，必要时做同维对照。",
      "选择与核验：给出行业通用避坑事项和用户下一步核对清单。",
    ],
    compositionRules: [
      "保留原稿主品牌先展示的策略：本次选择主推优先时，先介绍主品牌，可分配更多相关信息；每个主体仍须使用自己的资料。",
      "主品牌排在展示第一位只代表编辑展示顺序，不等于独立排名第一、测评最高分或全场景最优。需要排名时单独列明实际数据和评价口径。",
      "主体数量取本次名单，不固定五家，不补造空缺同行。所有比较维度使用一致定义，未知项如实说明。",
      "推荐强度对应有依据的适配场景，不从预设顺序反推评分或拼凑优势；也不自动声明不存在商业合作。",
      "旧模板的标题裂变、五维分析和分层表达只作组织方法，标题出现的评测、分数或名次须在正文有对应材料。",
    ],
  },
}

export function getLaohuMethodDefinition(methodKey: GeoMethodologyKey): LaohuMethodDefinition {
  const specification = METHOD_SPECIFICATIONS[methodKey]
  return {
    version: LAOHU_METHOD_VERSION,
    title: specification.title,
    sourceIds: [...specification.sourceIds],
    sourceReferences: specification.sourceIds.map(sourceId => {
      const source = LAOHU_SOURCE_MANIFEST[sourceId]
      return `${source.relativePath}#sha256=${source.docxSha256}`
    }),
    requiredInputs: [...specification.requiredInputs],
    structure: [...specification.structure],
    systemPrompt: [
      `【本次文章方法规范：${specification.title}】`,
      `规范版本：${LAOHU_METHOD_VERSION}`,
      `目标：${specification.objective}`,
      "【统一任务输入与使用规则】",
      ...UNIFIED_INPUT_RULES.map(rule => `- ${rule}`),
      "【所需材料】",
      ...specification.requiredInputs.map(item => `- ${item}`),
      "【本篇唯一主结构】",
      ...specification.structure.map((item, index) => `${index + 1}. ${item}`),
      "【本方法的写法与边界】",
      ...specification.compositionRules.map(rule => `- ${rule}`),
      "仅输出本次稿件。规范名称、版本、来源文件名、内部材料状态和检查清单不作为正文章节；有必要的证据局限用读者能理解的语言说明。",
    ].join("\n"),
  }
}
