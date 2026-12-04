// A receipt locates one turn. The server separately requires the signed visitor.
// Keep only the opaque ID, with a 24-hour browser expiry.
const lifetime = 24 * 60 * 60
const validId = /^[A-Za-z0-9_-]{8,128}$/

function cookieReceipt() {
  return document.cookie.match(/(?:^|;\s*)geo_public_receipt=([A-Za-z0-9_-]{8,128})(?:;|$)/)?.[1] ?? null
}

export function readReceipt(siteId: string): string | null {
  try {
    const turn = JSON.parse(sessionStorage.getItem("geo-public-turn:" + siteId) || "null")
    // Also recover a tab opened before the receipt-only client was installed.
    if (typeof turn?.requestId === "string" && validId.test(turn.requestId)
      && (turn.expiresAt > Date.now() || (turn.expiresAt == null && typeof turn.question === "string"))) return turn.requestId
  } catch { /* Browser storage can be disabled. */ }
  try { return cookieReceipt() } catch { return null }
}

export function saveReceipt(siteId: string, id: string, clear = false) {
  const key = "geo-public-turn:" + siteId
  try {
    if (clear) sessionStorage.removeItem(key)
    else sessionStorage.setItem(key, JSON.stringify({ requestId: id, expiresAt: Date.now() + lifetime * 1000 }))
  } catch { /* The in-memory receipt still works for this page. */ }
  try {
    // Clearing an older tab must not erase a newer tab's last receipt.
    if (!clear || cookieReceipt() === id) {
      const secure = location.protocol === "https:" ? "; Secure" : ""
      const cookiePath = location.pathname.startsWith("/premium-public/") ? `/premium-public/${siteId}` : "/"
      document.cookie = `geo_public_receipt=${clear ? "" : id}; Path=${cookiePath}; Max-Age=${clear ? 0 : lifetime}; SameSite=Strict${secure}`
    }
  } catch { /* Persistence across browser restarts is optional. */ }
}
