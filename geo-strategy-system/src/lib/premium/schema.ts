import { PREMIUM_ACTION_CREDITS } from "./pricing"

// Only server-defined action names and prices enter this CHECK.
const operationPriceCheck = [...PREMIUM_ACTION_CREDITS]
  .map(([action, credits]) => action === "keywordQuestionUnit" ? "(action='keywordQuestionUnit' AND credits BETWEEN 1 AND 600)"
    : action === "penetrationSlot" ? "(action='penetrationSlot' AND credits BETWEEN 1 AND 12600)"
    : `(action='${action}' AND credits=${credits})`).join(" OR ")

// One simple-query batch = one PostgreSQL transaction. Serialize cold starts
// from multiple web/worker processes before their first concurrent CREATE.
export const PREMIUM_SCHEMA_SQL = `
SELECT pg_advisory_xact_lock(hashtextextended('geo_premium_v1_schema', 0));

CREATE TABLE IF NOT EXISTS geo_premium_subscriptions (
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

-- Existing paid subscriptions retain their original amounts and references.
ALTER TABLE geo_premium_subscriptions
  ADD COLUMN IF NOT EXISTS activation_kind TEXT NOT NULL DEFAULT 'paid-contract',
  ADD COLUMN IF NOT EXISTS activation_note TEXT,
  ADD COLUMN IF NOT EXISTS activation_request_id TEXT;
DO $$ DECLARE old_check name;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='geo_premium_subscriptions'::regclass
                 AND conname='geo_premium_activation_kind_v1') THEN
    FOR old_check IN SELECT conname FROM pg_constraint
      WHERE conrelid='geo_premium_subscriptions'::regclass AND contype='c'
        AND (pg_get_constraintdef(oid) LIKE '%terms_version%' OR pg_get_constraintdef(oid) LIKE '%paid_cents%')
    LOOP
      EXECUTE format('ALTER TABLE geo_premium_subscriptions DROP CONSTRAINT %I', old_check);
    END LOOP;
    ALTER TABLE geo_premium_subscriptions
      ALTER COLUMN contract_ref DROP NOT NULL,
      ALTER COLUMN payment_reference DROP NOT NULL,
      ADD CONSTRAINT geo_premium_activation_kind_v1 CHECK (
        (activation_kind='paid-contract' AND terms_version IN ('signed-9300','signed-supplement')
          AND paid_cents=930000 AND contract_ref IS NOT NULL AND payment_reference IS NOT NULL
          AND activation_note IS NULL AND activation_request_id IS NULL)
        OR (activation_kind='internal' AND terms_version='internal' AND paid_cents=0
          AND contract_ref IS NULL AND payment_reference IS NULL AND activation_note IS NOT NULL
          AND length(btrim(activation_note)) BETWEEN 1 AND 500 AND activation_request_id IS NOT NULL)
      ),
      ADD CONSTRAINT geo_premium_expiry_v1 CHECK (expires_at IS NULL
        OR (terms_version IN ('signed-supplement','internal') AND expires_at > started_at));
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS geo_premium_internal_activation_once
  ON geo_premium_subscriptions (owner_user_id,client_id,activation_request_id)
  WHERE activation_kind='internal';

CREATE TABLE IF NOT EXISTS geo_premium_balances (
  subscription_id UUID NOT NULL REFERENCES geo_premium_subscriptions(id),
  resource TEXT NOT NULL CHECK (resource IN ('credits','news','commercial')),
  granted INTEGER NOT NULL CHECK (granted >= 0),
  held INTEGER NOT NULL DEFAULT 0 CHECK (held >= 0),
  spent INTEGER NOT NULL DEFAULT 0 CHECK (spent >= 0),
  CHECK (held + spent <= granted),
  PRIMARY KEY (subscription_id, resource)
);

CREATE TABLE IF NOT EXISTS geo_premium_operations (
  id UUID PRIMARY KEY,
  subscription_id UUID NOT NULL,
  owner_user_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  actor_key TEXT NOT NULL,
  request_id TEXT NOT NULL,
  input_digest TEXT NOT NULL CHECK (input_digest ~ '^[a-f0-9]{64}$'),
  action TEXT NOT NULL,
  credits INTEGER NOT NULL,
  pricing_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('reserved','settled','released')),
  result JSONB,
  budget_day DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
  finished_at TIMESTAMPTZ,
  CONSTRAINT geo_premium_operation_price_v6 CHECK (${operationPriceCheck}),
  CHECK ((status = 'settled') = (result IS NOT NULL)),
  CHECK (result IS NULL OR jsonb_typeof(result) = 'object'),
  CHECK ((status = 'reserved') = (finished_at IS NULL)),
  UNIQUE (owner_user_id, client_id, actor_key, request_id),
  FOREIGN KEY (subscription_id, owner_user_id, client_id)
    REFERENCES geo_premium_subscriptions (id, owner_user_id, client_id)
);
-- The first release created an unnamed two-action price constraint. Upgrade
-- existing databases without changing any prior operation, balance or receipt.
DO $$ DECLARE old_price_check name;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='geo_premium_operations'::regclass
                 AND conname='geo_premium_operation_price_v6') THEN
    SELECT conname INTO STRICT old_price_check FROM pg_constraint
    WHERE conrelid='geo_premium_operations'::regclass AND contype='c'
      AND pg_get_constraintdef(oid) LIKE '%public_text_answer%'
      AND pg_get_constraintdef(oid) LIKE '%standard_article%';
    EXECUTE format('ALTER TABLE geo_premium_operations DROP CONSTRAINT %I', old_price_check);
    ALTER TABLE geo_premium_operations ADD CONSTRAINT geo_premium_operation_price_v6 CHECK (${operationPriceCheck});
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS geo_premium_operation_history
  ON geo_premium_operations (owner_user_id, client_id, created_at DESC);
CREATE INDEX IF NOT EXISTS geo_premium_answer_day
  ON geo_premium_operations (owner_user_id, client_id, budget_day)
  WHERE action IN ('public_text_answer','employee_voice_answer') AND status <> 'released';
CREATE INDEX IF NOT EXISTS geo_premium_answer_pending
  ON geo_premium_operations (owner_user_id, client_id)
  WHERE action IN ('public_text_answer','employee_voice_answer') AND status = 'reserved';
ALTER TABLE geo_premium_operations ADD COLUMN IF NOT EXISTS job_handed_off BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS geo_premium_job_handoff ON geo_premium_operations (created_at,id)
  WHERE status='reserved' AND NOT job_handed_off AND actor_key LIKE 'workspace:%';
`
