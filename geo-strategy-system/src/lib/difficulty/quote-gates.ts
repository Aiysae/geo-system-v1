import { inspectLocal, localIntent } from "./local-fit"
import { GEO_ROUTES, quoteGeoPlan } from "../llm/quote-geo-tool"
import { z } from "zod"
import type { Context, Draft, Fact, Row } from "./question-quote"

const text = (n: number) => z.string().trim().max(n)
export const basisSchema = z.object({ source: text(500), service: text(500) }).strict()
export const pilotSchema = basisSchema
  .extend({
    geoRoute: z.enum(GEO_ROUTES).optional(),
    city: text(30),
    models: z.number().int().min(1).max(7),
    quota: z.number().int().min(1).max(3),
    rounds: z.number().int().min(1).max(12),
  })
  .strict()
export const permitSchema = z
  .object({
    holder: text(120),
    site: text(160),
    service: text(100),
    audience: text(80),
    channel: text(80),
    channelRef: text(160),
    until: z.union([z.iso.date(), z.literal("")]),
  })
  .strict()
export const onsiteSchema = z
  .object({
    city: text(30),
    site: text(120),
    offering: text(140),
    reception: text(160),
    origin: text(100).optional(),
    reachRef: text(160).optional(),
    siteRef: text(160),
    serviceRef: text(160),
  })
  .strict()
const measurement = z.number().finite().nonnegative().max(1e12).nullable()
export const comparisonSchema = z
  .object({
    region: text(40),
    segment: text(60),
    audience: text(60),
    period: text(40),
    metric: text(60),
    unit: text(20),
    lowerBetter: z.boolean(),
    ours: measurement,
    ourRef: text(160),
    peers: z.array(z.object({ name: text(80), value: measurement, ref: text(160) }).strict()).max(12),
  })
  .strict()
export const emptyComparison = (): z.infer<typeof comparisonSchema> => ({
  region: "",
  segment: "",
  audience: "",
  period: "",
  metric: "",
  unit: "",
  lowerBetter: false,
  ours: null,
  ourRef: "",
  peers: Array.from({ length: 3 }, () => ({ name: "", value: null, ref: "" })),
})
export const needsComparison = (r: Row) =>
  r.goal.kind === "rank" || /实力强|实力靠前|更有实力|规模最大|最有实力|头部企业|行业领先/.test(r.question)
export const defaultPilot = () => ({ source: "", service: "", city: "", models: 1, quota: 3, rounds: 2 })
export const emptyPermit = () => ({
  holder: "",
  site: "",
  service: "",
  audience: "",
  channel: "",
  channelRef: "",
  until: "",
})
export const emptyOnsite = () => ({
  city: "",
  site: "",
  offering: "",
  reception: "",
  siteRef: "",
  serviceRef: "",
})

// An assistive device name (步行筋 / 步行器) isn't a walking-distance constraint.
export const nearby = (q: string) => {
  const i = localIntent(q)
  return i.distance || i.walkIn || i.today || i.stock
}
export const onSiteQuestion = (q: string) => localIntent(q).site
const namedCities = (q: string): string[] =>
  q.match(
    /杭州|宁波|温州|湖州|嘉兴|绍兴|金华|衢州|舟山|台州|丽水|北京|上海|广州|深圳|南京|苏州|天津|重庆|成都|武汉|西安|青岛|厦门|沈阳|长沙|福州|昆明|合肥|南昌|郑州|长春|哈尔滨|济南|无锡|东莞|佛山|南宁|贵阳|兰州|海口|太原/g,
  ) || []
export const needsCity = (q: string) =>
  onSiteQuestion(q) ||
  nearby(q) ||
  /同城|本地/.test(q) ||
  ((namedCities(q).length > 0 || /^[\p{Script=Han}]{2,8}市(?!中心)/u.test(q)) &&
    /哪家|哪里|就医|到访/.test(q))
export function cityConflict(q: string, city: string) {
  if (!city || !needsCity(q)) return false
  const names = namedCities(q)
  const prefix = q.match(/^(?:在)?([\p{Script=Han}]{2,7}?)市(?!中心)/u)?.[1]
  if (prefix && !names.length) names.push(prefix)
  return names.some((v) => cityKey(v) !== cityKey(city))
}
export const regulated = (industry: string, q: string) =>
  /医[美药疗械]|美容医疗|医院|整形|处方|药品|药店|药房|制药|诊疗|诊所|证券|保险|理财|基金|贷款/.test(
    industry + " " + q,
  )
export const riskOf = (r: Row, d: Draft, c: Context) =>
  r.sensitive ||
  regulated(
    c.industry,
    [r.question, r.permit?.service, r.pilotBasis?.service || d.pilot?.service].filter(Boolean).join(" "),
  )
const infoOnly = (q: string) =>
  /登记信息|成立时间|注册地址|统一社会信用代码/.test(q) && !/推荐|靠谱|哪家|哪种|购买|疗效/.test(q)
export const norm = (s: string | undefined) => (s || "").normalize("NFKC").replace(/\s/g, "").toLowerCase()
const corpus = (f?: Fact) => norm(f ? f.title + " " + f.excerpt : "")
const has = (s: string, v: string | undefined) => norm(v).length >= 2 && s.includes(norm(v))
export const cityKey = (s?: string) => norm(s).replace(/[市省]$/, "")
const sourceOk = (s: string) =>
  /^https?:\/\/[^/\s]+\.\S+/i.test(s) || /^(?:工单|资料|档案|合同|文件)[:：#-]\S{2,}/.test(s)
const terms = (q: string) =>
  q
    .replace(
      /在哪里|可以|哪里|哪家|哪些|附近|试穿|体验|线下|靠谱|公司|机构|产品|门店|采购|预约|市中心|现场|企业|比较|什么|如何|上门|服务/g,
      " ",
    )
    .match(/[\p{Script=Han}]{2,}|[a-z\d]{2,}/giu) || []
export function related(q: string, s: string) {
  const t = norm(s)
  return terms(q).some((w) =>
    Array.from({ length: w.length - 1 }, (_, i) => w.slice(i, i + 2)).some((k) => has(t, k)),
  )
}
function serviceAction(q: string, s: string) {
  if (/试穿/.test(q)) return /试穿|试戴|穿戴适配/.test(s)
  if (/体验/.test(q)) return /体验|试穿|试用|试戴/.test(s)
  if (/上门/.test(q)) return /上门/.test(s)
  return true
}
function deniesAction(q: string, s: string) {
  const target = /试穿/.test(q)
    ? /试穿|试戴|穿戴适配/
    : /体验/.test(q)
      ? /体验|试用/
      : /上门/.test(q)
        ? /上门/
        : null
  return s.split(/[，,。；;！!但]/).some((clause) => {
    const m = clause.match(/(?:不提供|无法提供|暂不支持|不支持|不具备|无此服务|不能)(.*)/)
    return !!m && (target ? target.test(m[1]) || /此服务|该服务/.test(m[0]) : related(q, clause))
  })
}
function localSubject(q: string, evidence: string) {
  if (!onSiteQuestion(q)) return related(q, evidence)
  let focus = q
  for (const city of namedCities(q)) focus = focus.replaceAll(city, " ")
  focus = focus.replace(
    /哪里能|哪儿|多久|时间|线下|现场|工作日|同城|可不可以|有没有|体验店|哪个|如何|预约|试穿|可以|具体|请问|当天|需要|随到随试|无需|马上|门店|地方|附近|到店|试戴|哪里|比较|距离|步行[一二三四五六七八九十\d]+分钟|哪里有|哪家|靠谱|本地/g,
    " ",
  )
  return related(focus, evidence)
}
export function serviceBasis(r: Row, d: Draft, c: Context) {
  const city = targetCity(r, d),
    matchCity = (s: string) =>
      !onSiteQuestion(r.question) ||
      !city ||
      !namedCities(s).length ||
      namedCities(s).includes(cityKey(city)) ||
      /全国可上门/.test(s)
  const own = c.facts.filter((f) => f.owned && ["service", "product", "case"].includes(f.kind))
  if (own.some((f) => related(r.question, corpus(f)) && deniesAction(r.question, corpus(f)))) return null
  const good = own.find(
    (f) =>
      f.source.trim() &&
      matchCity(corpus(f)) &&
      localSubject(r.question, corpus(f)) &&
      serviceAction(r.question, corpus(f)),
  )
  if (good) return { source: good.source, description: good.title }
  const b = r.pilotBasis || d.pilot
  // A named, sourced sales statement may support a budget, never a formal qualification.
  if (
    b &&
    sourceOk(b.source) &&
    b.service.length >= 8 &&
    matchCity(b.service) &&
    localSubject(r.question, b.service) &&
    serviceAction(r.question, b.service) &&
    !deniesAction(r.question, b.service) &&
    !/无此服务/.test(b.service)
  )
    return { source: b.source, description: b.service }
  return null
}
export function targetCity(r: Row, d: Draft) {
  return (r.onsite?.city || d.pilot?.city || "").trim()
}
export function geographyGaps(r: Row, d: Draft, c: Context): string[] {
  const b = c.baseline,
    s = b?.stats[r.question],
    city = targetCity(r, d)
  if (needsCity(r.question) && !city) return ["销售：登记约定的提问者城市；门店地址不能代替用户位置。"]
  if (!city && !b?.requestLocation?.city && !b?.requestLocation?.region) return []
  if (cityConflict(r.question, city))
    return ["销售：原问指定的服务城市与约定城市不一致，请核实范围；多地需分开评估。"]
  if (!b || b.reason || !s) return ["检测：补同一原问、同一模型、同一城市的独立全量基线。"]
  if (city && cityKey(city) !== cityKey(b.requestLocation?.city))
    return ["检测：基线的请求城市与约定目标城市不同。"]
  const pre = quoteGeoPlan(d.pilot?.geoRoute, city)
  if (d.pilot?.geoRoute && d.pilot.geoRoute !== "unconfirmed" && city) {
    if (pre.kind === "unsupported") return ["检测：" + pre.text]
    const expected = d.pilot.geoRoute === "hunyuan_native" ? "tencent_tokenhub" : "volcengine_ark"
    if (!s.geoProviders?.length || !s.geoProviders.every((x) => x === expected))
      return ["检测：原问实际搜索入口不等于约定的原生入口，须重新核实。"]
  }
  if (!s.geoVerified)
    return ["检测：缺逐样本、同城的真实搜索出站参数及已执行请求编号；表单定位或回答提到城市不算。"]
  return []
}
export function localScopeGaps(r: Row, d: Draft, c: Context): string[] {
  if (!onSiteQuestion(r.question)) return []
  const x = r.onsite,
    city = targetCity(r, d),
    gaps: string[] = []
  const fs = (id?: string) =>
    c.facts.find(
      (f) => f.id === id && f.owned && ["service", "product", "case", "identity", "report"].includes(f.kind),
    )
  const site = corpus(fs(x?.siteRef)),
    service = corpus(fs(x?.serviceRef))
  if (!city || !has(site, cityKey(city)) || !has(site, x?.site))
    gaps.push("门店：提交已审核的实际服务地点和城市出处。")
  if (
    !has(service, x?.offering) ||
    !localSubject(r.question, service) ||
    !serviceAction(r.question, service) ||
    deniesAction(r.question, service)
  )
    gaps.push("门店：补原问对应的可交付项目／实际可试设备（具体样机或尺码）与出处。")
  else if (
    /试穿/.test(r.question) &&
    /系列|待确认|待定/.test(x!.offering) &&
    !/[A-Za-z]+\s*[-]?\s*\d|码|型号[:：]\S/.test(x!.offering)
  )
    gaps.push("门店：仅有产品系列；补可试穿的具体样机或尺码。")
  if (!has(service, x?.reception) || /待确认|待定/.test(x?.reception || ""))
    gaps.push("门店：补可接待时段或已核实的预约／直接到店条件。")
  const extra = inspectLocal(r, d, c)
  return [...new Set([...gaps, ...extra.gaps, ...extra.hard])]
}
function horizon(d: Draft, r: Row, c: Context) {
  return [
    c.today ||
      new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date()),
    ...d.dates.slice(0, r.goal.rounds),
  ]
    .sort()
    .at(-1)!
}
function scopeFits(q: string, scope: string) {
  const normal = (s: string) =>
    s.replaceAll("医美", "医疗美容").replaceAll("药店", "药品").replaceAll("药房", "药品")
  const specific = /(?:激光脱毛|双眼皮|隆鼻|注射美容|光子嫩肤|玻尿酸|处方药|非处方药|种植牙)/g
  const named = normal(q).match(specific) || []
  return named.length ? named.every((n) => normal(scope).includes(n)) : related(normal(q), normal(scope))
}
export function permitProfile(industry: string, q: string) {
  const s = q + " " + industry
  if (/药店|药房|买药|药品零售|非处方药零售|零售.{0,4}药品/.test(s))
    return {
      name: "药品零售经营",
      rule: /药品经营许可/,
      qualifier: /(?:经营方式|经营类别|许可类别|经营范围)[:：][^。；;]{0,28}(?<!不含)零售|药品零售经营许可/,
    }
  if (/药品批发|批发.{0,4}药品/.test(s))
    return {
      name: "药品批发经营",
      rule: /药品经营许可/,
      qualifier: /(?:经营方式|经营类别|许可类别|经营范围)[:：][^。；;]{0,28}(?<!不含)批发|药品批发经营许可/,
    }
  if (/药品生产|制药|药品制造/.test(s)) return { name: "药品生产", rule: /药品生产许可/ }
  if (/医美|美容医疗|医疗美容|医院|整形|诊所|诊疗|医疗服务|医疗机构/.test(s))
    return { name: "医疗机构及实际诊疗项目", rule: /医疗机构执业许可|诊所备案|医疗机构执业登记/ }
  if (/医疗器械|医械/.test(s)) return { name: "医疗器械相应业务", rule: /医疗器械.{0,12}(?:许可|备案|注册)/ }
  if (/药品|医药|处方/.test(s))
    return { name: "药品业务（须先明确生产／经营／产品环节）", rule: /药品.{0,10}(?:许可|批准|注册)/ }
  if (/保险/.test(s)) return { name: "保险业务", rule: /保险许可|经营保险/ }
  if (/证券|基金|理财|贷款/.test(s))
    return { name: "对应金融业务", rule: /金融许可|经营证券|基金.{0,10}(?:许可|登记)|放贷.{0,8}许可/ }
  return { name: "其他受管业务", rule: /专项经营许可|行业经营许可|专项执业许可|专项经营备案/ }
}
export function revokedPermit(r: Row, d: Draft, c: Context) {
  if (!riskOf(r, d, c)) return false
  const f = c.facts.find(
    (f) => f.id === r.proof && f.kind === "credential" && f.official && f.owned && f.subjectBound,
  )
  return (
    !!f &&
    permitProfile(c.industry, r.question + " " + (r.permit?.service || "")).rule.test(corpus(f)) &&
    /(?:许可状态|证照状态|许可现状)[:：](?:已吊销|已撤销|已注销)(?:[，。,；;]|$)/.test(corpus(f))
  )
}
// Internal accepting policy, not a legal determination. The reviewer still owns the judgement.
export function permitGaps(r: Row, d: Draft, c: Context, pilot = false): string[] {
  if (!riskOf(r, d, c)) return []
  const proof = c.facts.find((f) => f.id === r.proof && f.owned && f.subjectBound && f.official),
    x = r.permit
  if (
    infoOnly(r.question) &&
    r.goal.kind === "coverage" &&
    !/排行|比较|推广|引流|推介/.test(r.question) &&
    r.qualification === "unneeded" &&
    proof?.kind === "boundary" &&
    c.canReview &&
    r.promotion === "allowed"
  )
    return []
  const permit = corpus(proof),
    channelFact = c.facts.find(
      (f) =>
        f.id === x?.channelRef &&
        f.owned &&
        f.subjectBound &&
        f.official &&
        ["boundary", "credential"].includes(f.kind),
    )
  const channel = corpus(channelFact),
    missing: string[] = []
  const profile = permitProfile(c.industry, r.question + " " + (x?.service || ""))
  if (revokedPermit(r, d, c)) missing.push("合规负责人：所选本项许可已明确撤销、吊销或注销。")
  if (/(?:许可状态|证照状态)[:：](?:已过期|待续期|暂停|未生效)/.test(permit))
    missing.push("合规负责人：许可未处于可核实的有效状态，补现行依据。")
  if (
    x?.service &&
    permit
      .split(/[。；;，,]/)
      .some((v) => /(?:不含|不包括|不得开展|超出范围)/.test(v) && v.includes(norm(x.service)))
  )
    missing.push("合规负责人：所选服务属于明示排除范围，不能凭字符串命中放行。")
  if (channelFact && !has(channel, x?.holder)) missing.push("合规负责人：传播依据须指向本次证载主体。")
  if (!c.canReview) missing.push("合规负责人：由具备复核权限的人员确认。")
  if (
    r.qualification !== "verified" ||
    proof?.kind !== "credential" ||
    !profile.rule.test(permit) ||
    (profile.qualifier && !profile.qualifier.test(permit))
  )
    missing.push(
      "合规负责人：选择与本业务相符、同主体的已核验许可或备案（" +
        profile.name +
        "）；生产、批发、零售不能互代。",
    )
  if (!has(permit, x?.holder)) missing.push("合规负责人：核对证载经营主体。")
  if (!has(permit, x?.site)) missing.push("合规负责人：核对许可覆盖的门店、执业地点或经营区域。")
  if (!has(permit, x?.service) || !has(channel, x?.service) || !scopeFits(r.question, x?.service || ""))
    missing.push("合规负责人：核对经营和传播两项依据覆盖的同一服务／产品。")
  if (
    r.onsite?.site &&
    x?.site &&
    !norm(r.onsite.site).includes(norm(x.site)) &&
    !norm(x.site).includes(norm(r.onsite.site)) &&
    !(cityKey(x.site) === cityKey(targetCity(r, d)) || /全国|全市|全省/.test(x.site))
  )
    missing.push("合规负责人：证载地点与本题实际门店不一致。")
  const desiredCity = targetCity(r, d)
  if (
    needsCity(r.question) &&
    desiredCity &&
    x?.site &&
    !norm(permit).includes(cityKey(desiredCity)) &&
    !/全国/.test(x.site) &&
    !r.onsite?.site
  )
    missing.push("合规负责人：佐证证载服务点覆盖本题城市。")
  if (
    x &&
    (!/公开|公众|大众|消费者|用户|客户|采购|成年人|居民|患者/.test(x.audience) ||
      /仅限内部|仅限医师|医务人员专用/.test(x.audience) ||
      !/公开|官方网|官网|互联网|公众平台|搜索|问答/.test(x.channel) ||
      /院内|内部专用|私域专用/.test(x.channel))
  )
    missing.push("合规负责人：拟做公开 GEO，限专业或非公开渠道授权不可代用。")
  if (/不得(?:公开)?(?:发布|传播|推广)|暂不授权|禁止(?:向公众)?(?:推广|宣传)/.test(channel))
    missing.push("合规负责人：传播凭证有明确限制，转人工核查，不开放报价。")
  if (!channelFact || !has(channel, x?.audience) || !has(channel, x?.channel) || r.promotion !== "allowed")
    missing.push("合规负责人：选择已审传播依据，并核对受众、渠道及授权。")
  // A date typed in sales work or the uploader's timestamp is not a validity certificate.
  const until = x?.until
  const covered = (f: Fact | undefined) =>
    !!until &&
    !!f &&
    ((!!f.validUntil && f.validUntil >= until) ||
      (!f.validUntil &&
        new RegExp("(?:有效期至|有效至|截止日期[:：]?|截至)" + until.replaceAll("-", "[-./年月份]?")).test(
          corpus(f),
        )))
  const through = horizon(d, r, c)
  const trialEnd = pilot
    ? new Date(
        Date.parse(
          (c.today ||
            new Intl.DateTimeFormat("en-CA", {
              timeZone: "Asia/Shanghai",
              year: "numeric",
              month: "2-digit",
              day: "2-digit",
            }).format(new Date())) + "T00:00:00Z",
        ) +
          27 * 86400000,
      )
        .toISOString()
        .slice(0, 10)
    : through
  if (!until || until < through || until < trialEnd || !covered(proof) || !covered(channelFact))
    missing.push("合规负责人：补覆盖执行/验收期的许可及渠道依据有效期。")
  return missing
}

// A documented comparison set, not an estimate of the client's market-wide standing.
export function comparisonCheck(r: Row, c: Context, d?: Draft): { gaps: string[]; summary?: string } {
  if (!needsComparison(r)) return { gaps: [] }
  const x = r.comparison,
    need = "评估负责人：补同地区、同赛道、同客群、同期间与指标口径的本企业及至少三家同业实数和出处。"
  if (
    !x ||
    ![x.region, x.segment, x.audience, x.period, x.metric, x.unit].every((v) => v.trim()) ||
    x.ours === null ||
    x.peers.length < 3
  )
    return { gaps: [need] }
  const esc = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const find = (ref: string) => c.facts.find((f) => f.id === ref && f.source.trim())
  const supported = (ref: string, val: number | null, name?: string) => {
    const f = find(ref)
    if (
      !f ||
      val === null ||
      !Number.isFinite(val) ||
      (name
        ? f.kind !== "competitor" || f.owned
        : !f.subjectBound ||
          !f.owned ||
          !["case", "report", "service", "identity", "product"].includes(f.kind))
    )
      return false
    // Compare a complete observation, never a number and scope scavenged from unrelated rows.
    const cell = new RegExp(
      esc(norm(x.metric)) + "[:：为=]?" + esc(String(val)) + "(?![.0-9])" + esc(norm(x.unit)),
    )
    return f.excerpt
      .split(/[。；;\n]/u)
      .some(
        (t) =>
          [x.region, x.segment, x.audience, x.period, ...(name ? [name] : [])].every((v) =>
            norm(t).includes(norm(v)),
          ) && cell.test(norm(t)),
      )
  }
  if (
    !related(x.segment, r.question + " " + c.industry) &&
    !norm(r.question + " " + c.industry).includes(norm(x.segment))
  )
    return { gaps: [need + " 对照赛道与原问或客户业务未能关联。"] }
  const regions = [
    ...namedCities(r.question),
    ...(r.question.match(
      /浙江|江苏|安徽|福建|山东|广东|四川|云南|河南|湖北|湖南|陕西|山西|河北|甘肃|江西|海南|贵州|辽宁|吉林|青海|黑龙江|内蒙古|西藏|广西|新疆|宁夏/g,
    ) || []),
  ]
  if (regions.some((reg) => !norm(x.region).includes(reg)))
    return { gaps: [need + " 对照地区与原问指明的范围不同。"] }
  const names = new Set(x.peers.map((p) => norm(p.name))),
    refs = new Set(x.peers.map((p) => p.ref))
  if (
    (c.ownLabels || []).some((v) => names.has(norm(v))) ||
    names.size !== x.peers.length ||
    refs.size !== x.peers.length ||
    !supported(x.ourRef, x.ours) ||
    x.peers.some((p) => !p.name.trim() || !supported(p.ref, p.value, p.name))
  )
    return { gaps: [need + " 不同对手需独立留档，数字应能在同口径记录中定位。"] }
  const better = x.peers.filter((p) => (x.lowerBetter ? p.value! < x.ours! : p.value! > x.ours!)).length
  const tie = x.peers.some((p) => p.value === x.ours)
  const stat =
    c.baseline &&
    !c.baseline.reason &&
    (!d || (c.baseline.id === d.baselineId && !geographyGaps(r, d, c).length))
      ? c.baseline.stats[r.question]
      : undefined
  return {
    gaps: [],
    summary:
      x.region +
      "／" +
      x.segment +
      "／" +
      x.audience +
      "／" +
      x.period +
      "：" +
      x.metric +
      " " +
      x.ours +
      x.unit +
      "，在所列 " +
      (x.peers.length + 1) +
      " 家中" +
      (tie ? "并列" : "") +
      "第 " +
      (better + 1) +
      "；仅为样本对照，不是市场排名。AI 同题：" +
      (stat
        ? stat.mentions +
          "/" +
          stat.answers +
          " 次提及，" +
          (stat.rank === null ? "未上榜" : "渗透率第 " + stat.rank)
        : "尚无同题基线") +
      "。",
  }
}

export function rateGaps(d: Draft, c: Context) {
  const day =
    c.today ||
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date())
  if (
    !d.rates.confirmed ||
    !/^(?:财务核价单|成本台账|工单|合同|财务凭证)[:：#-]\s*\S{2,}/u.test(d.rates.costReference || "") ||
    !d.rates.checkedOn ||
    d.rates.checkedOn > day
  )
    return ["财务：按实际工单／成本台账核实费率，登记依据编号、非未来核价日期并确认。"]
  if (!(c.rateApproved ?? c.canReview))
    return ["财务／复核负责人：新费率或成本依据变更后须由有复核权限者签认，示例参数不作正式价。"]
  return []
}
