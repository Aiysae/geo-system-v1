"use client"
import { Fold } from "./workbench-chrome"
import { quoteGeoPlan, type GeoRoute } from "@/lib/llm/quote-geo-tool"
import { localIntent } from "@/lib/difficulty/local-fit"
import { permitProfile } from "@/lib/difficulty/quote-gates"
import type { Draft, Fact, Row } from "@/lib/difficulty/question-quote"
import {
  emptyComparison,
  needsComparison,
  defaultPilot,
  emptyOnsite,
  emptyPermit,
  onSiteQuestion,
  regulated,
} from "@/lib/difficulty/quote-gates"
import type { ReactNode } from "react"
const ctl = "geo-control dq-control"
const grid = "grid gap-3 sm:grid-cols-2"
function Text({
  label,
  value,
  change,
  type = "text",
  hint,
}: {
  label: string
  value: string
  change: (v: string) => void
  type?: string
  hint?: string
}) {
  return (
    <label className="grid gap-1 text-xs text-slate-700">
      {label}
      <input
        className={ctl}
        type={type}
        value={value}
        onChange={(e) => change(e.target.value)}
        placeholder={hint}
      />
    </label>
  )
}
function Group({ title, children }: { title: string; children: ReactNode }) {
  return <Fold title={title}>{children}</Fold>
}
function Ref({
  label,
  v,
  facts,
  on,
}: {
  label: string
  v: string
  facts: Fact[]
  on: (v: string) => void
}) {
  return (
    <label className="grid gap-1 text-xs text-slate-700">
      {label}
      <select aria-label={label} className={ctl} value={v} onChange={(e) => on(e.target.value)}>
        <option value="">选择本客户已审核材料</option>
        {facts.map((f) => (
          <option key={f.id} value={f.id}>
            {f.title}
          </option>
        ))}
      </select>
    </label>
  )
}
export function PilotPlanFields({ draft, edit }: { draft: Draft; edit: (v: Draft) => void }) {
  const p = draft.pilot || { ...defaultPilot(), geoRoute: undefined as GeoRoute | undefined },
    set = (u: Partial<typeof p>) => edit({ ...draft, pilot: { ...p, ...u } })
  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-600">
        已有已审服务资料时可自动匹配。否则填可追溯的服务说明；只用于工作预算，不代替资质、样机核实或城市基线。
      </p>
      <div className={grid}>
        <Text
          label="企业服务依据"
          value={p.source}
          change={(source) => set({ source })}
          hint="公开服务页 https://… 或 工单:编号"
        />
        <Text
          label="本店能提供什么服务"
          value={p.service}
          change={(service) => set({ service })}
          hint="写出实际产品、地点和体验／试穿等服务"
        />
        <Text
          label="目标提问城市"
          value={p.city}
          change={(city) => set({ city })}
          hint="例如：杭州；不是公司注册地址"
        />
        <div className="dq-pilot-grid">
          <label className="grid gap-1 text-xs">
            计划搜索入口（不发起检测）
            <select
              className={ctl}
              aria-label="计划搜索入口（不发起检测）"
              value={p.geoRoute || "unconfirmed"}
              onChange={(e) => set({ geoRoute: e.target.value as GeoRoute })}
            >
              {(
                [
                  ["unconfirmed", "未核实实际入口"],
                  ["yuanbao_search", "元宝外部搜索"],
                  ["deepseek_search", "DeepSeek 外部搜索"],
                  ["hunyuan_native", "混元 TokenHub 原生"],
                  ["doubao_native", "豆包 Ark 原生（非默认外搜）"],
                  ["other", "其他／无城市回执"],
                ] as const
              ).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
            <span>{quoteGeoPlan(p.geoRoute, p.city).text}</span>
          </label>
          {(
            [
              ["models", "试点模型数", 7],
              ["quota", "每模型样本", 3],
              ["rounds", "试点复测轮数", 12],
            ] as const
          ).map(([k, l, max]) => (
            <label className="grid gap-1 text-xs text-slate-700" key={k}>
              {l}
              <select
                className={ctl}
                aria-label={l}
                value={p[k]}
                onChange={(e) => set({ [k]: Number(e.target.value) })}
              >
                {Array.from({ length: max }, (_, i) => (
                  <option key={i + 1}>{i + 1}</option>
                ))}
              </select>
            </label>
          ))}
        </div>
      </div>
    </div>
  )
}
export function RowSalesFields({
  row: r,
  draft,
  industry,
  facts,
  canReview,
  patch,
}: {
  row: Row
  draft: Draft
  industry: string
  facts: Fact[]
  canReview: boolean
  patch: (p: Partial<Row>) => void
}) {
  const cmp = r.comparison || emptyComparison(),
    setCmp = (u: Partial<typeof cmp>) => patch({ comparison: { ...cmp, ...u } })
  const x = r.onsite || emptyOnsite(),
    p = r.permit || emptyPermit(),
    own = facts.filter((f) => f.owned),
    setX = (u: Partial<typeof x>) => patch({ onsite: { ...x, ...u } }),
    setP = (u: Partial<typeof p>) => patch({ permit: { ...p, ...u } })
  return (
    <>
      <Group title="本题售前工作与资料（可选覆盖共用设定）">
        <div className={grid}>
          <Text
            label="本题专用服务来源"
            value={r.pilotBasis?.source || ""}
            change={(source) => patch({ pilotBasis: { source, service: r.pilotBasis?.service || "" } })}
          />
          <Text
            label="本题专用服务说明"
            value={r.pilotBasis?.service || ""}
            change={(service) => patch({ pilotBasis: { service, source: r.pilotBasis?.source || "" } })}
          />
          <label className="grid gap-1 text-xs">
            额外场景核验工时（空：采用本题工作模板）
            <input
              className={ctl}
              type="number"
              min={0}
              max={120}
              value={r.pilotExtraHours ?? ""}
              onChange={(e) =>
                patch({ pilotExtraHours: e.target.value === "" ? undefined : Number(e.target.value) })
              }
            />
          </label>
        </div>
        {r.pilotBasis && (
          <button
            type="button"
            className="text-xs text-blue-700 underline"
            onClick={() => patch({ pilotBasis: undefined })}
          >
            恢复使用共用服务来源
          </button>
        )}
      </Group>
      {onSiteQuestion(r.question) && (
        <Group title="正式门槛 · 门店履约和城市">
          <p className="text-xs">
            请按审核材料填原文。售前来源不替代现场服务确认，搜索城市凭据由服务端读取，不能手勾。
          </p>
          <div className={grid}>
            <p className="text-xs sm:col-span-2">
              原问意图：{localIntent(r.question).label}。便利偏好不等于必须就近。
            </p>
            {localIntent(r.question).distance && (
              <>
                <Text
                  label="路程起点／地标"
                  value={r.onsite?.origin || ""}
                  change={(origin) => patch({ onsite: { ...x, origin } })}
                />
                <Ref
                  label="起点到本店路程依据"
                  v={r.onsite?.reachRef || ""}
                  facts={own}
                  on={(reachRef) => patch({ onsite: { ...x, reachRef } })}
                />
              </>
            )}
            <Text
              label="本题目标城市（留空沿用共用）"
              value={x.city}
              hint={draft.pilot?.city}
              change={(city) => setX({ city })}
            />
            <Text label="实际服务地点／门店" value={x.site} change={(site) => setX({ site })} />
            <Ref label="门店地点依据" v={x.siteRef} facts={own} on={(siteRef) => setX({ siteRef })} />
            <Text
              label="具体可交付项目／样机型号或尺码"
              value={x.offering}
              change={(offering) => setX({ offering })}
            />
            <Text
              label="可接待时段或预约条件"
              value={x.reception}
              change={(reception) => setX({ reception })}
            />
            <Ref
              label="项目、样机及接待条件依据"
              v={x.serviceRef}
              facts={own}
              on={(serviceRef) => setX({ serviceRef })}
            />
          </div>
        </Group>
      )}
      {needsComparison(r) && (
        <Group title="正式门槛 · 现实实力与 AI 可见度分开核">
          <p className="text-xs">
            填写同一期间、地区、赛道、客群和一个可核实的硬指标。此处仅比较列出的对象，不填写“行业第四”一类推测。
          </p>
          <div className={grid}>
            {(
              [
                ["region", "比较地区"],
                ["segment", "同一赛道"],
                ["audience", "同类客群"],
                ["period", "统计期间"],
                ["metric", "硬指标名称"],
                ["unit", "指标单位"],
              ] as const
            ).map(([k, label]) => (
              <Text key={k} label={label} value={cmp[k]} change={(v) => setCmp({ [k]: v })} />
            ))}
            <label className="text-xs">
              <input
                type="checkbox"
                checked={cmp.lowerBetter}
                onChange={(e) => setCmp({ lowerBetter: e.target.checked })}
              />{" "}
              指标数值越低越好（默认越高越好）
            </label>
            <Text
              label="本企业指标实数"
              type="number"
              value={cmp.ours === null ? "" : String(cmp.ours)}
              change={(v) => setCmp({ ours: v === "" ? null : Number(v) })}
            />
            <Ref label="企业指标依据" v={cmp.ourRef} facts={own} on={(ourRef) => setCmp({ ourRef })} />
          </div>
          {cmp.peers.map((p, i) => {
            const patchPeer = (u: Partial<typeof p>) =>
              setCmp({ peers: cmp.peers.map((a, j) => (i === j ? { ...a, ...u } : a)) })
            return (
              <div key={i} className="mt-2 grid gap-2 rounded-md bg-slate-50 p-2 sm:grid-cols-3">
                <Text
                  label={"同业 " + (i + 1) + " 名称"}
                  value={p.name}
                  change={(name) => patchPeer({ name })}
                />
                <Text
                  type="number"
                  label={"同业 " + (i + 1) + " 实数"}
                  value={p.value === null ? "" : String(p.value)}
                  change={(v) => patchPeer({ value: v === "" ? null : Number(v) })}
                />
                <Ref
                  label={"同业 " + (i + 1) + " 依据"}
                  v={p.ref}
                  facts={facts.filter((f) => f.kind === "competitor")}
                  on={(ref) => patchPeer({ ref })}
                />
                {cmp.peers.length > 3 && (
                  <button
                    type="button"
                    className="text-xs underline"
                    onClick={() => setCmp({ peers: cmp.peers.filter((_, j) => j !== i) })}
                  >
                    移除此对照
                  </button>
                )}
              </div>
            )
          })}
          {cmp.peers.length < 12 && (
            <button
              type="button"
              className="mt-1 text-xs text-blue-700 underline"
              onClick={() => setCmp({ peers: [...cmp.peers, { name: "", value: null, ref: "" }] })}
            >
              再加一个同业
            </button>
          )}
        </Group>
      )}
      {(r.sensitive ||
        regulated(
          industry,
          [r.question, p.service, r.pilotBasis?.service || draft.pilot?.service].join(" "),
        )) && (
        <Group title="正式门槛 · 敏感业务专项核验">
          <p className="text-xs">
            本题核对：{permitProfile(industry, r.question + " " + p.service).name}
            。使用上方的企业准入依据选择专项许可；再核对实际门店/项目及传播凭证。仅有营业执照、未知资质或过期材料都不报推广试点价。
          </p>
          <fieldset disabled={!canReview} className={grid}>
            {(
              [
                ["holder", "证载经营主体"],
                ["site", "证载门店／适用区域"],
                ["service", "证载服务或产品"],
                ["audience", "核准受众"],
                ["channel", "核准传播渠道"],
                ["until", "许可及传播授权共同有效至"],
              ] as const
            ).map(([k, label]) => (
              <Text
                key={k}
                label={label}
                type={k === "until" ? "date" : "text"}
                value={p[k]}
                change={(v) => setP({ [k]: v })}
              />
            ))}
            <Ref
              label="传播与渠道授权依据"
              v={p.channelRef}
              facts={own.filter((f) => f.official && ["credential", "boundary"].includes(f.kind))}
              on={(channelRef) => setP({ channelRef })}
            />
          </fieldset>
          {!canReview && <p className="text-xs text-amber-800">由本客户的合规负责人复核后再出价。</p>}
        </Group>
      )}
    </>
  )
}
