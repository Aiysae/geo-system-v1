import { createHash } from "node:crypto"
import { DESKTOP_APP_VERSION, getDesktopDownload, stableVersionFormat } from "./desktop-downloads"

type Asset = { name?:string; size?:number; digest?:string; browser_download_url?:string; state?:string }
const github="https://github.com/Aiysae/geo-system-v1/releases/download/"
const publicApi="https://api.github.com/repos/Aiysae/geo-system-v1/releases/tags/"
const greater=(version:string)=>{
  const a=version.split(".").map(Number), b=DESKTOP_APP_VERSION.split(".").map(Number)
  const diff=a.findIndex((x,i)=>x!==b[i]);return diff>=0&&a[diff]>b[diff]
}
const legacyChannels=["latest.yml","latest-mac.yml"]
const consentChannels=["consent.yml","consent-mac.yml"]
export function stableUpdateNames(version:string){
  return [...consentChannels,getDesktopDownload("windows",version)!.fileName,
    `Shitu-GEO-${version}-mac-universal.zip`]
}
export function validFeedFilename(file:string){
  return consentChannels.includes(file)||/^Shitu-GEO-(0|[1-9][0-9]{0,7})(\.(0|[1-9][0-9]{0,7})){2}-(win-x64\.exe|mac-universal\.zip)$/.test(file)
}
export async function verifiedDesktopRelease(version=process.env.GEO_DESKTOP_STABLE_VERSION,http:typeof fetch=fetch){
  if(!version||!stableVersionFormat.test(version)||!greater(version))return null
  try {
    const tag="desktop-v"+version
    const meta=await http(publicApi+tag,{headers:{accept:"application/vnd.github+json"},redirect:"error",
      next:{revalidate:300},signal:AbortSignal.timeout(3500)})
    if(!meta.ok)return null
    const m=await meta.json()
    if(m.tag_name!==tag||m.draft!==false||m.prerelease!==false||!Array.isArray(m.assets)||
      m.assets.some((a:Asset)=>a&&legacyChannels.includes(a.name||"")))return null
    const get=(name:string)=>m.assets.find((a:Asset)=>a.name===name&&a.state==="uploaded"&&a.browser_download_url===github+tag+"/"+name) as Asset|undefined
    const receipt=get("official-desktop.json")
    if(!receipt?.size||receipt.size>8192||!receipt.browser_download_url||!receipt.digest?.startsWith("sha256:"))return null
    // Only follow the expected GitHub hosted asset redirect, never a caller-supplied URL.
    const opts:RequestInit={redirect:"manual",next:{revalidate:300},signal:AbortSignal.timeout(3500)}
    let proof=await http(receipt.browser_download_url,opts)
    if(proof.status===302){
      const u=new URL(proof.headers.get("location")||"")
      if(u.protocol!=="https:"||u.username||u.password||u.port||!["release-assets.githubusercontent.com","objects.githubusercontent.com"].includes(u.hostname))return null
      proof=await http(u,{...opts,redirect:"error"})
    }
    if(!proof.ok||Number(proof.headers.get("content-length")||0)>8192)return null
    const bytes=Buffer.from(await proof.arrayBuffer())
    if(bytes.length!==receipt.size||"sha256:"+createHash("sha256").update(bytes).digest("hex")!==receipt.digest)return null
    const attest=JSON.parse(bytes.toString("utf8"))
    if(attest.schema!==2||attest.channel!=="consent"||attest.version!==version||!Array.isArray(attest.assets)||attest.assets.length!==5)return null
    const needed=[...stableUpdateNames(version),getDesktopDownload("mac",version)!.fileName]
    if(!needed.every(name=>{
      const record=attest.assets.find((x:{name?:string})=>x.name===name),asset=get(name)
      return !!asset&&!!record&&record.bytes===asset.size&&record.bytes>0&&/^[a-f0-9]{64}$/.test(record.sha256)&&asset.digest==="sha256:"+record.sha256
    }))return null
    return {version,assets:Object.fromEntries(needed.map(name=>[name,get(name)!.browser_download_url!]))}
  }catch{return null}
}
export async function verifiedDesktopVersion(version=process.env.GEO_DESKTOP_STABLE_VERSION,http:typeof fetch=fetch){
  return (await verifiedDesktopRelease(version,http))?.version||null
}
export async function verifiedDesktopFeedAsset(file:string,version=process.env.GEO_DESKTOP_STABLE_VERSION,http:typeof fetch=fetch){
  if(!validFeedFilename(file)||!version||!stableVersionFormat.test(version)||!stableUpdateNames(version).includes(file))return null
  return (await verifiedDesktopRelease(version,http))?.assets[file]||null
}
