"use client"

import { useEffect, useRef, useSyncExternalStore } from "react"
import dynamic from "next/dynamic"
import { usePathname } from "next/navigation"
import { Waves } from "lucide-react"
import styles from "./workspace-water.module.css"

const LiquidEther = dynamic(() => import("./effects/liquid-ether"), { ssr: false })
const WATER_COLORS = ["#6366F1", "#A5B4FC", "#C7D2FE"]
const PREFERENCE_KEY = "geo-water-effects"
const PREFERENCE_EVENT = "geo-water-preference"
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)"
const FINE_POINTER = "(pointer: fine) and (hover: hover)"
const AMBIENT_SURFACES = '[data-water-surface="ambient"], .brand-signal-band, .brand-final-cta, .brand-founder-band'
const CHROME_SURFACES = ".geo-diamond-sidebar, .geo-diamond-topbar, .geo-utility-header"
const QUIET_SURFACES = '[data-water-surface="quiet"]'
const FLOATING_SURFACES = '[data-water-surface="quiet-overlay"], [role="dialog"], [role="menu"], [role="listbox"]'
let memoryPreference = "on"

type SurfaceBox = { x: number; y: number; width: number; height: number; ambient: boolean }

function visibleBox(element: Element, width: number, height: number, ambient: boolean): SurfaceBox | null {
  const bounds = element.getBoundingClientRect()
  let left = Math.max(0, bounds.left)
  let top = Math.max(0, bounds.top)
  let right = Math.min(width, bounds.right)
  let bottom = Math.min(height, bounds.bottom)
  if (getComputedStyle(element).visibility === "hidden") return null
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent)
    const rect = parent.getBoundingClientRect()
    if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) {
      left = Math.max(left, rect.left)
      right = Math.min(right, rect.right)
    }
    if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
      top = Math.max(top, rect.top)
      bottom = Math.min(bottom, rect.bottom)
    }
  }
  return right > left && bottom > top ? { x: left, y: top, width: right - left, height: bottom - top, ambient } : null
}

function surfaceMask(boxes: SurfaceBox[], width: number, height: number, ambient: boolean) {
  const rects = boxes.map(box => `<rect x="${box.x.toFixed(1)}" y="${box.y.toFixed(1)}" width="${box.width.toFixed(1)}" height="${box.height.toFixed(1)}" fill="${box.ambient === ambient ? "white" : "black"}"/>`).join("")
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><mask id="surface" maskUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${ambient ? "black" : "white"}"/>${rects}</mask></defs><rect width="100%" height="100%" fill="white" mask="url(#surface)"/></svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}

function readMode(): "on" | "off" | "static" {
  if (window.matchMedia(REDUCED_MOTION).matches || !window.matchMedia(FINE_POINTER).matches) return "static"
  try {
    return (window.localStorage.getItem(PREFERENCE_KEY) || memoryPreference) === "off" ? "off" : "on"
  } catch {
    return memoryPreference === "off" ? "off" : "on"
  }
}

function subscribePreference(listener: () => void) {
  const reduced = window.matchMedia(REDUCED_MOTION)
  const fine = window.matchMedia(FINE_POINTER)
  const onStorage = (event: StorageEvent) => {
    if (!event.key || event.key === PREFERENCE_KEY) listener()
  }
  reduced.addEventListener("change", listener)
  fine.addEventListener("change", listener)
  window.addEventListener("storage", onStorage)
  window.addEventListener(PREFERENCE_EVENT, listener)
  return () => {
    reduced.removeEventListener("change", listener)
    fine.removeEventListener("change", listener)
    window.removeEventListener("storage", onStorage)
    window.removeEventListener(PREFERENCE_EVENT, listener)
  }
}

export function WorkspaceWaterBackdrop() {
  return <div className={styles.backdrop} aria-hidden="true" />
}

export function WorkspaceWater() {
  const pathname = usePathname()
  return pathname === "/workspace/assistant" ? null : <WorkspaceWaterEffects />
}

function WorkspaceWaterEffects() {
  const mode = useSyncExternalStore(subscribePreference, readMode, () => "static")
  const reflectionRef = useRef<HTMLDivElement>(null)
  const ripplesRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const reflectionElement = reflectionRef.current
    const ripplesElement = ripplesRef.current
    if (mode !== "on" || !reflectionElement || !ripplesElement) return
    const reflection: HTMLDivElement = reflectionElement
    const ripples: HTMLDivElement = ripplesElement
    let boxes: SurfaceBox[] = []
    let frame = 0
    const observed = new Set<Element>()
    const moving = new Set<Element>()
    const resizeObserver = new ResizeObserver(scheduleUpdate)

    // Reuse one fluid simulation. Only the dark brand surfaces reveal it;
    // the complementary mask keeps click rings inside the light work areas.
    function updateMasks() {
      frame = 0
      const width = window.innerWidth
      const height = window.innerHeight
      const groups = [
        [AMBIENT_SURFACES, true], [QUIET_SURFACES, false],
        [CHROME_SURFACES, true], [FLOATING_SURFACES, false],
      ] as const
      const elements = new Set<Element>()
      boxes = groups.flatMap(([selector, ambient]) => Array.from(document.querySelectorAll(selector)).flatMap(element => {
        elements.add(element)
        const box = visibleBox(element, width, height, ambient)
        return box ? [box] : []
      }))
      for (const element of observed) if (!elements.has(element)) {
        resizeObserver.unobserve(element)
        observed.delete(element)
      }
      for (const element of elements) if (!observed.has(element)) {
        resizeObserver.observe(element)
        observed.add(element)
      }
      for (const element of moving) if (!elements.has(element)) moving.delete(element)
      for (const [layer, ambient] of [[reflection, true], [ripples, false]] as const) {
        const mask = surfaceMask(boxes, width, height, ambient)
        layer.style.maskImage = mask
        layer.style.webkitMaskImage = mask
      }
      if (moving.size) scheduleUpdate()
    }

    function scheduleUpdate() {
      if (!frame) frame = window.requestAnimationFrame(updateMasks)
    }

    function handleTransition(event: TransitionEvent) {
      if (!(event.target instanceof Element)
        || !event.target.matches([AMBIENT_SURFACES, QUIET_SURFACES, CHROME_SURFACES, FLOATING_SURFACES].join(","))) return
      if (event.type === "transitionrun") moving.add(event.target)
      else moving.delete(event.target)
      scheduleUpdate()
    }

    function handlePointerDown(event: PointerEvent) {
      if (event.button !== 0 || event.pointerType !== "mouse" || !(event.target instanceof Element)
        || event.target.closest(`.${styles.toggle}`)) return
      let ambient = false
      for (const box of boxes) if (event.clientX >= box.x && event.clientX <= box.x + box.width
        && event.clientY >= box.y && event.clientY <= box.y + box.height) ambient = box.ambient
      if (ambient) return
      const ring = document.createElement("span")
      ring.className = styles.clickRipple
      ring.dataset.waterRipple = "click"
      ring.style.left = `${event.clientX}px`
      ring.style.top = `${event.clientY}px`
      ring.addEventListener("animationend", () => ring.remove(), { once: true })
      while (ripples.childElementCount >= 4) ripples.firstElementChild?.remove()
      ripples.appendChild(ring)
    }

    const mutationObserver = new MutationObserver(records => {
      if (records.some(record => !reflection.contains(record.target) && !ripples.contains(record.target))) scheduleUpdate()
    })
    updateMasks()
    mutationObserver.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "data-water-surface", "open"] })
    window.addEventListener("resize", scheduleUpdate, { passive: true })
    document.addEventListener("scroll", scheduleUpdate, { passive: true, capture: true })
    document.addEventListener("transitionrun", handleTransition, { passive: true })
    document.addEventListener("transitionend", handleTransition, { passive: true })
    document.addEventListener("transitioncancel", handleTransition, { passive: true })
    window.addEventListener("pointerdown", handlePointerDown, { passive: true })
    return () => {
      window.cancelAnimationFrame(frame)
      resizeObserver.disconnect()
      mutationObserver.disconnect()
      window.removeEventListener("resize", scheduleUpdate)
      document.removeEventListener("scroll", scheduleUpdate, true)
      document.removeEventListener("transitionrun", handleTransition)
      document.removeEventListener("transitionend", handleTransition)
      document.removeEventListener("transitioncancel", handleTransition)
      window.removeEventListener("pointerdown", handlePointerDown)
      ripples.replaceChildren()
    }
  }, [mode])

  const label = mode === "static" ? "水波已静止，跟随系统动态效果与指针设置" : mode === "on" ? "关闭鼠标水波" : "开启鼠标水波"
  return <>
    {mode === "on" && <><div ref={reflectionRef} className={styles.reflection} aria-hidden="true" data-water-layer="ambient">
      <LiquidEther colors={WATER_COLORS} intensity={2.2} mouseForce={15} cursorSize={120}
        autoSpeed={0.4} autoIntensity={1.4} persistence={0.55}
        intro={false} clickBurst={false} maxDevicePixelRatio={1.5} />
    </div><div ref={ripplesRef} className={styles.ripples} aria-hidden="true" data-water-layer="click" /></>}
    <button type="button" className={styles.toggle} aria-label={label} title={label}
      aria-pressed={mode === "on"} disabled={mode === "static"}
      onClick={() => {
        memoryPreference = mode === "on" ? "off" : "on"
        try { window.localStorage.setItem(PREFERENCE_KEY, memoryPreference) } catch { /* Session preference still works. */ }
        window.dispatchEvent(new Event(PREFERENCE_EVENT))
      }}>
      <Waves className="h-5 w-5" aria-hidden="true" />
    </button>
  </>
}
