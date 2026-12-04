/** Shared by both native transports and the free quote-page dry run. No call or credit reservation here. */
export const GEO_ROUTES = [
  "unconfirmed",
  "yuanbao_search",
  "deepseek_search",
  "other",
  "hunyuan_native",
  "doubao_native",
] as const
export type GeoRoute = (typeof GEO_ROUTES)[number]
export function nativeCityTool(
  route: "doubao_native" | "hunyuan_native",
  location?: { region?: string; city?: string } | null,
) {
  const city = location?.city?.trim(),
    region = location?.region?.trim(),
    fields = { ...(region ? { region } : {}), ...(city ? { city } : {}) }
  return route === "doubao_native"
    ? {
        type: "web_search",
        ...(city || region ? { user_location: { type: "approximate", country: "中国", ...fields } } : {}),
      }
    : {
        type: "web_search",
        search_context_size: "high",
        user_location: { type: "approximate", country: "CN", ...fields, timezone: "Asia/Shanghai" },
      }
}
export function quoteGeoPlan(route: GeoRoute | undefined, city: string) {
  if (!city.trim()) return { kind: "pending", text: "未约定提问城市，不能建立本地正式基线。" }
  if (!route || route === "unconfirmed")
    return { kind: "pending", text: "采样前先确认实际模型和搜索入口；仅选模型名或填写城市不算。" }
  if (route !== "hunyuan_native" && route !== "doubao_native")
    return {
      kind: "unsupported",
      text: "所选入口暂无可追溯的城市参数／回执，不启动这个入口的同城正式采样；换可核入口后重算。",
    }
  const payload = nativeCityTool(route, { city })
  return {
    kind: "candidate",
    text:
      "载荷预检：web_search.user_location.city=" +
      payload.user_location?.city +
      "。仅在使用该原生入口时成立；实际抽样须逐请求验证。",
    payload,
  }
}
