import { createElement, type ComponentType, type CSSProperties, type HTMLAttributes, type SVGProps } from "react";
import type { LucideProps } from "lucide-react";
import { cn } from "@/lib/utils";

type Shape = readonly ["image", SVGProps<SVGImageElement>];
type Family = "analysis" | "content" | "delivery" | "business" | "system";
type Definition = { label: string; family: Family; shapes: readonly Shape[] };

function defineModule(module: string, label: string, family: Family): Definition {
  return {
    label,
    family,
    shapes: [["image", {
      href: `/module-icons/3d/${module}.webp`,
      x: -1,
      y: -1,
      width: 26,
      height: 26,
      preserveAspectRatio: "xMidYMid meet",
    }]],
  };
}

// Compact controls and App badges use the same finished 3D artwork.
export const MODULE_DEFINITIONS = {
  overview: defineModule("overview", "工作台", "system"),
  research: defineModule("research", "行业调研", "analysis"),
  penetration: defineModule("penetration", "AI 搜索可见度", "analysis"),
  diagnosis: defineModule("diagnosis", "网站诊断", "analysis"),
  difficulty: defineModule("difficulty", "竞争评估", "analysis"),
  keyword: defineModule("keyword", "关键词策略", "content"),
  plan: defineModule("plan", "发布规划", "content"),
  article: defineModule("article", "文章创作", "content"),
  imageText: defineModule("assets", "图文创作", "content"),
  video: defineModule("video", "视频创作", "content"),
  feedback: defineModule("feedback", "执行反馈", "analysis"),
  publishing: defineModule("publishing", "多平台发布", "delivery"),
  site: defineModule("site", "品牌官网", "business"),
  brand: defineModule("brand", "品牌资料", "business"),
  insights: defineModule("insights", "经营洞察", "analysis"),
  cards: defineModule("cards", "员工名片", "business"),
  meeting: defineModule("meeting", "会议纪要", "content"),
  ppt: defineModule("ppt", "演示文稿", "content"),
  media: defineModule("media", "新闻媒体", "delivery"),
  commercial: defineModule("commercial", "商业媒体", "delivery"),
  quota: defineModule("quota", "积分与额度", "business"),
  knowledge: defineModule("knowledge", "企业知识库", "business"),
  agent: defineModule("agent", "Agent 接入", "system"),
  team: defineModule("team", "团队管理", "system"),
  settings: defineModule("settings", "设置", "system"),
  reports: defineModule("reports", "效果报告", "analysis"),
  tasks: defineModule("tasks", "任务中心", "system"),
  accounts: defineModule("accounts", "发布账号", "delivery"),
  assets: defineModule("assets", "多媒体素材", "content"),
  platforms: defineModule("platforms", "平台状态", "delivery"),
  services: defineModule("services", "代运营服务", "business"),
  admin: defineModule("admin", "管理后台", "system"),
  help: defineModule("help", "使用帮助", "system"),
} as const;

export type ModuleKey = keyof typeof MODULE_DEFINITIONS;
export type ModuleIconComponent = ComponentType<LucideProps>;

export const MODULE_APP_ARTWORK = Object.fromEntries(
  (Object.keys(MODULE_DEFINITIONS) as ModuleKey[]).map((module) => [module, MODULE_DEFINITIONS[module].shapes]),
) as Record<ModuleKey, readonly Shape[]>;

function makeIcon(module: ModuleKey): ModuleIconComponent {
  function BusinessIcon({ size = 24, strokeWidth = 1.8, absoluteStrokeWidth, color = "currentColor", className, children, ...props }: LucideProps) {
    return (
      <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24" fill="none"
        stroke={color} strokeWidth={absoluteStrokeWidth ? Number(strokeWidth) * 24 / Number(size) : strokeWidth}
        strokeLinecap="round" strokeLinejoin="round" focusable="false" aria-hidden="true"
        className={cn("geo-business-icon inline-block", className)} data-module-icon={module} data-icon-variant="3d" {...props}>
        {MODULE_APP_ARTWORK[module].map(([tag, attributes], index) => createElement(tag, { ...attributes, key: index }))}
        {children}
      </svg>
    );
  }
  BusinessIcon.displayName = `ModuleIcon(${module})`;
  return BusinessIcon;
}

export const MODULE_ICONS = Object.fromEntries(
  (Object.keys(MODULE_DEFINITIONS) as ModuleKey[]).map((module) => [module, makeIcon(module)]),
) as Record<ModuleKey, ModuleIconComponent>;

export function ModuleIcon({ module, ...props }: LucideProps & { module: ModuleKey }) {
  const Icon = MODULE_ICONS[module];
  return <Icon {...props} />;
}

export const MODULE_APP_PALETTES = {
  overview: ["#2475FF", "#29D5AE", "#FFB52E"],
  research: ["#2167FF", "#40BFFF", "#FFB52E"],
  penetration: ["#2868FF", "#38C9FF", "#20D6A4"],
  diagnosis: ["#1678F5", "#54C8FF", "#FF607B"],
  difficulty: ["#2475FF", "#37CFB1", "#FF9A36"],
  feedback: ["#2475FF", "#59B9FF", "#00AB72"],
  insights: ["#2870FF", "#57BBFF", "#FFB52E"],
  reports: ["#2167FF", "#4BC3FF", "#00B884"],
  keyword: ["#7650F5", "#BC7FFF", "#FF6A9E"],
  plan: ["#F2672E", "#FFB74D", "#2878FF"],
  article: ["#2870FF", "#6AC9FF", "#FF792F"],
  imageText: ["#ED437F", "#FFAA68", "#387BFF"],
  video: ["#ED3F75", "#FF9B57", "#8A56FA"],
  meeting: ["#8A4FF3", "#BD84FF", "#FF8B61"],
  ppt: ["#F15C35", "#FFB635", "#FF8F6B"],
  assets: ["#ED437F", "#FFAA68", "#387BFF"],
  publishing: ["#00A66E", "#39D6A7", "#2C86FF"],
  media: ["#00A66E", "#5FDFBA", "#FFB52E"],
  commercial: ["#00A685", "#48D7C3", "#FF8B43"],
  accounts: ["#00A775", "#46D7AC", "#3080FF"],
  platforms: ["#00A875", "#59D9B5", "#2C86FF"],
  site: ["#2475FF", "#3CCBEE", "#FFAC31"],
  brand: ["#2475FF", "#67C8FF", "#FF9E32"],
  cards: ["#3870F9", "#76BBFF", "#FFAA3A"],
  quota: ["#EB8900", "#FFC536", "#FF672B"],
  knowledge: ["#2876FA", "#31CBAE", "#FFAB36"],
  agent: ["#6D56F6", "#47B5FF", "#2CD5B0"],
  team: ["#2874FA", "#62C7FF", "#FF9B42"],
  settings: ["#5C63F5", "#55BEFF", "#FFAA36"],
  tasks: ["#2875FA", "#70C3FF", "#00AF7A"],
  services: ["#2875FA", "#61C5FF", "#FF9B42"],
  admin: ["#2475FF", "#55BEFF", "#FFAA36"],
  help: ["#1678F5", "#40C9D9", "#FFB52E"],
} as const satisfies Record<ModuleKey, readonly [string, string, string]>;

export function ModuleBadge({ module, size = "md", tone = "light", className, style, ...props }:
  Omit<HTMLAttributes<HTMLSpanElement>, "children"> & { module: ModuleKey; size?: "sm" | "md" | "lg"; tone?: "light" | "dark" }) {
  const palette = MODULE_APP_PALETTES[module];
  const colors = { "--app-primary": palette[0], "--app-secondary": palette[1], "--app-accent": palette[2], ...style } as CSSProperties;
  return <span className={cn("geo-module-badge", className)} data-module={module} data-module-badge={module} data-module-family={MODULE_DEFINITIONS[module].family}
    data-size={size} data-tone={tone} aria-hidden="true" style={colors} {...props}>
    <ModuleIcon module={module} className="geo-app-artwork" data-icon-variant="app" />
  </span>;
}
