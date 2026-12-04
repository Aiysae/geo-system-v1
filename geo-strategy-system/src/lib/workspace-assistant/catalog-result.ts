import type { AssistantLink } from "./types"

export type CatalogReceipt = {
  text: string
  links?: AssistantLink[]
  taskId?: string
  choices?: { id: string; label: string; field?: string }[]
}

export function resultObject(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export function localResultLink(value: unknown): value is string {
  if (typeof value !== "string" || !/^\/(?!\/)/u.test(value) || /[\\\s]/u.test(value) || Array.from(value).some(char => char.charCodeAt(0) < 32)) return false
  try {
    return value.split(/[?#]/u,1)[0].split("/").every(part => {
      const decoded = decodeURIComponent(part)
      return decoded !== "." && decoded !== ".." && !/[\\/]/u.test(decoded)
    })
  } catch { return false }
}

const names: Record<string, string> = {
  voiceover:"口播",screenText:"画面文字",imageBrief:"配图说明",coverTitle:"封面标题",coverImageBrief:"封面要求",tags:"标签",
  caption:"图文配文",bullets:"要点",perspective:"视角",strengths:"优势",insights:"洞察",issues:"问题",generatedAt:"生成时间",
  revision:"当前版本",role:"职务",seconds:"时长（秒）",hostname:"域名",
  term:"词项", added:"本次新增", displayName:"展示名称", siteId:"网站编号", assetId:"资料编号", bindingId:"域名绑定编号", leadId:"线索编号",
  entry:"访问入口", inquiry:"已咨询", material:"已查看资料", domainDnsTarget:"CNAME 目标", verifiedAt:"验证通过时间", checkedAt:"最近验证时间",
  groupName:"账号分组", group_name:"账号分组", ok:"操作成功", articleIds:"稿件", assetIds:"素材",
  add: "排除名称", remove: "恢复名称", excludedSubjects: "已排除", global: "全局排除", operation: "具体操作", publish: "对外发布",
  publishMode: "发布方式", publication: "展示范围", publishAuthorized: "允许发布", channelIds: "媒体栏目", accountIds: "发布账号",
  destination: "目标", enabled: "启用", contact: "联系方式", startDate: "开始日期", models: "检测模型",
  industry: "行业", industryName:"行业", targetBrand: "目标品牌", ourBrand: "本品牌", brand: "品牌", mode: "模式", decision: "决定",
  visibility: "可见范围", interval: "间隔", patch: "变更", target: "目标", layout: "布局", policy: "策略", field: "字段",
  recordingId: "录音编号", bodyText:"正文", instructions:"要求", brief: "内容要求", maxCredits: "预算上限",
  jobRequestId: "办公任务编号", subscriptionId:"套餐编号", recording: "录音", held: "冻结", spent: "已使用",
  hits: "命中次数", ourMentions: "品牌提及次数", totalSlots: "检测单元数", rate:"占比", scoreDetails:"评分详情",
  id: "编号", name: "名称", title: "标题", label: "名称", topic: "主题", kind: "类型", type: "类型", phase: "阶段",
  fileId: "文件编号", documentId: "文档编号", itemId: "作品编号", requestId: "请求编号", accountId: "账号编号",
  jobId: "任务编号", orderId: "订单编号", planId: "计划编号", batchId: "批次编号", runId: "运行编号",
  status: "状态", state: "状态", stage: "进度", version: "版本", url: "链接", publicUrl: "公开链接", shareUrl: "分享链接",
  publishedUrl: "发布链接", remote_url: "发布链接", website: "官网", domain: "域名", platform: "平台",
  total: "总数", count: "数量", targetCount: "目标数量", available: "可用", reserved: "已预占", consumed: "已使用",
  credits: "积分", news: "新闻媒体次数", commercial: "商业媒体次数", periodStart: "开始日期", periodEnd: "结束日期",
  nextRunAt: "下次执行", timeLocal: "执行时间", intervalDays: "间隔天数", createdAt: "创建时间", updatedAt: "更新时间",
  progressPercent: "进度", score: "评分", summary: "摘要", message: "说明", description: "说明",
  text: "内容", content: "内容", answer: "回答", article: "文章", markdown: "正文", body: "正文",
  result: "结果", results: "结果", questions: "问题", question: "问题", keyword: "关键词", keywords: "关键词",
  highlights: "要点", recommendations: "建议", findings: "发现", weaknesses: "薄弱环节", conclusion: "结论",
  explanation: "说明", reason: "原因", strategy: "策略", category: "类别", audience: "受众", goal: "目标",
  active: "已启用", updated: "已更新", deleted: "已删除", imported: "已导入", saved: "已保存",
  reportTitle: "报告标题", executiveSummary: "摘要", diagnosis: "诊断", action: "动作", actionType: "动作",
  source: "来源", supplierRef: "渠道单号", note: "备注", error: "原因", filename: "文件名", fileName: "文件名",
  questionCount: "问题数", articleCount: "文章数", actionCount: "执行项数", estimatedCredits: "预计积分", targetDate: "截止日期",
}
const leadStages: Record<string,string> = {new:"新线索",following:"跟进中",closed:"已结案"}
const statusNames: Record<string, string> = { pending:"等待中", queued:"排队中", running:"执行中", succeeded:"已完成",
  partial:"部分完成", cancelled:"已取消", failed:"失败", blocked:"等待处理", retrying:"重试中", draft:"草稿",
  published:"已发布", active:"已启用", paused:"已暂停", reserved:"处理中", settled:"已完成", released:"已停止", submitted:"已提交" }
const excluded = /^(?:token|api[_-]?key|credential|secret|password|cookie|authorization|base64|raw|debug|payload|inputDigest|html|auth|request|ownerUserId|billingUserId|actorUserId|requestHeaders|headers|links|choices|imageData|dataUrl|storagePath|absolutePath|scopes|clientId|teamId)$/iu
const collectionFields: Record<string, string> = { pages:"pageId",drafts:"draftId",channels:"channelIds", orders:"orderId", reports:"reportId", tasks:"taskId", schedules:"scheduleId",
  runs:"runId", batches:"batchId", histories:"historyId", plans:"planId", materials:"materialIds", files:"fileId", articles:"articleId", sites:"siteId",
  questions:"questionIds", assets:"assetIds", accounts:"accountIds", members:"memberId", leads:"leadId", items:"itemId", cards:"id" }

function labelOf(row: Record<string,unknown>) {
  return [row.label, row.title, row.name, row.reportTitle, row.topic, row.question, row.keyword, row.fileName].find((s): s is string => typeof s === "string" && Boolean(s.trim()))
}

export function catalogResult(title: string, data: unknown, taskId?: string): CatalogReceipt {
  const root = resultObject(data)
  const lines: string[] = []
  const choices: NonNullable<CatalogReceipt["choices"]> = []
  const links = Array.isArray(root.links) ? root.links.flatMap(entry => {
    const { label, href } = resultObject(entry)
    return typeof label === "string" && localResultLink(href) ? [{label,href}] : []
  }).slice(0,20) : []
  const choicesSeen = new Set<string>()
  const addChoice = (id: unknown, label: unknown, field?: unknown) => {
    if (typeof id !== "string" || typeof label !== "string" || !id || !label || choicesSeen.has(String(field) + ":" + id) || choices.length >= 90) return
    choicesSeen.add(String(field) + ":" + id)
    choices.push({ id, label: label.slice(0,200), ...(typeof field === "string" ? {field} : {}) })
  }
  if (Array.isArray(root.choices)) for (const item of root.choices) {
    const row = resultObject(item)
    addChoice(row.id,row.label,row.field)
  }
  let emptyList = false
  function inspect(value: unknown, key: string, depth: number, prefix = ""): void {
    if (value == null || depth > 6 || lines.length >= 70 || excluded.test(key)) return
    if (Array.isArray(value)) {
      if (key === "approvedSources") lines.push("已批准的对外资料：" + value.length + " 份")
      if (!value.length) { if (depth < 3) emptyList = true; return }
      for (const item of value.slice(0,30)) {
        const row = resultObject(item)
        if (key === "entries" && typeof row.term === "string" && typeof row.category === "string") {
          lines.push(row.term + " · " + row.category)
          continue
        }
        if (key === "leads" && typeof row.contact === "string" && typeof row.id === "string") {
          addChoice(row.id,row.contact,"leadId")
          const source = row.source === "card" ? "员工名片" : "官网"
          lines.push([row.contact, leadStages[String(row.stage)] || row.stage, source, row.entry, row.message,
            row.inquiry && "已咨询", row.material && "已查看资料", row.createdAt, row.id].filter(Boolean).join(" · "))
          continue
        }
        const label = labelOf(row)
        const officeJob = key === "jobs" && typeof row.requestId === "string" && ["presentation","meeting"].includes(String(row.kind))
        const id = officeJob ? row.requestId : row.id
        if (label && id) {
          const field = officeJob ? "jobRequestId" : key === "files" && row.kind === "recording" ? "recordingId" : collectionFields[key]
          addChoice(id,label,field)
          lines.push([label, row.role, row.kind === "recording" ? "录音" : undefined, row.revision != null ? "版本 " + row.revision : undefined, statusNames[String(row.status || row.state)] || row.status || row.state, id].filter(Boolean).join(" · "))
        } else inspect(item, key, depth + 1, prefix)
      }
      if (value.length > 30 && lines.length < 70) lines.push("以上显示前 30 项，共 " + value.length + " 项。")
      return
    }
    if (typeof value === "object") {
      const row = resultObject(value)
      if (key === "domain" && typeof row.hostname === "string" && typeof row.id === "string") {
        addChoice(row.id,row.hostname,"bindingId")
        lines.push("域名验证：" + (row.verifiedAt ? "已通过" : row.checkedAt ? "未通过" : "待验证"))
      }
      for (const [name, entry] of Object.entries(row)) {
        const group = ["credits","news","commercial"].includes(key) ? names[key] + " " : prefix
        inspect(entry,name,depth+1,group)
      }
      return
    }
    const label = names[key] || (/^[\p{Script=Han}]{1,20}$/u.test(key) ? key : undefined)
    if (!label || typeof value === "string" && (!value.trim() || /^data:|^file:\/\/|^\/(?:Users|private|var|Volumes)\//iu.test(value))) return
    const shown = typeof value === "boolean" ? (value ? "是" : "否")
      : key === "stage" ? leadStages[String(value)] || String(value)
      : ["status","state"].includes(key) ? statusNames[String(value)] || String(value) : String(value)
    lines.push(prefix + label + "：" + shown.slice(0,4000))
  }
  if (typeof root.text === "string" && root.text.trim()) lines.push(root.text.slice(0,12000))
  else if (Array.isArray(root.leads)) {
    const { config, domain, leads, ...rest } = root
    inspect({config,domain,leads,...rest},"result",0)
  } else inspect(data,"result",0)
  if (!lines.length && emptyList) lines.push("当前查询没有记录。")
  return { text: [title, ...new Set(lines)].join("\n").slice(0,14000), ...(taskId ? {taskId} : {}),
    ...(links.length ? {links} : {}), ...(choices.length ? {choices} : {}) }
}
