import Papa from "papaparse"

export const WORD_LIMIT = 5000
export const INPUT_LIMIT = 2 * 1024 * 1024
export type KeywordEntry = { term: string; category: string }

export function importKeywords(text: string): KeywordEntry[] {
  if (!text.trim() || text.length > INPUT_LIMIT) throw new Error("请导入 2 MB 以内的 UTF-8 文本或 CSV")
  const csv = Papa.parse<string[]>(text.replace(/^\uFEFF/, ""), { skipEmptyLines: "greedy", delimiter: text.includes("\t") && !text.includes(",") ? "\t" : "," })
  if (csv.errors.length) throw new Error("文件格式有误，请使用每行一个词或两列 CSV（词项、分类）")
  const rows = csv.data
  if (/^(关键词|词项|term|keyword)$/i.test(rows[0]?.[0]?.trim())) rows.shift()
  const entries = new Map<string, KeywordEntry>()
  for (const [word, label, ...other] of rows) {
    const term = word?.normalize("NFKC").trim().replace(/\s+/g, " ")
    if (!term || term.length > 200 || other.length || (label?.length || 0) > 60) throw new Error("每行需有 1–200 字的词项，可选分类最多 60 字")
    if (entries.has(term.toLowerCase())) continue
    const category = label?.trim() || (/(价格|报价|成本|预算|多少钱)/.test(term) ? "价格预算"
      : /(对比|选型|比较|推荐|哪家)/.test(term) ? "比较选型"
      : /(维修|保养|安装|售后)/.test(term) ? "使用售后" : "行业通用")
    entries.set(term.toLowerCase(), { term, category })
    if (entries.size > WORD_LIMIT) throw new Error("单品牌词库上限为 5,000 个不同词项")
  }
  if (!entries.size) throw new Error("文件里没有可导入的词项")
  return [...entries.values()]
}

export function exportKeywords(entries: KeywordEntry[]) {
  return "\uFEFF" + Papa.unparse([["词项", "分类"], ...entries.map(({ term, category }) => [term, category])], { escapeFormulae: true })
}
