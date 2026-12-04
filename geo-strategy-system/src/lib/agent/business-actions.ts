import "server-only"

import * as z from "zod/v4"
import { estimateFeatureCredits } from "@/lib/pricing"
import { PREMIUM_ACTION_CREDITS } from "@/lib/premium/pricing"
import type { AgentActionRegistryEntry, AgentActionEstimate } from "./action-catalog"
import type { AgentModuleKey, AgentScope } from "@/types/agent"

const requestId = z.string().regex(/^[A-Za-z0-9_-]{16,120}$/).describe("同一次操作持续复用的幂等请求编号")
export const businessContextShape = {
  clientId: z.string().min(1).max(160), teamId: z.string().min(1).max(160).optional(), requestId,
  dryRun: z.boolean().optional().default(false),
}
const id = z.string().min(1).max(200)
const version = z.number().int().min(1)
const context = z.object(businessContextShape)
const item = { ...businessContextShape, itemId: id }
const site = { ...businessContextShape, siteId: z.string().regex(/^[a-f0-9]{32}$/).optional() }
const jsonObject = z.record(z.string(), z.unknown())

function entry(tool: string, title: string, scope: AgentScope, schema: z.ZodType,
  extra: Partial<AgentActionRegistryEntry> = {}): AgentActionRegistryEntry & { operationScope: AgentScope } {
  return { mcpTool: `shitu_${tool}`, title, description: title, module: scope.split(".")[0] as AgentModuleKey,
    requiredScope: scope, schema, billable: false, idempotent: true, ...extra, operationScope: extra.operationScope || scope }
}
const dataId = z.string().regex(/^[a-f0-9]{32}$/)
const publicSource = z.object({ assetId: z.string().min(1).max(140), version: z.string().regex(/^[a-f0-9]{64}$/) })
const readOnly = { readOnly: true } as const
const editSite = { operationScope: "client.edit" } as const
const editImage = { operationScope: "article.edit" } as const

export const BUSINESS_AGENT_ACTIONS = {
  "brand.vocabulary.list": entry("brand_vocabulary_list", "查看品牌词库", "keyword.view", context, readOnly),
  "brand.vocabulary.import": entry("brand_vocabulary_import", "将新关键词导入品牌词库", "keyword.execute", z.object({ ...businessContextShape, text: z.string().trim().min(1).max(2_000_000).describe("每行一个关键词，或带词项及分类列的 CSV") })),
  "brand.vocabulary.export": entry("brand_vocabulary_export", "下载品牌词库 CSV", "keyword.view", context, readOnly),
  "office.list": entry("office_list", "查看员工名片、已上传录音、办公文件及会议纪要和 PPT 任务", "client.view", context, readOnly),
  "office.card.save": entry("office_card_save", "创建或更新员工名片", "client.edit", z.object({
    ...businessContextShape, id: dataId.optional(), revision: z.number().int().nonnegative().default(0), name: z.string().trim().min(1).max(64).optional(),
    role: z.string().trim().min(1).max(100).optional(), greeting: z.string().max(250).optional(), contact: z.string().max(160).optional(),
    enabled: z.boolean().optional().describe("是否对外开放名片；创建时默认不公开"), sources: z.array(publicSource).max(100).optional(), files: z.array(dataId).max(100).optional(),
  })),
  "office.presentation.create": entry("office_presentation_create", "根据演示主题和内容要求生成可下载的 PPT", "article.execute", z.object({
    ...businessContextShape, title: z.string().trim().min(1).max(90), brief: z.string().trim().min(1).max(20000).describe("听众、目的和内容要点"),
  }), { billable: true }),
  "office.meeting.create": entry("office_meeting_create", "根据已有录音生成会议纪要和逐字稿", "article.execute", z.object({
    ...businessContextShape, title: z.string().trim().min(1).max(90), recordingId: dataId.describe("office.list 返回的本品牌 recording 文件编号"),
  }), { billable: true }),
  "office.job.get": entry("office_job_get", "查询会议纪要或 PPT 的处理进度和下载结果", "article.view", z.object({ ...businessContextShape, jobRequestId: requestId }), readOnly),
  "office.file.download": entry("office_file_download", "下载已有办公文件或名片素材", "article.export", z.object({ ...businessContextShape, fileId: dataId }), readOnly),
  "office.file.delete": entry("office_file_delete", "删除本品牌一份办公文件或名片素材", "client.edit", z.object({ ...businessContextShape, fileId: dataId }), { destructive: true }),
  "site.domain.bind": entry("site_domain_bind", "绑定官网自有域名，获取 DNS 验证信息", "client.edit", z.object({ ...site, hostname: z.string().trim().min(3).max(253), bindingId: z.string().uuid().nullable().default(null) })),
  "site.domain.verify": entry("site_domain_verify", "核验官网域名 DNS 配置", "client.edit", z.object({ ...site, bindingId: z.string().uuid() })),
  "site.domain.remove": entry("site_domain_remove", "解绑官网自有域名", "client.edit", z.object({ ...site, bindingId: z.string().uuid() }), { destructive: true }),
  "site.lead.update": entry("site_lead_update", "更新官网客户线索跟进阶段", "client.edit", z.object({ ...site, leadId: z.string().uuid(), stage: z.enum(["new", "following", "closed"]) })),
  "site.satellites.list": entry("site_satellites_list", "查看地区独立站及专题站", "client.view", z.object(site), readOnly),
  "site.satellites.sync": entry("site_satellites_sync", "根据官网草稿同步地区独立站及专题站", "client.edit", z.object({ ...site, version })),
  "site.images.match": entry("site_images_match", "为官网草稿自动匹配图片", "client.edit", z.object({ ...site, version })),
  "site.settings.get": entry("site_settings_get", "查看官网客服和对外资料设置", "client.edit", z.object(site), readOnly),
  "site.settings.save": entry("site_settings_save", "保存官网客服设置和已批准的对外知识资料", "client.edit", z.object({ ...site, revision: z.number().int().nonnegative(),
    enabled: z.boolean(), displayName: z.string().trim().min(1).max(80), contact: z.string().max(200), approvedSources: z.array(publicSource).max(100),
  })),
  "image-text.list": entry("image_text_list", "读取图文作品与素材", "article.view", context, readOnly),
  "image-text.run": entry("image_text_run", "生成图文；返回真实后台任务，通过 image-text.get 查看作品", "article.execute", z.object({
    ...businessContextShape, topic: z.string().trim().min(1).max(300), mode: z.enum(["single", "top3"]).optional(),
    generationMode: z.enum(["whole-image", "template"]).optional(),
    methodology: z.enum(["auto", "problemSolution", "primaryEvidence", "evidenceStory", "explainer", "industryWhitepaper", "entityKnowledge", "recommendationComparison"]).optional(),
    audiencePersonaId: id.optional(), extraRequirements: z.string().max(1500).optional(), backgroundAssetIds: z.array(id).max(8).optional(),
    source: z.object({ title: z.string().max(180).optional(), markdown: z.string().trim().min(1).max(60_000), articleId: id.optional() }).optional(),
  }), { billable: true, taskSource: "background" }),
  "image-text.get": entry("image_text_get", "读取图文版本、页面与生成任务", "article.view", z.object(item), readOnly),
  "image-text.update": entry("image_text_update", "保存图文结构化文稿；版本必须与当前作品一致", "article.manage", z.object({ ...item, version, document: jsonObject }), editImage),
  "image-text.cancel": entry("image_text_cancel", "停止图文和正在运行的配图任务", "article.manage", z.object(item), { ...editImage, destructive: true }),
  "image-text.retry": entry("image_text_retry", "重试失败图文或重新排版已完成作品；复用原业务扣费规则", "article.execute", z.object(item), { billable: true, taskSource: "background" }),
  "image-text.image.run": entry("image_text_image_run", "为指定图文页面重新生成图片", "article.execute", z.object({
    ...item, version, pageId: id, prompt: z.string().trim().min(1).max(1200).optional(), imageModel: z.enum(["z-image-turbo", "qwen-image-2.1-turbo"]).optional(),
  }), { billable: true, taskSource: "background" }),
  "image-text.render": entry("image_text_render", "排版当前图文版本并保存成品图片", "article.manage", z.object({ ...item, version }), editImage),
  "image-text.publish": entry("image_text_publish", "把已排版图文导入本机发布库；返回文章 ID，尚未向平台发布", "article.export", z.object({ ...item, version })),
  "premium.balance.get": entry("premium_balance_get", "读取高级版有效期、积分、新闻次数和商业媒体次数", "client.view", context, readOnly),
  "site.get": entry("site_get", "读取官网、文章、线索与当前配置", "client.view", z.object({ ...site,
    articlePage: z.number().int().positive().max(100000).optional(), leadPage: z.number().int().positive().max(100000).optional(),
  }), readOnly),
  "site.builder.get": entry("site_builder_get", "读取官网草稿、生成记录和发布版本", "client.view", z.object(site), readOnly),
  "site.builder.prepare": entry("site_builder_prepare", "准备官网可用资料和策略", "client.edit", z.object(site), editSite),
  "site.builder.generate": entry("site_builder_generate", "按当前配置生成官网或指定栏目；沿用高级版积分", "article.execute", z.object({
    ...site, version: z.number().int().min(0), brief: z.string().max(600).optional(), field: z.enum(["intro", "products", "cases", "about"]).optional(),
    features: z.object({ chat: z.boolean(), news: z.boolean(), newsAdmin: z.boolean(), cities: z.boolean(), thirdParty: z.boolean() }).optional(),
  }), { billable: true, ...editSite }),
  "site.builder.edit": entry("site_builder_edit", "修改官网草稿；保留版本冲突检查", "client.edit", z.object({ ...site, version: z.number().int().min(0), layout: jsonObject }), editSite),
  "site.builder.publish": entry("site_builder_publish", "确认并发布指定官网草稿版本", "client.edit", z.object({ ...site, version, liveRevision: z.number().int().min(0) }), editSite),
  "site.article.create": entry("site_article_create", "把原创稿或工作台已保存文章导入官网草稿", "client.edit", z.object({ ...site,
    source: z.enum(["original", "import"]), outputId: id.optional(), title: z.string().max(160).optional(), body: z.string().max(50_000).optional(),
  }).refine(v => v.source === "import" ? Boolean(v.outputId) : Boolean(v.title?.trim() && v.body?.trim()), "请提供来源作品或完整原创稿"), editSite),
  "site.article.generate": entry("site_article_generate", "生成官网普通文章；按高级版普通文章原价计费一次", "article.execute", z.object({ ...site, topic: z.string().trim().min(1).max(180) }), { billable: true, ...editSite }),
  "site.article.manage": entry("site_article_manage", "编辑、审核、发布、撤回或定时发布官网文章", "client.edit", z.object({ ...site,
    articleId: z.string().uuid(), version, operation: z.enum(["edit", "approve", "publish", "withdraw", "schedule"]),
    title: z.string().max(160).optional(), body: z.string().max(50_000).optional(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  }).refine(v => v.operation !== "edit" || Boolean(v.title?.trim() && v.body?.trim()), "编辑需要标题和正文")
    .refine(v => v.operation !== "schedule" || Boolean(v.date), "定时发布需要日期"), { ...editSite, destructive: true }),
  "site.deployment.get": entry("site_deployment_get", "读取官网上线状态与配置检查结果", "client.view", z.object(site), readOnly),
  "site.deployment.run": entry("site_deployment_run", "执行已有官网的自动上线检查；如配置缺失将保留真实待配置状态", "client.edit", z.object(site), editSite),
  "media.catalog.list": entry("media_catalog_list", "读取可投放新闻和商业媒体栏目", "article.view", context, readOnly),
  "media.order.list": entry("media_order_list", "读取当前品牌媒体订单", "article.view", z.object({ ...businessContextShape, before: z.string().uuid().optional() }), readOnly),
  "media.order.get": entry("media_order_get", "读取媒体订单明细和真实回执", "article.view", z.object({ ...businessContextShape, orderId: z.string().uuid() }), readOnly),
  "media.order.create": entry("media_order_create", "提交已确认媒体定稿；仅预占对应新闻或商业媒体次数，等待运营受理与回执", "article.execute", z.object({
    ...businessContextShape, kind: z.enum(["news", "commercial"]), title: z.string().trim().min(1).max(180), body: z.string().trim().min(1).max(60_000),
    channelIds: z.array(z.string().uuid()).min(1).max(100), confirmed: z.literal(true), subscriptionId: z.string().uuid().optional(),
  }).refine(v => new Set(v.channelIds).size === v.channelIds.length && (v.kind !== "news" || v.channelIds.length <= 20), "栏目重复或超过该媒体类型的批量上限"), { billable: true }),
  "media.order.accept": entry("media_order_accept", "运营受理媒体订单；仅原管理员身份可执行", "feedback.manage", z.object({ ...businessContextShape, orderId: z.string().uuid() }), { operationScope: "feedback.edit" }),
  "media.receipt.record": entry("media_receipt_record", "运营登记媒体回执；保留管理员、订单归属、链接与结算状态校验", "feedback.manage", z.object({
    ...businessContextShape, orderId: z.string().uuid(), rows: z.array(z.object({
      itemId: z.string().uuid(), state: z.enum(["submitted", "published", "rejected", "unknown"]), supplierRef: z.string().max(200).optional(),
      url: z.string().url().max(1000).optional(), note: z.string().max(500).optional(), verified: z.boolean().optional(),
      expectedState: z.enum(["queued", "submitted", "published", "rejected", "unknown"]).optional(),
    }).refine(v => v.state !== "published" || Boolean(v.url && v.verified), "见刊回执需要已核验链接")
      .refine(v => v.state !== "rejected" || Boolean(v.note && v.verified), "退稿需要核验依据")
      .refine(v => !["submitted", "unknown"].includes(v.state) || Boolean(v.supplierRef), "请提供原渠道单号")).min(1).max(100),
  }), { operationScope: "feedback.edit", destructive: true }),
  "publishing.production.list": entry("publishing_production_list", "读取可导入本机发布库的生产文章与正文预览", "article.view", z.object({ ...businessContextShape, batchId: id.optional(), runId: id.optional(), itemId: id.optional() }), readOnly),
  "publishing.production.import": entry("publishing_production_import", "导入生产成稿到本机发布库；返回文章 ID，尚未向平台发布；自由正文 current 需要全客户授权", "article.export", z.object({
    ...businessContextShape, kind: z.enum(["current", "batch", "production_run", "imageText"]), batchId: id.optional(), runId: id.optional(), itemId: id.optional(),
    itemIds: z.array(id).min(1).max(50).optional(), variant: z.enum(["original", "media"]).optional(), version: version.optional(),
    title: z.string().max(200).optional(), markdown: z.string().max(300_000).optional(), metadata: jsonObject.optional(),
  }).refine(v => v.kind === "current" ? Boolean(v.markdown?.trim()) : v.kind === "batch" ? Boolean(v.batchId)
    : v.kind === "production_run" ? Boolean(v.runId && v.itemIds?.length) : Boolean(v.itemId && v.version), "请提供对应来源的标识与版本")),
} as const

export type BusinessAgentAction = keyof typeof BUSINESS_AGENT_ACTIONS
export function isBusinessAgentAction(value: string): value is BusinessAgentAction {
  return Object.prototype.hasOwnProperty.call(BUSINESS_AGENT_ACTIONS, value)
}

export function estimateBusinessAgentAction(action: BusinessAgentAction, input: Record<string, unknown>): AgentActionEstimate {
  const definition = BUSINESS_AGENT_ACTIONS[action]
  let credits = action === "image-text.run" || action === "image-text.retry" ? estimateFeatureCredits("imageTextGeneration")
    : action === "image-text.image.run" ? estimateFeatureCredits("imageTextImage")
    : action === "site.builder.generate" ? PREMIUM_ACTION_CREDITS.get(input.field ? "site_section" : "site_build")!
    : action === "office.presentation.create" ? PREMIUM_ACTION_CREDITS.get("employee_presentation")!
    : action === "office.meeting.create" ? PREMIUM_ACTION_CREDITS.get("employee_meeting")!
    : action === "site.article.generate" ? PREMIUM_ACTION_CREDITS.get("standard_article")! : 0
  if (action === "image-text.retry" && input._retryAlreadyComplete === true) credits = 0
  const units = action === "media.order.create" ? (input.channelIds as unknown[]).length : 1
  const resources = action === "media.order.create"
    ? { credits: 0, news: input.kind === "news" ? units : 0, commercial: input.kind === "commercial" ? units : 0 }
    : { credits, news: 0, commercial: 0 }
  return { clientId: String(input.clientId), teamId: input.teamId ? String(input.teamId) : undefined,
    requestId: String(input.requestId), scope: definition.requiredScope as AgentScope,
    units, credits, resources, label: definition.title,
    ...(input._billingSource === "premium" ? { billingSource: "premium" as const } : {}),
  }
}
