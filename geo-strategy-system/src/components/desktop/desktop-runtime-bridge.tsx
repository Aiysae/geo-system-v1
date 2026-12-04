"use client"

import { useEffect, useState } from "react"
import { Download, X } from "lucide-react"
import { DESKTOP_APP_VERSION, stableVersionFormat } from "@/lib/desktop-downloads"
import styles from "./desktop-runtime-bridge.module.css"

type Update = { version:string;url:string }
const seenKey=(version:string)=>"shitu:desktop-consent-update-"+version
const seen=(version:string)=>{try{return sessionStorage.getItem(seenKey(version))==="dismissed"}catch{return false}}
const markSeen=(version:string)=>{try{sessionStorage.setItem(seenKey(version),"dismissed")}catch{/* Optional browser storage. */}}
export function legacyUpdateOffer(info:{version:string;platform:string},version:unknown):Update|null{
  if(info.version!==DESKTOP_APP_VERSION||typeof version!=="string"||!stableVersionFormat.test(version))return null
  const [major,minor,patch]=version.split(".").map(Number)
  if(major<1||(major===1&&minor===0&&patch===0))return null
  const platform=info.platform==="darwin"?"mac":info.platform==="win32"?"windows":null
  return platform?{version,url:`/api/desktop/download/${platform}?channel=stable`}:null
}

export function DesktopRuntimeBridge() {
  const [update,setUpdate]=useState<Update|null>(null)
  useEffect(() => {
    const bridge = window.shituDesktop
    if (!bridge?.isDesktop) return

    const ctrl=new AbortController()
    document.documentElement.dataset.runtime = "desktop"
    void bridge.getInfo().then(async info => {
      if(ctrl.signal.aborted)return
      document.documentElement.dataset.desktopPlatform = info.platform
      document.documentElement.dataset.desktopVersion = info.version
      if(info.version!==DESKTOP_APP_VERSION||!["darwin","win32"].includes(info.platform))return
      const r=await fetch("/api/desktop/release",{cache:"no-store",signal:ctrl.signal})
      const version=r.ok?(await r.json()).version:null
      const offer=legacyUpdateOffer(info,version)
      if(!ctrl.signal.aborted&&offer&&!seen(offer.version))setUpdate(offer)
    }).catch(() => undefined)

    const unsubscribe = bridge.onNavigate(value => {
      try {
        const target = new URL(value, window.location.origin)
        if (target.origin !== window.location.origin) return
        window.location.assign(`${target.pathname}${target.search}${target.hash}`)
      } catch {
        // Invalid native navigation payloads are ignored.
      }
    })

    return () => {
      ctrl.abort()
      unsubscribe()
      delete document.documentElement.dataset.runtime
      delete document.documentElement.dataset.desktopPlatform
      delete document.documentElement.dataset.desktopVersion
    }
  }, [])

  if(!update)return null
  return <aside className={styles.notice} aria-label="桌面客户端更新">
    <div role="status"><strong>势途 GEO v{update.version} 可以更新</strong><span>下载新版安装后，后续更新会先询问你。</span></div>
    <a href={update.url} target="_blank" rel="noopener noreferrer" onClick={()=>{markSeen(update.version);setUpdate(null)}}><Download size={16} aria-hidden="true"/>下载新版</a>
    <button type="button" aria-label="稍后更新" title="稍后更新" onClick={()=>{markSeen(update.version);setUpdate(null)}}><X size={16} aria-hidden="true"/></button>
  </aside>
}
