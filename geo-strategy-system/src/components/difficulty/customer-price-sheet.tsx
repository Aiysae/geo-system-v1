"use client"
import { useEffect, useMemo, useState } from "react"
import { apiFetch, readApiJson } from "@/lib/api-fetch"
import { blankSheet, type Sheet } from "@/lib/difficulty/quote-presentation"
import { PricePaper } from "./quote-decision"
/** Customer accounts only receive the allowlisted version explicitly released for this tenant. */
export function CustomerPriceSheet({ clientId, brand }: { clientId: string; brand: string }) {
  const [sheet, setSheet] = useState<Sheet | null>(null),
    [error, setError] = useState(false),
    [retry, setRetry] = useState(0)
  const blank = useMemo(() => blankSheet(brand), [brand])
  useEffect(() => {
    const ctl = new AbortController()
    async function load() {
      try {
        const res = await apiFetch(
          "/api/difficulty-assessment/question-quotes?action=display&clientId=" +
            encodeURIComponent(clientId),
          { signal: ctl.signal, cache: "no-store" },
        )
        if (!res.ok) throw Error()
        const v = await readApiJson<{ sheet: Sheet | null }>(res)
        if (!ctl.signal.aborted) {
          setSheet(v.sheet || blank)
          setError(false)
        }
      } catch {
        if (!ctl.signal.aborted) setError(true)
      }
    }
    void load()
    return () => ctl.abort()
  }, [clientId, retry, blank])
  if (error)
    return (
      <section className="geo-section-panel p-5" role="alert">
        报价未载入。{" "}
        <button
          type="button"
          onClick={() => {
            setError(false)
            setRetry((i) => i + 1)
          }}
        >
          重试
        </button>
      </section>
    )
  if (!sheet)
    return (
      <div aria-busy="true" role="status" className="geo-section-panel p-5">
        正在读取报价…
      </div>
    )
  return <PricePaper sheet={sheet} />
}
