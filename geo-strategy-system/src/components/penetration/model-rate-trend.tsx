"use client"

import {
  ComposedChart,
  Bar,
  Line,
  XAxis,
  YAxis,
  Cell,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  LabelList,
} from "recharts"
import { MODEL_BRANDS } from "@/lib/model-identity"
import { MODEL_LABELS } from "@/lib/model-labels"
import type { ModelKey, PerModelRate } from "@/types"

interface Props {
  perModelRate: PerModelRate[]
  overallRate: number
  compact?: boolean
}

const COLORS = ["#1677FF", "#13C2C2", "#2F54EB", "#6C5CE7", "#16C79A", "#FF5B6E"]

const shortNames: Record<ModelKey, string> = { doubao: "豆包", deepseek: "DeepSeek", qwen: "千问", kimi: "Kimi", ernie: "文心", hunyuan: "元宝", zhipu: "智谱" }

function ModelTick({ x = 0, y = 0, payload }: { x?: number; y?: number; payload?: { value: ModelKey } }) {
  const key = payload?.value
  if (!key || !MODEL_BRANDS[key]) return null
  return <g transform={`translate(${x},${y})`}>
    <title>{MODEL_LABELS[key]}</title>
    <image href={MODEL_BRANDS[key].logo} x={-10} y={2} width={20} height={20} />
    <text y={36} textAnchor="middle" fontSize={11} fill="#334155">{shortNames[key]}</text>
  </g>
}

export default function ModelRateTrend({ perModelRate, overallRate, compact = false }: Props) {
  const validRates = perModelRate.filter(item => item.total > 0)

  if (validRates.length === 0) {
    return <div className="text-sm text-slate-400 py-8 text-center">暂无数据</div>
  }

  const data = validRates.map((r, i) => ({
    model: r.model,
    rate: Math.round(r.rate * 1000) / 10,
    mentions: r.mentions,
    total: r.total,
    avg: Math.round(overallRate * 1000) / 10,
    color: COLORS[i % COLORS.length],
  }))

  return (
    <div className={compact ? "h-full min-h-[300px] w-full" : "h-64 min-h-[256px] w-full"}>
      <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 520, height: 300 }}>
        <ComposedChart data={data} margin={{ top: 24, right: compact ? 12 : 24, left: compact ? -8 : 0, bottom: 8 }}>
          <defs>
            {COLORS.map((c, i) => (
              <linearGradient key={i} id={`barGrad${i}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={c} stopOpacity={0.95} />
                <stop offset="100%" stopColor={c} stopOpacity={0.55} />
              </linearGradient>
            ))}
            <linearGradient id="avgLine" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#f59e0b" />
              <stop offset="100%" stopColor="#fbbf24" />
            </linearGradient>
          </defs>

          <CartesianGrid strokeDasharray="3 6" stroke="#e2e8f0" vertical={false} />
          <XAxis
            dataKey="model"
            tick={<ModelTick />}
            interval={0}
            height={45}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            tick={{ fontSize: 11, fill: "#94a3b8" }}
            axisLine={false}
            tickLine={false}
            unit="%"
            domain={[0, (dataMax: number) => Math.max(20, Math.ceil(dataMax / 10) * 10 + 10)]}
          />
          <Tooltip
            labelFormatter={key => MODEL_LABELS[key as ModelKey] || String(key)}
            cursor={{ fill: "rgba(22,119,255,0.06)" }}
            contentStyle={{
              border: "1px solid #e2e8f0",
              borderRadius: 10,
              fontSize: 12,
              padding: "8px 12px",
              boxShadow: "0 8px 24px -8px rgba(22,119,255,0.22)",
            }}
            formatter={(value, name, item) => {
              const payload = (item as { payload?: { mentions?: number; total?: number } } | undefined)?.payload
              if (name === "提及率") {
                return [
                  `${value}%  (${payload?.mentions ?? 0}/${payload?.total ?? 0})`,
                  "我方提及率",
                ]
              }
              return [`${value}%`, "整体均值"]
            }}
          />
          <Bar dataKey="rate" name="提及率" radius={[8, 8, 0, 0]} barSize={compact ? 32 : 42}>
            {data.map((d, i) => (
              <Cell key={i} fill={`url(#barGrad${i % COLORS.length})`} />
            ))}
            <LabelList
              dataKey="rate"
              position="top"
              formatter={(v) => `${v ?? 0}%`}
              fill="#0f172a"
              fontSize={11}
              fontWeight={600}
            />
          </Bar>
          <Line
            dataKey="avg"
            name="整体均值"
            stroke="url(#avgLine)"
            strokeWidth={2.5}
            strokeDasharray="4 4"
            dot={{ fill: "#f59e0b", r: 3 }}
            activeDot={{ r: 5 }}
            isAnimationActive
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  )
}
