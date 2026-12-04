import { ArrowRight, Compass, FileClock } from "lucide-react"
import type { Client, DifficultyAssessmentResult } from "@/types"
import { priceRange } from "@/lib/difficulty/quote-presentation"

type Props = { result: DifficultyAssessmentResult; title: string; sample?: boolean; showEstimate?: boolean }
export function ReportDecision({ result: r, title, sample = false, showEstimate = true }: Props) {
  const score = Number.isFinite(r.totalScore) ? Math.min(100, Math.max(0, r.totalScore)) : null
  const c = r.costEstimate,
    m = c && "milestones" in c ? c.milestones.find((v) => v.key === "stableMention") : undefined
  const cost = m?.cumulativeCost || (c && "stabilization90Days" in c ? c.stabilization90Days : undefined)
  const suggestion =
    r.suggestions?.find((s) => s.trim())?.trim() || "先选定要做的疑问句，再核定逐题目标与预算。"
  const first = suggestion.match(/^.{1,130}?[。！？；]/u)?.[0] || suggestion
  return (
    <article className="df-report" aria-label="测评结论">
      <header>
        <h2>{title}</h2>
        {sample && <span className="df-sample">示例 · 非本客户结果</span>}
      </header>
      <div className="df-report-core">
        <div className="df-scale">
          <div>
            <h3>执行难度：{r.level}</h3>
            {score !== null && <span>{score} / 100</span>}
          </div>
          {score !== null && (
            <>
              <div
                className="df-scale-track"
                role="img"
                aria-label={"难度评分 " + score + " 分，满分 100；不是成功率"}
              >
                <i style={{ left: score + "%" }} />
              </div>
              <div className="df-scale-labels" aria-hidden="true">
                <span>容易</span>
                <span>中等</span>
                <span>困难</span>
                <span>超难</span>
              </div>
            </>
          )}
        </div>
        <dl>
          <div>
            <dt>预计稳定提及</dt>
            <dd>{r.stableMentionPeriod || "待核定"}</dd>
          </div>
          {showEstimate && cost && (
            <div>
              <dt>{m ? "稳定提及阶段投入" : "90 天投入"} · 预估</dt>
              <dd>{priceRange(cost.min, cost.max)}</dd>
            </div>
          )}
        </dl>
      </div>
      <div className="df-report-next">
        <Compass size={18} />
        <div>
          <b>建议先做</b>
          <p>{first.length > 145 ? first.slice(0, 142) + "…" : first}</p>
          {first !== suggestion || first.length > 145 ? (
            <details>
              <summary>展开完整建议</summary>
              <p>{suggestion}</p>
            </details>
          ) : null}
        </div>
      </div>
      <small>
        {showEstimate ? "周期和投入是评估参考，不是逐题执行报价。" : "预计周期是参考，不是排名承诺。"}
      </small>
    </article>
  )
}
export function CustomerResults({ client }: { client: Client }) {
  const entries = (client.difficultyAssessments || []).filter((v) => v.result)
  const first = entries[0]
  const title = (mode: string | undefined) =>
    mode !== "brand"
      ? "行业测评结论"
      : client.subjectType === "person"
        ? "个人 IP 测评结论"
        : "品牌测评结论"
  return (
    <section className="dq-workspace df-customer" aria-label="客户测评摘要">
      <header className="df-customer-head">
        <div>
          <h1>项目测评</h1>
          <p>{client.ourBrand || client.name}</p>
        </div>
        <FileClock size={25} />
      </header>
      {first ? (
        <>
          <ReportDecision
            showEstimate={false}
            result={first.result}
            title={title(first.mode || first.result.mode)}
          />
          {entries.length > 1 && (
            <details className="df-past">
              <summary>查看以往结论 · {entries.length - 1} 份</summary>
              {entries.slice(1).map((e) => (
                <details key={e.id}>
                  <summary>
                    {(e.createdAt || "").slice(0, 10)} · {title(e.mode || e.result.mode)}
                  </summary>
                  <ReportDecision
                    showEstimate={false}
                    title={title(e.mode || e.result.mode)}
                    result={e.result}
                  />
                </details>
              ))}
            </details>
          )}
        </>
      ) : (
        <div className="df-zero">
          <FolderIcon />
          <h2>还没有已保存的测评结论</h2>
          <p>服务团队完成评估后，会在这里显示结论。</p>
        </div>
      )}
      <p className="df-account-note">
        <ArrowRight size={15} />
        逐题目标和价格，以服务团队交付的客户简报为准。
      </p>
    </section>
  )
}
function FolderIcon() {
  return <FileClock size={32} aria-hidden="true" />
}
