"use client"

import { Label } from "@/components/ui/label"
import { CreationChoiceGroup } from "@/components/creation-choice-group"
import { Select } from "@/components/ui/select"
import { GEO_ARTICLE_FORMAT_OPTIONS } from "@/lib/geo-methodology/article-formats"
import { getGeoContentRecipe } from "@/lib/geo-methodology/content-recipes"
import type {
  ArticleMethodologySelection,
  GeoArticleFormatKey,
  GeoBrandLayout,
  GeoContentPlatform,
  GeoMethodologyKey,
  GeoTitleStrategy,
} from "@/types"

export const ARTICLE_METHOD_OPTIONS: Array<{ value: GeoMethodologyKey; label: string }> = [
  { value: "problemSolution", label: "问题解答" },
  { value: "primaryEvidence", label: "有依据的指南" },
  { value: "evidenceStory", label: "真实案例" },
  { value: "explainer", label: "知识科普" },
  { value: "industryWhitepaper", label: "行业研究" },
  { value: "entityKnowledge", label: "品牌介绍" },
  { value: "recommendationComparison", label: "推荐与比较" },
]

const PLATFORM_OPTIONS: Array<{ value: GeoContentPlatform; label: string }> = [
  { value: "auto", label: "自动适配" },
  { value: "universal", label: "通用文章" },
  { value: "officialSite", label: "官网" },
  { value: "sohu", label: "搜狐" },
  { value: "toutiao", label: "今日头条" },
  { value: "netease", label: "网易" },
  { value: "baijiahao", label: "百家号" },
  { value: "zhihu", label: "知乎" },
  { value: "xiaohongshu", label: "小红书" },
  { value: "douyin", label: "抖音" },
]

const BRAND_LAYOUT_OPTIONS: Array<{ value: GeoBrandLayout; label: string }> = [
  { value: "auto", label: "自动安排" },
  { value: "singlePrimary", label: "单一主品牌" },
  { value: "primaryFourSupporting", label: "主推品牌在前，其他品牌补充" },
  { value: "tieredFive", label: "分层介绍" },
  { value: "comparisonMatrix", label: "同维度比较" },
  { value: "topList", label: "榜单清单" },
]

const TITLE_OPTIONS: Array<{ value: GeoTitleStrategy; label: string }> = [
  { value: "auto", label: "自动选择" },
  { value: "directAnswer", label: "直接回答" },
  { value: "audienceScenario", label: "人群场景" },
  { value: "decisionCriteria", label: "决策标准" },
  { value: "evidenceHook", label: "证据切入" },
  { value: "riskAvoidance", label: "风险避坑" },
  { value: "localService", label: "本地服务" },
  { value: "comparisonMatrix", label: "对比矩阵" },
  { value: "tieredList", label: "分层清单" },
  { value: "marketTrend", label: "趋势研究" },
  { value: "priceTransparency", label: "价格成本" },
]

interface Props {
  value?: ArticleMethodologySelection
  knowledgeAssetCount: number
  sourceLinkedAssetCount: number
  onChange: (value: ArticleMethodologySelection) => void
}

export default function ArticleMethodologyPanel({
  value,
  knowledgeAssetCount,
  sourceLinkedAssetCount,
  onChange,
}: Props) {
  const current: ArticleMethodologySelection = {
    mode: value?.mode === "manual" ? "manual" : "auto",
    methodKey: value?.methodKey,
    routingVersion: "method-v1",
    articleFormat: value?.articleFormat || "auto",
    targetPlatform: value?.targetPlatform || "auto",
    brandLayout: value?.brandLayout || "auto",
    titleStrategy: value?.titleStrategy || "auto",
  }
  const manual = current.mode === "manual" && Boolean(current.methodKey)
  const recipe = getGeoContentRecipe(current.methodKey || "problemSolution")
  const selectedLabel = ARTICLE_METHOD_OPTIONS.find(option => option.value === current.methodKey)?.label
  const formatOptions = GEO_ARTICLE_FORMAT_OPTIONS.filter(option => recipe.allowedFormats.includes(option.value))
  const patch = (next: Partial<ArticleMethodologySelection>) => onChange({ ...current, ...next })

  return (
    <div className="space-y-3">
      <CreationChoiceGroup label="稿件适配平台" options={PLATFORM_OPTIONS} value={current.targetPlatform || "auto"}
        onChange={targetPlatform => patch({ targetPlatform })} />

      <details className="border-t border-slate-100 pt-3">
        <summary className="cursor-pointer text-xs font-medium text-slate-600">
          文章方向与版式
          <span className="ml-2 font-normal text-slate-500">{manual ? selectedLabel : "按问题自动选择"}</span>
        </summary>
        <div className="mt-3 space-y-3">
          <Label className="block text-xs">
            <span className="mb-1.5 block font-medium text-slate-600">文章方向</span>
            <Select
              aria-label="文章方向"
              value={manual ? current.methodKey : "auto"}
              onChange={event => patch({
                mode: event.target.value === "auto" ? "auto" : "manual",
                methodKey: event.target.value === "auto" ? undefined : event.target.value as GeoMethodologyKey,
                articleFormat: "auto",
                brandLayout: "auto",
                titleStrategy: "auto",
              })}
            >
              <option value="auto">按问题自动选择</option>
              {ARTICLE_METHOD_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </Select>
          </Label>
          <p className="text-xs leading-5 text-slate-500">
            {manual ? recipe.objective : "根据本篇问题和已有资料选择方向，也可指定。"}
          </p>
          {manual && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Label className="text-xs">
                <span className="mb-1.5 block font-medium text-slate-600">章节安排</span>
                <Select
                  aria-label="章节安排"
                  value={recipe.allowedFormats.includes(current.articleFormat as Exclude<GeoArticleFormatKey, "auto">)
                    ? current.articleFormat : "auto"}
                  onChange={event => patch({ articleFormat: event.target.value as GeoArticleFormatKey })}
                >
                  <option value="auto">按文章方向安排</option>
                  {formatOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </Select>
              </Label>
              <Label className="text-xs">
                <span className="mb-1.5 block font-medium text-slate-600">品牌展示</span>
                <Select aria-label="品牌展示" value={current.brandLayout}
                  onChange={event => patch({ brandLayout: event.target.value as GeoBrandLayout })}>
                  {BRAND_LAYOUT_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </Select>
              </Label>
              <Label className="text-xs sm:col-span-2">
                <span className="mb-1.5 block font-medium text-slate-600">标题方向</span>
                <Select aria-label="标题方向" value={current.titleStrategy}
                  onChange={event => patch({ titleStrategy: event.target.value as GeoTitleStrategy })}>
                  {TITLE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </Select>
              </Label>
            </div>
          )}
          <p className="text-xs leading-5 text-slate-500">
            企业资料共 {knowledgeAssetCount} 条，其中 {sourceLinkedAssetCount} 条带来源；本篇按问题选用。
          </p>
        </div>
      </details>
    </div>
  )
}
