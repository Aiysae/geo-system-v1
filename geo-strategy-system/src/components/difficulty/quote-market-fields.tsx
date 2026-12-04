"use client"
import { Fold } from "./workbench-chrome"
import type { Draft, Fact, Row } from "@/lib/difficulty/question-quote"
import { blankMarket, type MarketAssessment } from "@/lib/difficulty/quote-market"
const ctl = "geo-control dq-control mt-1"
export function QuoteMarketFields({
  row: r,
  draft,
  patch,
  facts,
  batches,
  review,
}: {
  row: Row
  draft: Draft
  patch: (v: Partial<Row>) => void
  facts: Fact[]
  batches: { id: string; label: string }[]
  review: boolean
}) {
  const m = r.market || blankMarket(),
    set = (v: Partial<typeof m>) => patch({ market: { ...m, ...v } }),
    own = facts.filter(
      (f) => f.owned && f.subjectBound && ["report", "case", "service", "boundary"].includes(f.kind),
    )
  return (
    <Fold title="同题竞争、增量成本与历史校准">
      <p className="text-xs">
        先选当前基线，再选此前最多 3 个独立批次。相邻至少 7
        天，模型、入口、地区、配额、原问不变。不能把行业利润或其他问题的排名当作加价理由。
      </p>
      <fieldset className="grid max-h-48 gap-1 overflow-y-auto rounded-md bg-slate-50 p-2">
        <legend className="text-xs font-semibold">本题竞争对照窗口</legend>
        {batches
          .filter((b) => b.id !== draft.baselineId)
          .map((b) => (
            <label key={b.id} className="text-xs">
              <input
                type="checkbox"
                checked={m.batchIds.includes(b.id)}
                disabled={!m.batchIds.includes(b.id) && m.batchIds.length >= 3}
                onChange={(e) =>
                  set({
                    batchIds: e.target.checked
                      ? [...m.batchIds, b.id]
                      : m.batchIds.filter((k) => k !== b.id),
                  })
                }
              />{" "}
              {b.label}
            </label>
          ))}
        {!batches.some((b) => b.id !== draft.baselineId) && (
          <span className="text-xs">没有其他可选批次；单窗不能证明强竞争。</span>
        )}
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        {(
          [
            ["inventoryRef", "同题可引用来源盘点依据"],
            ["costRef", "额外审校／外部净支出依据"],
          ] as const
        ).map(([k, l]) => (
          <label key={k} className="text-xs">
            {l}
            <select
              aria-label={l}
              className={ctl}
              value={m[k]}
              onChange={(e) => set({ [k]: e.target.value })}
            >
              <option value="">请选择（无额外计费可不填）</option>
              {own.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.title}
                </option>
              ))}
            </select>
          </label>
        ))}
        <label className="text-xs">
          凭据支持的增量审校工时
          <input
            className={ctl}
            value={m.reviewHours}
            type="number"
            min="0"
            max="120"
            step="0.5"
            onChange={(e) => set({ reviewHours: Number(e.target.value) })}
          />
        </label>
        <label className="text-xs">
          采用历史工时校准
          <select
            className={ctl}
            aria-label="采用历史工时校准"
            value={m.calibration}
            onChange={(e) => set({ calibration: e.target.value as typeof m.calibration })}
          >
            <option value="off">不采用</option>
            <option value="observe">仅复盘，不改价</option>
            <option value="apply" disabled={!review}>
              负责人：证据充分时用于本次新报价
            </option>
          </select>
        </label>
      </div>
      <p className="text-xs text-slate-600">
        已审盘点应列行业、原问、盘点日、本企业及对照头部可引来源条数；工作单应列行业、原问、“增量审校工时：X小时”／“外部净支出：X元”。费用金额仍填在本题原有的外部支出栏，不另加一次。校准只读本客户最近
        12 个报价版本中的独立已交付工单。
      </p>
    </Fold>
  )
}
export function MarketReadout({
  market: m,
  showCalibration,
}: {
  market: MarketAssessment
  showCalibration: boolean
}) {
  const c = m.calibration
  return (
    <div className="space-y-1 text-xs">
      <p>
        <strong>竞争与计费：</strong>
        {m.publicText}
      </p>
      {!!m.windows.length && (
        <p>
          窗口：{m.windows.map((w) => w.date).join("、")}；持续入列：{m.common.join("、") || "无"}。
        </p>
      )}
      <p>{m.background}</p>
      {showCalibration && (
        <p>
          <b>内部校准：</b>
          {c.n} 份独立工单；成本落在预计区间 {c.hit}/{c.n}，原目标达标 {c.met}/{c.n}。
          {c.ratio !== null
            ? "实际/预计工时中位比 " + c.ratio + "；成本对预计下限平均偏差 " + c.meanCostBias + "%。"
            : ""}
          {c.note}
        </p>
      )}
    </div>
  )
}
