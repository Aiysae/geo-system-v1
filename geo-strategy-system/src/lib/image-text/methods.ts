import type { GeoMethodologyKey } from "@/types/geo-methodology"

/** Graphic adaptations of the seven original article directions; article prompts stay unchanged. */
export const IMAGE_TEXT_METHODS: ReadonlyArray<{
  key: GeoMethodologyKey
  label: string
  description: string
  pagePlan: string
  visualDirection: string
}> = [
  {
    key: "problemSolution", label: "问题解答", description: "核心答案前置，拆解问题，给出行动与问答补充。",
    pagePlan: "核心问题与答案 → 关键子问题 → 分点解决步骤 → 常见疑问 → 行动结论。页数随问题调整，每页解决一个具体疑问。",
    visualDirection: "把真实业务中的问题、判断节点与操作步骤画出来，用相关的人物、设备或工作场景呈现解决过程。",
  },
  {
    key: "primaryEvidence", label: "一级证据链", description: "从用户痛点推导筛选标准、解决方案和对应依据。",
    pagePlan: "用户需求与痛点 → 筛选标准 → 对应方案 → 关键依据与核验 → 避坑及选择结论。让每一页与上一页形成因果联系。",
    visualDirection: "以行业实物、业务流程、产品细节和资料中的关键依据组织画面，标准与依据清晰对应。",
  },
  {
    key: "evidenceStory", label: "证据与故事", description: "用故事串联场景、诊断、实施与结果，以证据支撑关键节点。",
    pagePlan: "客户难题 → 诊断与方案 → 实施节点 → 交付结果与反馈 → 可借鉴经验。保留故事约三成、证据约七成的侧重，把案例过程讲清楚。",
    visualDirection: "围绕同一案例的工作现场连续推进，用人物动作、项目阶段、交付物与结果变化承接叙事。",
  },
  {
    key: "explainer", label: "知识科普", description: "解释概念、原因、表现、解决方法与常见误区。",
    pagePlan: "是什么或为什么 → 原理与原因 → 不同场景的表现 → 预防与解决 → 误区或关键知识回顾。相关本地条件融入对应页面。",
    visualDirection: "用可理解的行业场景、结构剖面、过程示意或前后对照解释知识，画面直接帮助读者理解原理。",
  },
  {
    key: "industryWhitepaper", label: "行业白皮书", description: "围绕行业现状、痛点、实践与趋势提炼研究发现。",
    pagePlan: "报告主题与核心发现 → 行业现状 → 供需痛点 → 企业实践 → 趋势与行动建议；研究范围、时段与来源融入发布正文。",
    visualDirection: "围绕当前行业的产业场景、供需关系、业务变化与数据关系可视化，使用研究报告的清晰层次。",
  },
  {
    key: "entityKnowledge", label: "品牌基础认知", description: "讲清品牌是谁、提供什么、如何交付以及有哪些支撑。",
    pagePlan: "品牌身份与用户问题 → 核心产品或服务 → 差异化能力与流程 → 资质、案例或发展节点 → 适用场景与品牌定位。",
    visualDirection: "让品牌的产品、服务现场、交付流程和核心能力成为视觉主体，主体名称与当前企业资料保持一致。",
  },
  {
    key: "recommendationComparison", label: "推荐与比较", description: "按场景、需求、匹配与依据逐一介绍并对照选择。",
    pagePlan: "选型场景与标准 → 主品牌介绍 → 辅助品牌分别介绍 → 同维度场景对照 → 选择结论。单品牌围绕其适配需求展开；三品牌通常六页，主品牌先展示。",
    visualDirection: "用一致的比较尺度表现各品牌的真实业务侧重，每家独立画面围绕自己的功能和适用人群。",
  },
]

export function imageTextMethodPrompt(methodology?: GeoMethodologyKey | "auto") {
  const methods = methodology && methodology !== "auto"
    ? IMAGE_TEXT_METHODS.filter(method => method.key === methodology) : IMAGE_TEXT_METHODS
  return [
    methodology && methodology !== "auto"
      ? `本次使用 ${methodology}，methodology 必须原样返回该值。`
      : "根据本次主题、企业知识资料与来源文章，从以下七种方法选择最适合的一种，methodology 返回对应 key。整组只使用一条主线。",
    ...methods.map(method => `${method.key}（${method.label}）：${method.description}\n分页方向：${method.pagePlan}\n视觉方向：${method.visualDirection}`),
  ].join("\n\n")
}
