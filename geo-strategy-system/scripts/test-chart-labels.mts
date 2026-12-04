import assert from "node:assert/strict"

const chartLabelModule = await import("../src/lib/chart-labels") as typeof import("../src/lib/chart-labels") & {
  default?: typeof import("../src/lib/chart-labels")
}
const { wrapChartLabel } = chartLabelModule.default || chartLabelModule

type ChartLabelCase = {
  name: string
  value: unknown
  maxUnits: number | undefined
  expected: string[]
}

const cases: ChartLabelCase[] = [
  {
    name: "default English word wrapping",
    value: "International Medical Research Center",
    maxUnits: undefined,
    expected: ["International", "Medical Research", "Center"],
  },
  {
    name: "Chinese wrapping",
    value: "杭州势途数字科技有限公司品牌旗舰店",
    maxUnits: 12,
    expected: ["杭州势途数字", "科技有限公司", "品牌旗舰店"],
  },
  {
    name: "mixed-script wrapping",
    value: "威法VIFA高端全屋定制品牌",
    maxUnits: 12,
    expected: ["威法VIFA高端", "全屋定制品牌"],
  },
  { name: "minimum clamps to four units", value: "abcdefgh", maxUnits: 1, expected: ["abcd", "efgh"] },
  { name: "fractional limit floors to five", value: "abcdefghij", maxUnits: 5.9, expected: ["abcde", "fghij"] },
  { name: "negative limit clamps to four", value: "abcdefgh", maxUnits: -3, expected: ["abcd", "efgh"] },
  { name: "NaN limit preserves a continuous word", value: "abcdefghij", maxUnits: Number.NaN, expected: ["abcdefghij"] },
  { name: "Infinity limit preserves word spacing", value: "alpha beta", maxUnits: Number.POSITIVE_INFINITY, expected: ["alpha beta"] },
  { name: "outer and repeated whitespace normalize", value: "  alpha   beta  ", maxUnits: 12, expected: ["alpha beta"] },
  { name: "exact word boundary stays on one line", value: "ab cd", maxUnits: 5, expected: ["ab cd"] },
  { name: "emoji split preserves current code-point behavior", value: "👩‍💻👩‍💻", maxUnits: 4, expected: ["👩‍", "💻👩", "‍💻"] },
  { name: "combining marks preserve current split behavior", value: "e\u0301e\u0301", maxUnits: 4, expected: ["e\u0301e", "\u0301"] },
  { name: "null becomes an empty label", value: null, maxUnits: undefined, expected: [""] },
  { name: "undefined becomes an empty label", value: undefined, maxUnits: undefined, expected: [""] },
  { name: "zero remains visible", value: 0, maxUnits: undefined, expected: ["0"] },
  { name: "whitespace-only input becomes an empty label", value: "   ", maxUnits: undefined, expected: [""] },
  { name: "short label stays unchanged", value: "短品牌", maxUnits: 18, expected: ["短品牌"] },
  { name: "empty string stays empty", value: "", maxUnits: 18, expected: [""] },
]

for (const { name, value, maxUnits, expected } of cases) {
  assert.deepEqual(wrapChartLabel(value, maxUnits), expected, name)
}
console.log("Chart label wrapping tests passed.")
