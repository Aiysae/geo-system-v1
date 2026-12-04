// Previous production schema fixture: verifies migration without rewriting paid records.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
export async function checkLegacyMigration(db: Pool, ownerUserId: string) {
  const { ensurePremiumSchema, getPremiumSubscription } = await import('../../src/lib/premium/store')
  await db.query(`CREATE TABLE IF NOT EXISTS geo_premium_subscriptions (
  id UUID PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  contract_ref TEXT NOT NULL,
  payment_reference TEXT NOT NULL,
  terms_version TEXT NOT NULL CHECK (terms_version IN ('signed-9300','signed-supplement')),
  paid_cents INTEGER NOT NULL CHECK (paid_cents = 930000),
  verified_by_user_id TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
  expires_at TIMESTAMPTZ,
  pricing_version TEXT NOT NULL DEFAULT 'premium-9300-v1',
  public_daily_limit INTEGER NOT NULL DEFAULT 300 CHECK (public_daily_limit >= 0),
  public_concurrency_limit INTEGER NOT NULL DEFAULT 5 CHECK (public_concurrency_limit > 0),
  CHECK (expires_at IS NULL OR (terms_version = 'signed-supplement' AND expires_at > started_at)),
  UNIQUE (id, owner_user_id, client_id)
);
CREATE INDEX IF NOT EXISTS geo_premium_scope_start
  ON geo_premium_subscriptions (owner_user_id, client_id, started_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS geo_premium_contract_once
  ON geo_premium_subscriptions (lower(contract_ref));
CREATE UNIQUE INDEX IF NOT EXISTS geo_premium_bank_receipt_once
  ON geo_premium_subscriptions (lower(payment_reference));

CREATE TABLE IF NOT EXISTS geo_premium_balances (
  subscription_id UUID NOT NULL REFERENCES geo_premium_subscriptions(id),
  resource TEXT NOT NULL CHECK (resource IN ('credits','news','commercial')),
  granted INTEGER NOT NULL CHECK (granted >= 0),
  held INTEGER NOT NULL DEFAULT 0 CHECK (held >= 0),
  spent INTEGER NOT NULL DEFAULT 0 CHECK (spent >= 0),
  CHECK (held + spent <= granted),
  PRIMARY KEY (subscription_id, resource)
);

`)
  const id = randomUUID()
  await db.query(`INSERT INTO geo_premium_subscriptions
    (id,owner_user_id,client_id,contract_ref,payment_reference,terms_version,paid_cents,verified_by_user_id)
    VALUES ($1,$2,'legacy','LEGACY-CONTRACT','LEGACY-BANK','signed-9300',930000,$2)`,[id,ownerUserId])
  await db.query(`INSERT INTO geo_premium_balances (subscription_id,resource,granted,spent) VALUES
    ($1,'credits',60000,13),($1,'news',200,2),($1,'commercial',7200,3)`,[id])
  const before=await getPremiumSubscription({ownerUserId,clientId:'legacy'})
  await ensurePremiumSchema()
  const after=await getPremiumSubscription({ownerUserId,clientId:'legacy'})
  assert.deepEqual(after,before)
  assert.equal(after!.activationKind,'paid-contract')
  assert.equal(after!.balances.credits.available,59987)
  await assert.rejects(db.query('UPDATE geo_premium_subscriptions SET paid_cents=0 WHERE id=$1',[id]),
    (error: unknown) => !!error && typeof error==='object' && 'code' in error && error.code==='23514')
}
