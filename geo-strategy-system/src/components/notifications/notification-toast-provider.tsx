"use client"

import Link from "next/link"
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useReducer,
  useRef,
  type MouseEventHandler,
  type ReactNode,
} from "react"
import { createPortal } from "react-dom"
import { ChevronDown, X } from "lucide-react"
import style from "./notification-toast.module.css"

type NotificationToast = {
  id: string
  context: string
  title: string
  body: string
  detail?: string
  icon: ReactNode
  iconClassName?: string
  href?: string
  actionLabel?: string
  onAction?: MouseEventHandler<HTMLAnchorElement>
}

type ToastEntry = NotificationToast & { source: string }
type ToastState = { items: ToastEntry[]; expanded: boolean }
type ToastAction =
  | { type: "add"; source: string; items: NotificationToast[] }
  | { type: "dismiss"; source: string; id?: string }
  | { type: "clear" }
  | { type: "toggle" }

function toastReducer(state: ToastState, action: ToastAction): ToastState {
  if (action.type === "clear") return { items: [], expanded: false }
  if (action.type === "toggle") return { ...state, expanded: !state.expanded }
  if (action.type === "dismiss") {
    const items = state.items.filter(item => item.source !== action.source
      || (action.id !== undefined && item.id !== action.id))
    return { items, expanded: items.length > 1 && state.expanded }
  }
  const incoming = new Map(action.items.map(item => [item.id, item]))
  const items = [
    ...Array.from(incoming.values(), item => ({ ...item, source: action.source })),
    ...state.items.filter(item => item.source !== action.source || !incoming.has(item.id)),
  ]
  return { items, expanded: state.items.length > 0 && state.expanded }
}

type ToastContextValue = {
  add: (source: string, items: NotificationToast[]) => void
  dismiss: (source: string, id?: string) => void
}

const ToastContext = createContext<ToastContextValue | null>(null)

export function useNotificationToasts(source: string) {
  const context = useContext(ToastContext)
  if (!context) throw new Error("NotificationToastProvider is required")
  const { add, dismiss } = context
  const activeSource = useRef<string | null>(null)
  const pushToasts = useCallback((items: NotificationToast[]) => {
    if (items.length && activeSource.current === source) add(source, items)
  }, [add, source])
  const dismissToast = useCallback((id: string) => dismiss(source, id), [dismiss, source])

  // A source's callbacks and reminders belong to the page/account that created them.
  useEffect(() => {
    activeSource.current = source
    return () => {
      activeSource.current = null
      dismiss(source)
    }
  }, [dismiss, source])

  return { pushToasts, dismissToast }
}

export function NotificationToastProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(toastReducer, { items: [], expanded: false })
  const listId = useId()
  const add = useCallback((source: string, items: NotificationToast[]) => {
    dispatch({ type: "add", source, items })
  }, [])
  const dismiss = useCallback((source: string, id?: string) => {
    dispatch({ type: "dismiss", source, id })
  }, [])
  const context = useMemo(() => ({ add, dismiss }), [add, dismiss])
  const { items, expanded } = state
  const count = items.length
  const visibleItems = expanded ? items : items.slice(0, 1)

  return (
    <ToastContext.Provider value={context}>
      {children}
      {count > 0 ? createPortal(
        <div className={style.viewport} data-water-surface="quiet-overlay">
          <section
            className={`${style.stack} ${count > 1 && !expanded ? style.stacked : ""}`}
            data-notification-stack=""
            data-count={count}
            data-expanded={expanded}
            aria-label="消息提醒"
            onKeyDown={event => {
              if (event.key !== "Escape") return
              event.stopPropagation()
              dispatch({ type: "clear" })
            }}
          >
            <div className={style.card}>
              <div className={style.header}>
                <span className={style.appName}>势途 GEO</span>
                <span className={style.count} role="status" aria-live="polite" aria-atomic="true">
                  {count} 条消息
                </span>
                {count > 1 ? (
                  <button
                    type="button"
                    className={style.disclosure}
                    aria-expanded={expanded}
                    aria-controls={listId}
                    aria-label={expanded ? "收起消息" : `展开 ${count} 条消息`}
                    onClick={() => dispatch({ type: "toggle" })}
                  >
                    {expanded ? "收起" : "展开"}
                    <ChevronDown className={expanded ? style.chevronUp : ""} aria-hidden="true" />
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => dispatch({ type: "clear" })}
                  className={style.close}
                  aria-label="关闭全部消息提醒"
                  title="关闭全部消息提醒"
                >
                  <X aria-hidden="true" />
                </button>
              </div>
              <div id={listId} className={`${style.items} ${expanded ? style.expanded : ""}`}>
                {visibleItems.map(item => (
                  <article key={`${item.source}:${item.id}`} className={style.item} data-notification-item="">
                    <div className={style.row}>
                      <span className={`${style.icon} ${item.iconClassName || ""}`} aria-hidden="true">{item.icon}</span>
                      <div className={style.content}>
                        <p className={style.context}>{item.context}</p>
                        <p className={style.title} title={item.title}>{item.title}</p>
                        <p className={style.body}>{item.body}</p>
                        {item.detail ? <p className={style.detail}>{item.detail}</p> : null}
                        {item.href ? (
                          <div className={style.actions}>
                            <Link
                              href={item.href}
                              className={style.action}
                              onClick={event => {
                                dismiss(item.source, item.id)
                                item.onAction?.(event)
                              }}
                            >
                              {item.actionLabel || "查看详情"}
                            </Link>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          </section>
        </div>,
        document.body,
      ) : null}
    </ToastContext.Provider>
  )
}
