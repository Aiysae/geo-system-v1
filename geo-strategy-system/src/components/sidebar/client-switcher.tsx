"use client"

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react"
import { Check, ChevronDown } from "lucide-react"
import { MODULE_ICONS } from "@/components/ui/module-icon"
import { getClientSubjectType } from "@/lib/analysis-subject"
import type { ClientCatalogEntry } from "@/lib/client-access-catalog"
import type { WorkspaceBrand } from "@/lib/premium/workspace-navigation"
import { buildWorkspaceResultUrl } from "@/lib/workspace-navigation"
import type { WorkspaceAccountAccess } from "@/types"
import styles from "./client-switcher.module.css"

type ClientChoice = WorkspaceBrand & Pick<ClientCatalogEntry, "sourceType" | "teamId" | "teamName">

const choiceKey = (choice: ClientChoice) => `${choice.teamId || "personal"}:${choice.id}`

export function ClientSwitcher({ client, access, brands, onBrandChange, onCloseSidebar }: {
  client: WorkspaceBrand | null
  access: WorkspaceAccountAccess
  brands?: readonly WorkspaceBrand[]
  onBrandChange?: (clientId: string) => void
  onCloseSidebar?: () => void
}) {
  const listId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const keyboardOpen = useRef(false)
  const openedByHover = useRef(false)
  const [open, setOpen] = useState(false)
  const [instant, setInstant] = useState(false)
  const [catalog, setCatalog] = useState<ClientChoice[] | null>(null)
  const [loadState, setLoadState] = useState<"idle" | "loading" | "ready" | "error">("idle")
  const [retry, setRetry] = useState(0)

  const currentTeamId = access.mode === "team" ? access.teamId : undefined
  const choices = catalog ?? (brands?.length ? brands : client ? [client] : []).map(brand => ({
    ...brand,
    sourceType: currentTeamId ? "team" as const : "personal" as const,
    teamId: currentTeamId,
    teamName: access.teamName,
  }))
  const groups = new Map<string, { label: string; choices: ClientChoice[] }>()
  const personal = choices.filter(choice => choice.sourceType === "personal")
  if (personal.length) groups.set("personal", { label: "个人创建", choices: personal })
  for (const choice of choices.filter(choice => choice.sourceType === "team")) {
    const key = choice.teamId || "team"
    if (!groups.has(key)) groups.set(key, { label: `团队共享 · ${choice.teamName || "团队空间"}`, choices: [] })
    groups.get(key)!.choices.push(choice)
  }
  const selectedKey = `${currentTeamId || "personal"}:${client?.id || ""}`
  const SubjectIcon = client && getClientSubjectType(client) === "person" ? MODULE_ICONS.accounts : MODULE_ICONS.brand

  function clearCloseTimer() {
    if (closeTimer.current) clearTimeout(closeTimer.current)
    closeTimer.current = null
  }

  function closeMenu(restoreFocus = false) {
    clearCloseTimer()
    keyboardOpen.current = false
    openedByHover.current = false
    setOpen(false)
    if (restoreFocus) triggerRef.current?.focus()
  }

  function openMenu(fromKeyboard = false, fromHover = false) {
    clearCloseTimer()
    keyboardOpen.current = fromKeyboard
    openedByHover.current = fromHover
    setInstant(fromKeyboard)
    setOpen(true)
    if (fromKeyboard) requestAnimationFrame(() => {
      const options = listRef.current?.querySelectorAll<HTMLButtonElement>("[role=option]")
      const selected = listRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
      ;(selected || options?.[0])?.focus()
    })
  }

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    async function loadCatalog() {
      setLoadState("loading")
      try {
        // This existing endpoint applies membership and client-share visibility.
        const response = await fetch("/api/account/clients", {
          cache: "no-store", credentials: "same-origin", signal: controller.signal,
        })
        const body = await response.json() as { clients?: ClientChoice[] }
        if (!response.ok || !Array.isArray(body.clients)) throw new Error("客户目录读取失败")
        if (controller.signal.aborted) return
        setCatalog(body.clients)
        setLoadState("ready")
      } catch {
        if (!controller.signal.aborted) setLoadState("error")
      }
    }
    void loadCatalog()
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener("pointerdown", dismissOutside)
    return () => {
      controller.abort()
      document.removeEventListener("pointerdown", dismissOutside)
    }
  }, [open, retry])

  useEffect(() => () => {
    if (closeTimer.current) clearTimeout(closeTimer.current)
  }, [])

  function handleKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" && open) {
      event.preventDefault()
      event.stopPropagation()
      setInstant(true)
      closeMenu(true)
      return
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return
    event.preventDefault()
    if (!open) {
      openMenu(true)
      return
    }
    keyboardOpen.current = true
    setInstant(true)
    const options = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>("[role=option]") || [])
    const index = options.findIndex(option => option === document.activeElement)
    const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1
      : event.key === "ArrowUp" ? (index - 1 + options.length) % options.length : (index + 1) % options.length
    options[next]?.focus()
  }

  function selectChoice(choice: ClientChoice) {
    closeMenu(true)
    if (choiceKey(choice) === selectedKey) return
    if (choice.sourceType === "personal" && access.mode === "standard" && onBrandChange) {
      onBrandChange(choice.id)
      return
    }
    // A new access scope must re-enter the session gate, rather than retaining
    // the current client's module permissions or cached workspace sections.
    window.location.assign(buildWorkspaceResultUrl({
      clientId: choice.id,
      teamId: choice.sourceType === "team" ? choice.teamId : undefined,
      view: "overview",
    }))
    onCloseSidebar?.()
  }

  return <div ref={rootRef} className={styles.root} data-open={open} data-instant={instant}
    onKeyDown={handleKeys}
    onFocus={clearCloseTimer}
    onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) closeMenu()
    }}
    onPointerEnter={event => {
      if (event.pointerType === "mouse" && window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
        if (open) clearCloseTimer()
        else openMenu(false, true)
      }
    }}
    onPointerLeave={event => {
      if (event.pointerType !== "mouse") return
      clearCloseTimer()
      if (keyboardOpen.current && rootRef.current?.contains(document.activeElement)) return
      closeTimer.current = setTimeout(() => closeMenu(), 180)
    }}>
    <button ref={triggerRef} type="button" className={styles.trigger} aria-label="切换当前客户"
      aria-haspopup="listbox" aria-expanded={open} aria-controls={listId}
      onClick={event => {
        if (event.detail === 0) {
          if (open && keyboardOpen.current) closeMenu(true)
          else openMenu(true)
        } else if (open && !openedByHover.current) closeMenu()
        else openMenu()
      }}>
      <SubjectIcon className={styles.subjectIcon} aria-hidden="true" />
      <span className={styles.currentName} title={client?.name || access.clientName}>{client?.name || access.clientName || "选择客户"}</span>
      <ChevronDown className={styles.chevron} aria-hidden="true" />
    </button>
    <div className={styles.corridor} inert={!open} aria-hidden={!open}>
      <div className={styles.panel}>
        <div ref={listRef} id={listId} role="listbox" aria-label="可访问的客户" className={styles.list} aria-busy={loadState === "loading"}>
          {Array.from(groups.entries()).map(([key, group]) => <div key={key} role="group" aria-label={group.label} className={styles.group}>
            <p className={styles.groupLabel} aria-hidden="true">{group.label}</p>
            {group.choices.map(choice => <button key={choiceKey(choice)} type="button" role="option" tabIndex={-1}
              aria-selected={choiceKey(choice) === selectedKey} className={styles.option}
              title={choice.name} onClick={() => selectChoice(choice)}>
              <span>{choice.name}</span>{choiceKey(choice) === selectedKey ? <Check aria-hidden="true" /> : null}
            </button>)}
          </div>)}
        </div>
        {loadState === "loading" ? <p className={styles.status} role="status">正在读取客户…</p> : null}
        {loadState === "error" ? <div className={styles.status} role="status">客户目录读取失败，<button type="button" onClick={() => setRetry(value => value + 1)}>重试</button></div> : null}
        {loadState === "ready" && !choices.length ? <p className={styles.status}>还没有可访问的客户</p> : null}
        <a href="/account?tab=clients" className={styles.manage}>管理客户</a>
      </div>
    </div>
  </div>
}
