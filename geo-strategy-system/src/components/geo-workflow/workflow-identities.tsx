import { ModelIdentity } from "@/components/model-identity"
import { PlatformIdentity } from "@/components/platform-identity"
import type { ModelKey } from "@/types"

export const modelLabels: Record<ModelKey, string> = {
  doubao: "豆包", deepseek: "DeepSeek", qwen: "千问", kimi: "Kimi", ernie: "文心", hunyuan: "元宝", zhipu: "智谱",
}
export const writingPlatforms = [
  { id: "zhihu", label: "知乎" }, { id: "sohu", label: "搜狐" }, { id: "toutiao", label: "今日头条" },
  { id: "baijiahao", label: "百家号" }, { id: "xiaohongshu", label: "小红书" },
]

export function ScopeIdentities({ models = [], platforms = [] }: { models?: ModelKey[]; platforms?: string[] }) {
  return <dl className="grid min-w-0 gap-3 text-sm sm:grid-cols-2">
    <div><dt className="mb-1 font-medium text-slate-600">检测平台</dt>
      <dd className="flex flex-wrap gap-x-3 gap-y-1">{models.map(model => <ModelIdentity key={model} model={model} label={modelLabels[model]} />)}</dd>
    </div>
    <div><dt className="mb-1 font-medium text-slate-600">稿件适配平台</dt>
      <dd className="flex flex-wrap gap-x-3 gap-y-1">{platforms.map(platform => <PlatformIdentity key={platform} platform={platform} label={writingPlatforms.find(item => item.id === platform)?.label} />)}</dd>
    </div>
  </dl>
}
