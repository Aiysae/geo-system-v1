import "server-only"
import { AGENT_ACTIONS } from "@/lib/agent/action-catalog"
import { answer } from "./plans"
import type { AssistantState } from "./store"

const groups = [
  { title: "检测、调研和诊断", match: /检测|监测|调研|诊断|难度|成本/u, actions: /^(?:penetration|research|diagnosis|difficulty)\./u },
  { title: "企业资料、选题和词库", match: /企业资料|知识库|客群|选题|词库|关键词/u, actions: /^(?:knowledge|keyword|brand)\./u },
  { title: "文章、图文和视频", match: /文章|图文|视频|素材|创作/u, actions: /^(?:article|image-text|video)\./u },
  { title: "发布计划、账号和媒体", match: /发布|分发|媒体|投放/u, actions: /^(?:publishing|media)\./u },
  { title: "GEO 运营、执行记录和报告", match: /运营|报告|周报|月报|执行记录/u, actions: /^(?:workflow|feedback|report)\./u },
  { title: "官网、域名和线索", match: /官网|网站|域名|线索/u, actions: /^site\./u },
  { title: "高级版额度与签约数据", match: /高级版|额度|签约数据/u, actions: /^premium\./u },
  { title: "名片、会议纪要和 PPT", match: /名片|会议|录音|PPT|演示文稿/iu, actions: /^office\./u },
]
export function describeCapabilities(state: AssistantState, text: string) {
  const specific = /(?:有哪些|能做哪些|支持哪些|可(?:以)?做哪些|能帮我做什么|都能做什么|有什么)(?:操作|功能|工作|事项|能力)|(?:能(?:帮我)?做什么|都可以做什么)[？?。]?$/u.test(text)
  if (!specific || /(?:写一篇|生成一篇|《|“)/u.test(text)) return false
  const matches = groups.filter(group => group.match.test(text))
  if (/个人账户|团队|客户目录|任务中心/u.test(text)) {
    const items = [
      [/个人账户/u, "查询积分、账单和通知，修改昵称、提醒偏好和报告出品方。"],
      [/团队/u, "管理团队、邀请成员、调整权限、共享或收回客户。"],
      [/客户目录/u, "查看、新建、切换和维护企业档案。"],
      [/任务中心/u, "查看企业任务、读取产物或取消仍可停止的任务。"],
    ] as const
    answer(state, items.filter(([match]) => match.test(text)).map(([,description]) => description).join("\n"))
  } else if (!matches.length) {
    answer(state, "我是途途。可以在这里选择或新建企业，" + groups.map(g => g.title).join("，") + "都可以用对话处理。也可以查询任务、管理团队和个人账户。问“官网有哪些操作”可以查看具体能力，或直接说“给官网做一次诊断”。")
  } else {
    const actions = AGENT_ACTIONS.filter(a => !a.deprecated && matches.some(group => group.actions.test(a.name)))
    const titles = [...new Set(actions.map(a => a.title.split(/[；;]/u)[0]))]
    if (matches.some(group => group.actions.test("knowledge.import"))) titles.unshift("查看和维护基础资料与事实条目", "整理、确认和编辑客群画像，选用预设形象或上传头像")
    answer(state, matches.map(g => g.title).join("、") + "支持以下操作，实际执行按当前账号权限和已开通的服务核对。\n" + titles.map(t => "· " + t).join("\n"))
  }
  return true
}
