import "server-only"
import { paymentStorePool } from "@/lib/payment-store"
import { releasePremiumOperationInTransaction, withPremiumBrandTransaction, type PremiumScope } from "@/lib/premium/store"
import { continueCard } from "./answers"
import { processOffice } from "./office"
import { newId, openCard } from "./store"

const running=new Set<string>()
// Called by the existing worker scan. The predicates and leases support multiple workers.
export async function runEmployeeMaintenance() {
  const db=paymentStorePool()
  const {rows:[tables]}=await db.query("SELECT to_regclass('geo_employee_upload_part') AS uploads,to_regclass('geo_employee_run') AS runs")
  if (tables.uploads) await db.query("DELETE FROM geo_employee_upload_part WHERE created_at<now()-interval '1 day'")
  if (!tables.runs || running.size>=3) return
  const {rows}=await db.query<{id:string;owner_user_id:string;client_id:string;actor_key:string;request_id:string;card_id:string|null}>(`
    SELECT o.id,o.owner_user_id,o.client_id,o.actor_key,o.request_id,r.input->>'cardId' AS card_id
    FROM geo_employee_run r JOIN geo_premium_operations o ON o.id=r.id
    WHERE o.status='reserved' AND (r.lease_until IS NULL OR r.lease_until<now()) ORDER BY o.created_at LIMIT 3`)
  for(const row of rows) {
    if(running.has(row.id)||running.size>=3)continue
    running.add(row.id)
    const scope:PremiumScope={ownerUserId:row.owner_user_id,clientId:row.client_id}
    void (async()=>{try {
      if (!row.card_id) await processOffice(scope,row.request_id)
      else if (await openCard(row.card_id)) await continueCard(row.card_id,row.actor_key,row.request_id)
      else await withPremiumBrandTransaction(scope,async tx=>{
        // Withdrawn/expired public entry: fence the stopped worker, then release only its undelivered hold.
        const claimed=await tx.query(`UPDATE geo_employee_run SET lease=$2,lease_until=NULL,speech=NULL,stage='{}',phase='入口已关闭'
          WHERE id=$1 AND (lease_until IS NULL OR lease_until<now())
          AND EXISTS(SELECT 1 FROM geo_premium_operations WHERE id=$1 AND status='reserved')`,[row.id,newId()])
        if(claimed.rowCount)await releasePremiumOperationInTransaction(tx,{scope,actorKey:row.actor_key,operationId:row.id})
      })
    } catch(e) {console.error("[employee-worker] recovery failed",row.id,e instanceof Error?e.name:"error")}
    finally {running.delete(row.id)}})()
  }
}
