import type { Context, Draft, Row } from "./question-quote"
const normal = (s: string | undefined) => (s || "").normalize("NFKC").replace(/\s/g, "").toLowerCase()
const pos = (s: string) =>
  normal(s).replace(
    /(?:不要求|不需要|无需|不限于|不限|不在意|不一定要)(?:在)?(?:步行可达|市中心|附近|就近|现货|当天|随到)/g,
    "",
  )
export function localIntent(q: string) {
  const s = pos(q)
  const distance =
    /附近|就近|周边|市中心|步行(?:可达|到达|距离|范围|能到|可到|[一二两三四五六七八九十百\d.]+\s*(?:分钟|米|公里))|[一二两三四五六七八九十百\d.]+(?:公里|千米|米)(?:内|以内)/.test(
      s,
    )
  const site = /线下|到店|门店|现场|实体店|试穿|上门|带样|直接去|随到/.test(s) || distance
  const walkIn = site && /无需预约|不用预约|免预约|随到随(?:试|穿|用|看|体验)|直接到店不用约/.test(s)
  const today = site && /当天|今天|马上|当日/.test(s),
    stock = site && /现货|在店样机/.test(s)
  const purposeful = /预约|试穿|带样|定制|采购|适配|深度体验|上门勘查/.test(s)
  return {
    distance,
    site,
    walkIn,
    today,
    stock,
    purposeful,
    casual: /体验|逛|试试/.test(s) && !purposeful,
    label: distance
      ? "明确路程限制"
      : purposeful
        ? "目的性到访／履约"
        : site && /体验|试试|逛/.test(s)
          ? "探索式到访（便利性是偏好，不是硬条件）"
          : site
            ? "到店服务"
            : "无明确到店约束",
  }
}
function digits(s: string) {
  if (/^[\d.]+$/.test(s)) return Number(s)
  const v: Record<string, number> = {
    零: 0,
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
  }
  let n = 0,
    d = 0
  for (const t of s) {
    if (t === "百" || t === "十") {
      n += (d || 1) * (t === "百" ? 100 : 10)
      d = 0
    } else d = v[t] ?? NaN
  }
  return n + d
}
const measure = (s: string) =>
  [...s.matchAll(/([一二两三四五六七八九十百零\d.]+)\s*(分钟|公里|千米|米)/g)].map((m) => ({
    value: digits(m[1]) * (/公里|千米/.test(m[2]) ? 1000 : 1),
    unit: m[2] === "分钟" ? "min" : "m",
  }))
/** Evidence about an outlet, a service or a travel limit is not transferable between branches. */
export function inspectLocal(r: Row, d: Draft, c: Context) {
  const intent = localIntent(r.question),
    gaps: string[] = [],
    hard: string[] = [],
    x = r.onsite
  if (!intent.site) return { intent, gaps, hard }
  const F = (id?: string) =>
    c.facts.find(
      (f) =>
        f.id === id &&
        f.owned &&
        f.subjectBound &&
        f.source &&
        ["service", "product", "case", "report", "identity"].includes(f.kind),
    )
  const srv = F(x?.serviceRef),
    addr = F(x?.siteRef),
    route = F(x?.reachRef),
    site = normal(x?.site)
  const text = (f: typeof srv) => (f ? normal(f.excerpt) : "")
  if (!addr || !srv || !site || !text(srv).includes(site))
    gaps.push("门店：项目和接待材料须明确属于同一家服务点，不能拿另一家分店的库存或预约表代替。")
  if (
    /试穿|试戴/.test(r.question) &&
    (!x?.offering ||
      !/(?:[a-z]+[- ]?\d+[a-z\d-]*|[xsml]{1,3}码|\d+码|尺码[:：]?[一二三四五六七八九十\d]+|(?:样机号|型号)[:：][\w-]{2,})/i.test(
        x.offering,
      ))
  )
    gaps.push("门店：试穿须提供具体样机型号、样机号或尺码；通用产品名称不足。")
  const basis = text(srv)
  if (
    intent.walkIn &&
    (!/无需预约|免预约|不用预约|随到随/.test(basis) || /仅限预约|必须预约|只接受预约/.test(basis))
  )
    hard.push("门店：原问要求无需预约，请核同店随到接待依据；仅预约不能当作随到。")
  if (
    intent.stock &&
    (!/有现货|现货可试|样机在店|在店样机/.test(basis) ||
      /无现货|没有现货|现货售罄|样机不在店|暂无样机|样机已借出/.test(basis))
  )
    hard.push("门店：补该店可用现货或在店样机的核实记录。")
  if (intent.today || intent.stock) {
    const day =
      c.today ||
      new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date())
    if (!basis.includes(day) || !/可接待|可试穿|有现货|样机在店/.test(basis))
      hard.push("门店：当天／现货是时效条件，须有当天对应接待或库存记录，不能用长期营业说明代替。")
  }
  if (intent.distance) {
    const origin = normal(x?.origin),
      line =
        text(route)
          .split(/[，,。；;\n]/)
          .find((t) => site && t.includes(site) && (origin ? t.includes(origin) : false)) || ""
    const limit = measure(pos(r.question)),
      observed = measure(line)
    // Deliberately do not convert travel time into straight-line distance or infer the user's location.
    const named = pos(r.question).match(
      /(?:距(?:离)?|从|离)([^，。；？?]{2,20}?)(?:步行|附近|周边|[一二三四五六七八九十\d]+(?:公里|米)内)/,
    )?.[1]
    if (named && origin && named !== origin) hard.push("门店：录入的路程起点与原问指名的地标不同。")
    if (/市中心/.test(pos(r.question)) && !/市中心/.test(line))
      hard.push("门店：原问限定市中心，需有同门店的所在区域依据。")
    if (
      !origin ||
      origin.length < 2 ||
      !line ||
      !observed.length ||
      /不在|不属于|无法到达|不通行|至少|超出|超过/.test(line)
    )
      hard.push(
        "检测／门店：明确一个提问起点，提供从该起点到该店可核查的距离或步行时长；城市相同不等于附近。",
      )
    else if (
      limit.some(
        (l) =>
          !observed.some((n) => n.unit === l.unit) ||
          observed.some(
            (n) => n.unit === l.unit && (!Number.isFinite(n.value) || n.value < 0 || n.value > l.value),
          ),
      ) ||
      (/步行/.test(pos(r.question)) && !/步行/.test(line))
    )
      hard.push("门店：实测路程不支持原问所限距离或步行时间；改服务范围须保留原题另测。")
  }
  return { intent, gaps, hard }
}
