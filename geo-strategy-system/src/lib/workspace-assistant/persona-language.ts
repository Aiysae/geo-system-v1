type NamedPersona = { id: string; name: string; existing?: boolean; status?: "draft" | "confirmed" }

export type PersonaSelection = {
  terms: string[]
  all: boolean
  savedDrafts?: boolean
  only: boolean
  status: "draft" | "confirmed"
}
export type PersonaTurn =
  | { kind: "organize" | "select" | "discard"; selection?: PersonaSelection; writing?: string }
  | { kind: "help"; text: string }

function normalized(value: string) {
  return value.normalize("NFKC").toLowerCase().replace(/[\s“”「」"'《》]+/gu, "")
}

/** Match within the displayed cards only; an abbreviated role may match several. */
export function matchPersonaName<T extends NamedPersona>(term: string, cards: T[]): T[] {
  const wanted = normalized(term)
  if (!wanted) return []
  const exact = cards.filter(card => normalized(card.name) === wanted)
  if (exact.length) return exact
  const partial = cards.filter(card => normalized(card.name).includes(wanted))
  const alias = /^(?:老板|企业主|创业者|公司老板|创始人)$/u.test(wanted)
    ? /老板|企业主|厂主|店主|创始人/u
    : /^(?:采购|采买|买手)$/u.test(wanted) ? /采购|采买|买手/u : null
  if (alias) {
    const roles = cards.filter(card => alias.test(normalized(card.name)))
    if (roles.length) return roles
  }
  if (partial.length) return partial
  const stem = wanted.replace(/(?:的)?(?:负责人|经理|主管|总监|专员|人员|部门|团队|人群)$/u, "")
  if (stem && stem !== wanted && stem.length >= 2) {
    const stems = cards.filter(card => normalized(card.name).includes(stem))
    if (stems.length) return stems
  }
  return []
}

function position(value: string): number | undefined {
  const match = /^(?:第)?([0-9]+|[一二两三四五六七八九十百]+)(?:张|个|类|位|项|种|号)?(?:画像|客群)?$/u.exec(value)
  if (!match) return
  const num = match[1].replaceAll("两", "二")
  if (/^\d+$/u.test(num)) return Number(num)
  if (num === "一百") return 100
  const digits = "零一二三四五六七八九"
  const parts = num.split("十")
  if (parts.length === 1) return num.length === 1 ? digits.indexOf(num) : 0
  if (parts.length !== 2 || parts.some(part => part.length > 1)) return 0
  return (parts[0] ? digits.indexOf(parts[0]) : 1) * 10 + (parts[1] ? digits.indexOf(parts[1]) : 0)
}

export function resolvePersonaSelection(selection: PersonaSelection, candidates: NamedPersona[]):
  { ok: true; ids: string[] } | { ok: false; text: string } {
  if (!candidates.length) return { ok: false, text: "本轮还没有候选画像，可以先从企业资料整理。" }
  if (selection.savedDrafts) {
    const saved = candidates.filter(card => card.existing && card.status === "draft")
    return saved.length ? { ok: true, ids: saved.map(card => card.id) } : { ok: false, text: "当前没有已保存、仍待确认的画像草稿。" }
  }
  if (selection.all) return { ok: true, ids: candidates.map(card => card.id) }
  if (!selection.terms.length) return { ok: false, text: "请告诉我要处理的画像名称或卡片序号。" }
  const ids = new Set<string>()
  for (const term of selection.terms) {
    const index = position(term)
    if (index !== undefined) {
      if (!candidates[index - 1]) return { ok: false, text: `本轮有 ${candidates.length} 张画像，找不到“${term}”。请按展示的序号选择。` }
      ids.add(candidates[index - 1].id)
      continue
    }
    const matches = matchPersonaName(term, candidates)
    if (matches.length !== 1) {
      const names = matches.map(card => `第 ${candidates.indexOf(card) + 1} 张“${card.name}”`).join("、")
      return { ok: false, text: names
        ? `“${term}”可能指${names}。请按序号重新说明本次要处理的全部画像。`
        : `本轮没有找到“${term}”。请用候选画像的名称或序号重新选择。` }
    }
    ids.add(matches[0].id)
  }
  return { ok: true, ids: [...ids] }
}

const organize = /(?:整理|梳理|归纳|提取|提炼|分析|识别|列出|看看|找出|划分|盘点|分一分|区分)(?:一下|出)?[^，,。；;\n]{0,22}(?:画像|客群|受众|目标客户|用户群|客户群|哪几类客户)|生成(?:一些|几个|几张|几类|新的)?(?:用户|客户|受众|客群)?画像|(?:客群|受众|画像|客户群体)(?:都有哪些|有哪些|整理一下)/u
const instruction = /(?:只要|只留|保留|留下|选中|选择|选取|选用|确认|保存|存为草稿|存草稿|先存草稿|留作草稿|单独保存|丢弃|跳过|放弃|忽略|移除|不要)/u
const allCards = /^(?:这|上面|以上|上述|当前|本轮)?(?:所有|全部|全都|都|每[个张类]|全选)(?:的|这些)?(?:候选)?(?:的)?(?:画像|客群|受众|卡片)?$/u

/** Read instructions from the chat message, never from pasted material. */
export function parsePersonaTurn(raw: string, reviewing = false): PersonaTurn | null {
  const msg = raw.normalize("NFKC").trim().replace(/[。.!！?？]+$/u, "")
  if (!msg || msg.length > 2000) return null
  const savedDrafts = /^(?:请|帮我)?确认(?:已存|已保存|已有|现有)(?:的)?(?:画像)?草稿(?:画像)?$/u.test(msg)
  if (savedDrafts) return { kind: reviewing ? "select" : "organize", selection: { terms: [], all: true, savedDrafts: true, status: "confirmed", only: false } }
  const organizing = organize.test(msg)
  if (!organizing && !reviewing) return null
  if (/(?:如何|怎么|能否|可否|假如|如果|是否|为什么|例如|举例).{0,28}(?:整理|确认|保存|保留|分类|生成)/u.test(msg)) return null
  // A trailing writing task reuses the normal content planner and its own price confirmation.
  const next = /(?:[,，;；。]\s*(?:然后|再|接着|随后)?\s*|(?:然后|再|接着|随后)\s*)((?:请|帮我)?(?:(?:为|给|面向|针对)[^,，;；。\n]{1,45}?)?(?:写|撰写|起草|创作|生成)(?:一|两|二|三|[0-9]|篇|稿|文章|图文)[^;；。\n]*)$/u.exec(msg)
  const body = next ? msg.slice(0, next.index).trim() : msg
  let writing = next?.[1]?.trim()
  if (writing) {
    // “写篇给采购看的文章” names the audience after the quantity.
    writing = writing.replace(/^(?:请|帮我)?(?:写|撰写|起草|创作)([一两二三四五六七八九十\d]*)篇给([^，,。;；]{1,40}?)看的(?:文章|稿子|稿件)$/u,
      (_, count: string, audience: string) => `给${audience}写${count || "一"}篇文章`)
  }
  if (/(?:不再|暂不|不想|不用|不要|先别|别|不帮我|不|勿)(?:再)?(?:整理|确认|保存|保留|提取|生成|移除|跳过|丢弃|忽略)/u.test(body)) return {kind: "help", text: "可以保留当前状态。等你决定后，告诉我要保存的画像名称或序号。"}
  if (/(?:发布|发送到|发到|推送到|删除已保存|删除已确认)/u.test(body)) return {kind: "help", text: "这里可以整理候选、选择画像并继续写草稿。请说明本轮要处理哪些候选画像。"}
  let choice = body
  if (organizing) {
    const head = body.match(organize)!
    choice = body.slice(head.index! + head[0].length).replace(/^[,，;；、。\s]+/u, "").trim()
    if (!instruction.test(choice)) return { kind: "organize", writing }
  }
  if (reviewing && /^(?:请|帮我)?确认(?:这些|本次|本轮)?(?:候选)?(?:客群|受众|客户|用户)?画像$/u.test(choice)) {
    return { kind: "select", selection: { terms: [], all: true, only: false, status: "confirmed" }, writing }
  }
  if (!choice) return null
  const exclusive = /只保留|只留|只要|保留|其[余他](?:的)?(?:都)?(?:不[要留]|跳过|丢弃|忽略)/u.test(choice)
  choice = choice.replace(/[,，;；。]?\s*其[余他](?:的)?(?:都)?(?:不要|不留|跳过|丢弃|忽略)(?:了)?$/u, "")
  if (/除了?|以外|之外|排除|不含|不选/u.test(choice)) {
    return { kind: "help", text: "请直接列出要保留或跳过的候选名称、序号，例如“只保留第一和第三张”。" }
  }
  const discard = /丢弃|跳过|放弃|忽略|移除|不要/u.test(choice)
  if (discard && /保留|确认|保存|存草稿/u.test(choice)) return { kind: "help", text: "请先说明要保留的候选画像，例如“只保留第一和第三张”。" }
  if (/(?:确认|保留|留下).+[,，;；].{1,45}(?:存(?:为)?草稿|存成草稿)|存(?:为)?草稿[,，;；].*(?:确认|保留)/u.test(choice)) {
    return { kind: "help", text: "请先指定要确认的画像，再单独告诉我要存为草稿的画像。" }
  }
  const status = /草稿/u.test(choice) ? "draft" : "confirmed"
  const first = /^(?:(?:我|就|只|想|要|选|保留|确认|留下|先|请|保存|把|将)+)?前([一二两三四五六七八九十百\d]+)(?:类|张|个|项|种)(?:候选)?(?:画像|客群)?(?:确认|存(?:为)?草稿|留下)?$/u.exec(choice)
  if (first) {
    const count = position(first[1])
    if (!count || count > 100) return { kind: "help", text: "请按本轮展示的画像张数指定数量。" }
    return { kind: organizing ? "organize" : "select", selection: { terms: Array.from({ length: count }, (_, i) => String(i + 1)),
      all: false, only: /只|我要|保留|留下/u.test(choice), status }, writing }
  }
  const explicit = instruction.test(choice) || /^(?:全选|全部确认|我选|就选|选|就要)/u.test(choice)
  // Bare numbers/names used after a choice prompt must not consume a writing or billing command.
  const bareChoice = /^[第\d一二两三四五六七八九十百]|[、]|(?:和|与).+(?:老板|采购|工程师|消费者)|(?:负责人|经理|主管|老板|企业主|采购|工程师|消费者)$/u.test(choice)
  if (!explicit && (!reviewing || !bareChoice || /(?:写|创作|做成|图文|文章|草稿|进度|积分|开始|取消|不|别|吗|为啥)/u.test(choice))) return null
  choice = choice.replace(/^(?:请|帮我|我想|我决定|那就|就|先|把|将|我)+/u, "")
    .replace(/^(?:只)?(?:选中|选取|选择|选用|选|只要|只留|保留|留下|确认并保存|确认保存|确认|保存|单独保存|丢弃|跳过|放弃|忽略|移除|不要)(?:一下)?/u, "")
    .replace(/^(?:把|将)/u, "")
    .replace(/(?:都)?(?:先)?(?:确认并保存|确认保存|确认|保存|留作|存为|存成|存|保留|留下|留)?(?:为)?(?:草稿)?(?:吧|即可|就行|了)?$/u, "")
    .replace(/(?<=[\p{L}」”])(?<![第一二两三四五六七八九十百])(?:这)?(?:[一二两三四五六七八九十\d]+类|这几类|这两个|这两张)$/u, "")
    .replace(/(?:的)?(?:候选)?(?:画像|卡片)$/u, "")
    .replace(/(?:这|那)(?:张|个|类)$/u, "").trim()
  const all = allCards.test(choice) || /^(?:全部|全都|全选|所有|都)$/u.test(choice)
  if (!all && !choice) return { kind: "help", text: "请告诉我要处理哪几张候选画像，例如“确认第一张”或“全部存草稿”。" }
  if (/[；;。]/u.test(choice)) return { kind: "help", text: "请用名称或序号说明本次要操作的候选，例如“第一和第三张存草稿”。" }
  const terms = all ? [] : choice.split(/\s*(?:[、,，+]|以及|还有|和|与|及)\s*/u).map(term => term.trim()).filter(Boolean)
  return { kind: discard ? "discard" : organizing ? "organize" : "select",
    selection: { terms, all, only: exclusive, status }, writing }
}
