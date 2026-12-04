import "server-only"
import { getPremiumSubscription, withPremiumBrandTransaction, PremiumStoreError, type PremiumScope } from "@/lib/premium/store"
import { paymentStorePool } from "@/lib/payment-store"
import { importKeywords, WORD_LIMIT, type KeywordEntry } from "./vocabulary"

let schema: Promise<void> | undefined
const ensureSchema = () => schema ??= paymentStorePool().query(`
  SELECT pg_advisory_xact_lock(hashtextextended('geo_premium_vocabulary_schema',0));
  CREATE TABLE IF NOT EXISTS geo_premium_vocabulary (
    owner_user_id text NOT NULL, client_id text NOT NULL, entries jsonb NOT NULL,
    PRIMARY KEY(owner_user_id,client_id))`).then(() => undefined).catch(error => { schema = undefined; throw error })

export async function readBrandKeywords(scope: PremiumScope): Promise<KeywordEntry[]> {
  if ((await getPremiumSubscription(scope))?.status !== "active") throw new PremiumStoreError("INACTIVE", "需要有效的品牌高级版")
  await ensureSchema()
  const result = await paymentStorePool().query("SELECT entries FROM geo_premium_vocabulary WHERE owner_user_id=$1 AND client_id=$2", [scope.ownerUserId, scope.clientId])
  return result.rows[0]?.entries || []
}

export async function addBrandKeywords(scope: PremiumScope, raw: string) {
  let incoming: KeywordEntry[]
  try { incoming = importKeywords(raw) } catch (error) {
    throw new PremiumStoreError("INVALID_INPUT", error instanceof Error ? error.message : "词库格式有误")
  }
  await ensureSchema()
  return withPremiumBrandTransaction(scope, async db => {
    const key = [scope.ownerUserId, scope.clientId]
    const active = await db.query("SELECT 1 FROM geo_premium_subscriptions WHERE owner_user_id=$1 AND client_id=$2 AND started_at<=now() AND (expires_at IS NULL OR expires_at>now())", key)
    if (!active.rowCount) throw new PremiumStoreError("INACTIVE", "需要有效的品牌高级版")
    const { rows } = await db.query<{entries: KeywordEntry[]}>("SELECT entries FROM geo_premium_vocabulary WHERE owner_user_id=$1 AND client_id=$2", key)
    const entries = rows[0]?.entries || []
    const previous = new Set(entries.map(item => item.term.toLowerCase()))
    const append = incoming.filter(item => !previous.has(item.term.toLowerCase()))
    if (entries.length + append.length > WORD_LIMIT) throw new PremiumStoreError("INVALID_INPUT", "超过单品牌 5,000 词上限，本次导入未保存")
    if (append.length) await db.query(`INSERT INTO geo_premium_vocabulary(owner_user_id,client_id,entries) VALUES($1,$2,$3::jsonb)
      ON CONFLICT(owner_user_id,client_id) DO UPDATE SET entries=EXCLUDED.entries`, [...key, JSON.stringify([...entries,...append])])
    return { added: append.length, total: entries.length + append.length }
  })
}
