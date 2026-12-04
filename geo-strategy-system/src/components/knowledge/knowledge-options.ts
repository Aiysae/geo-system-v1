import type { GeoEvidenceLevel, GeoKnowledgeAssetKind, GeoKnowledgeAssetStatus } from "@/types/geo-methodology"

export const KIND_OPTIONS: Array<{ value: GeoKnowledgeAssetKind; label: string }> = [
  { value: "identity", label: "主体信息" },
  { value: "product", label: "产品" },
  { value: "service", label: "服务" },
  { value: "advantage", label: "核心优势" },
  { value: "credential", label: "资质认证" },
  { value: "report", label: "报告数据" },
  { value: "case", label: "案例" },
  { value: "quote", label: "人物引述" },
  { value: "pricing", label: "价格成本" },
  { value: "media", label: "媒体资料" },
  { value: "competitor", label: "竞品资料" },
  { value: "boundary", label: "适用边界" },
  { value: "other", label: "其他" },
]

export const EVIDENCE_OPTIONS: Array<{ value: GeoEvidenceLevel; label: string }> = [
  { value: "official", label: "官方资料" },
  { value: "primary", label: "一手资料" },
  { value: "verifiedThirdParty", label: "第三方可核验" },
  { value: "ownedRecord", label: "内部记录" },
  { value: "context", label: "背景资料" },
]

export const STATUS_OPTIONS: Array<{ value: GeoKnowledgeAssetStatus; label: string }> = [
  { value: "provided", label: "已提供" },
  { value: "sourceLinked", label: "已关联来源" },
  { value: "reviewed", label: "已复核" },
  { value: "verified", label: "已验证" },
  { value: "pendingReview", label: "待审核" },
  { value: "conflicted", label: "存在冲突" },
  { value: "expired", label: "已过期" },
  { value: "archived", label: "已归档" },
]
