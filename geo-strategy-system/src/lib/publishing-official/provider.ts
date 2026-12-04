// Website app OAuth. The separate, optional video grant never applies to an identity-only request.
import { createHash } from "node:crypto"

const host = "https://open.douyin.com"
export const callbackPath = "/api/publishing-official/callback"
export type DouyinConfig = { key: string; secret: string; redirect: string; app: string }
export class OfficialError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}
export const digest = (v: string) => createHash("sha256").update(v).digest("hex")

export function providerConfig(env: NodeJS.ProcessEnv = process.env): DouyinConfig | null {
  const key = env.GEO_DOUYIN_CLIENT_KEY?.trim(), secret = env.GEO_DOUYIN_CLIENT_SECRET?.trim()
  const redirect = env.GEO_DOUYIN_REDIRECT_URI?.trim()
  if (!key || !secret || !redirect) return null
  try {
    const u = new URL(redirect)
    if (u.protocol !== "https:" || u.username || u.password || u.pathname !== callbackPath || u.href !== u.origin + callbackPath) return null
    const canonical = env.PUBLIC_APP_URL || env.NEXT_PUBLIC_APP_URL
    if (canonical && new URL(canonical).origin !== u.origin) return null
    return { key, secret, redirect: u.href, app: digest("douyin:" + key) }
  } catch { return null }
}
export const videoScope = "video.create.bind"
export const videoLimit = 16 * 1024 * 1024
export const videoCaptionLimit = 1000
export function deliveryKey(env: NodeJS.ProcessEnv = process.env) {
  const hex = env.GEO_OFFICIAL_DELIVERY_KEY_HEX?.trim()
  return env.GEO_OFFICIAL_DOUYIN_WRITES === "1" && hex && /^[0-9a-f]{64}$/i.test(hex) ? Buffer.from(hex,"hex") : null
}
export type VideoGrant = {openId: string; access: string; refresh: string; accessUntil: number; refreshUntil: number}
export const validIdentifier = (v: unknown): v is string => typeof v === "string" && /^[!-~]{1,512}$/.test(v)
export const subjectFor = (app: string, openId: string) => digest(JSON.stringify([app,openId]))
export function parseVideoGrant(data: Record<string, unknown>, now = Date.now()): VideoGrant | null {
  const seconds=(v: unknown,max:number)=>{
    if(typeof v!=="number" && (typeof v!=="string" || !/^\d{1,8}$/.test(v))) return 0
    const n=Number(v)
    return Number.isSafeInteger(n)&&n>0&&n<=max ? n : 0
  }
  const access=seconds(data.expires_in,30*86400),refresh=seconds(data.refresh_expires_in,60*86400)
  if(!validIdentifier(data.open_id)||!validIdentifier(data.access_token)||!validIdentifier(data.refresh_token)||!access||!refresh||
    typeof data.scope!=="string"||!data.scope.split(/[,\s]+/).includes(videoScope)) return null
  return {openId:data.open_id,access:data.access_token,refresh:data.refresh_token,accessUntil:now+access*1000,refreshUntil:now+refresh*1000}
}
export function authorizeUrl(config: DouyinConfig, state: string, video = false) {
  const u = new URL("/platform/oauth/connect/", host)
  u.search = new URLSearchParams({client_key:config.key, response_type:"code", redirect_uri:config.redirect, scope:video?"user_info,"+videoScope:"user_info", state}).toString()
  return u.href
}
export type VerifiedIdentity = { subject: string; name: string; hint: string }
export async function exchangeIdentity(config: DouyinConfig, code: string, http: typeof fetch = fetch, video = false): Promise<VerifiedIdentity & {grant?: VideoGrant}> {
  if (!code || code.length > 1024) throw new OfficialError("授权码无效，请重新授权")
  const invalid = () => new OfficialError("平台未确认账号身份，请从工作台重新授权", 502)
  async function post(path: string, body: URLSearchParams | string) {
    try {
      const response = await http(host + path, {method:"POST", redirect:"error", cache:"no-store", signal:AbortSignal.timeout(10000),
        headers:{"content-type":typeof body === "string" ? "application/json" : "application/x-www-form-urlencoded"}, body})
      if (!response.ok) throw invalid()
      const raw = await response.json(), data = raw?.data
      if (!data || ![0,"0"].includes(data.error_code) || (raw.err_no !== undefined && ![0,"0"].includes(raw.err_no))) throw invalid()
      return data
    } catch { throw invalid() }
  }
  const token = await post("/oauth/access_token/", new URLSearchParams({client_key:config.key,client_secret:config.secret,code,grant_type:"authorization_code"}))
  if (typeof token.open_id !== "string" || !token.open_id.trim() || token.open_id.length > 256 || typeof token.access_token !== "string" || !token.access_token ||
      typeof token.scope !== "string" || !token.scope.split(/[,\s]+/).includes("user_info")) throw invalid()
  if(token.client_key!==undefined&&token.client_key!==config.key) throw invalid()
  const grant = video ? parseVideoGrant(token) : null
  if (video && !grant) throw new OfficialError("抖音未授予发视频权限，请核对应用能力和账号授权后重试", 409)
  const info = await post("/oauth/userinfo/", JSON.stringify({open_id:token.open_id,access_token:token.access_token}))
  if (info.open_id !== token.open_id || (info.client_key !== undefined && info.client_key !== config.key) ||
      typeof info.nickname !== "string" || !info.nickname.trim()) throw invalid()
  const subject = subjectFor(config.app,token.open_id)
  return {subject, name:info.nickname.trim().slice(0,100), hint:subject.slice(-8).toUpperCase(), ...(grant ? {grant} : {})}
}
