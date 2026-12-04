import "server-only"
import { paymentStorePool } from "@/lib/payment-store"
import { ensurePremiumPublicSchema } from "@/lib/premium-public/sites"

let ready: Promise<void> | undefined
export function ensureSiteSchema(): Promise<void> {
  return (ready ??= ensurePremiumPublicSchema()
    .then(() =>
      paymentStorePool().query(`
    SELECT pg_advisory_xact_lock(hashtext('geo_premium_site_delivery_v1'));
    CREATE TABLE IF NOT EXISTS geo_premium_site_layouts (
      site_id TEXT PRIMARY KEY REFERENCES geo_premium_public_sites_v1(id),
      revision INTEGER NOT NULL, layout JSONB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS geo_premium_site_images (
      site_id TEXT NOT NULL REFERENCES geo_premium_public_sites_v1(id) ON DELETE CASCADE,
      asset_id TEXT NOT NULL CHECK(asset_id ~ '^amia_[a-f0-9]{32}$'),
      size_bytes INTEGER NOT NULL CHECK(size_bytes>0 AND size_bytes<=8388608),
      source_refs JSONB NOT NULL DEFAULT '[]'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(site_id,asset_id)
    );
    ALTER TABLE geo_premium_site_images ADD COLUMN IF NOT EXISTS source_refs JSONB NOT NULL DEFAULT '[]'::jsonb;
    CREATE TABLE IF NOT EXISTS geo_premium_site_builder_materials (
      site_id TEXT PRIMARY KEY REFERENCES geo_premium_public_sites_v1(id),
      site_revision INTEGER NOT NULL, sources JSONB NOT NULL,
      published_revision INTEGER, published_sources JSONB NOT NULL DEFAULT '[]',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE geo_premium_site_builder_materials ADD COLUMN IF NOT EXISTS published_revision INTEGER;
    ALTER TABLE geo_premium_site_builder_materials ADD COLUMN IF NOT EXISTS published_sources JSONB NOT NULL DEFAULT '[]';
    CREATE TABLE IF NOT EXISTS geo_premium_site_builder_drafts (
      site_id TEXT PRIMARY KEY REFERENCES geo_premium_public_sites_v1(id),
      version INTEGER NOT NULL CHECK(version>0), layout JSONB NOT NULL,
      sources JSONB NOT NULL DEFAULT '[]', field_sources JSONB NOT NULL DEFAULT '{}',
      published_version INTEGER, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS geo_premium_site_builder_jobs (
      id UUID PRIMARY KEY, site_id TEXT NOT NULL REFERENCES geo_premium_public_sites_v1(id),
      request_key TEXT NOT NULL, input_hash TEXT NOT NULL, base_version INTEGER NOT NULL,
      field TEXT CHECK(field IN ('intro','products','cases','about')),
      status TEXT NOT NULL CHECK(status IN ('generating','succeeded','failed')),
      sources JSONB NOT NULL, operation_id UUID NOT NULL UNIQUE REFERENCES geo_premium_operations(id),
      issue TEXT NOT NULL DEFAULT '', result_version INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE(site_id,request_key)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS geo_premium_site_builder_running ON geo_premium_site_builder_jobs(site_id)
      WHERE status='generating';
    CREATE INDEX IF NOT EXISTS geo_premium_site_builder_recovery ON geo_premium_site_builder_jobs(updated_at)
      WHERE status='generating';
    CREATE TABLE IF NOT EXISTS geo_premium_site_builder_publications (
      site_id TEXT PRIMARY KEY REFERENCES geo_premium_public_sites_v1(id),
      layout_revision INTEGER NOT NULL, draft_version INTEGER NOT NULL,
      site_revision INTEGER NOT NULL DEFAULT 0,
      sources JSONB NOT NULL, field_sources JSONB NOT NULL,
      published_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE geo_premium_site_builder_publications ADD COLUMN IF NOT EXISTS site_revision INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE IF NOT EXISTS geo_premium_site_domains (
      site_id TEXT PRIMARY KEY REFERENCES geo_premium_public_sites_v1(id),
      id UUID NOT NULL UNIQUE, hostname TEXT NOT NULL, token TEXT NOT NULL,
      verified_at TIMESTAMPTZ, checked_at TIMESTAMPTZ
    );
    CREATE UNIQUE INDEX IF NOT EXISTS geo_premium_verified_hostname ON geo_premium_site_domains(hostname)
      WHERE verified_at IS NOT NULL;
    CREATE TABLE IF NOT EXISTS geo_premium_site_deployments (
      site_id TEXT PRIMARY KEY REFERENCES geo_premium_public_sites_v1(id) ON DELETE CASCADE,
      hostname TEXT UNIQUE, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','live')),
      config_key TEXT NOT NULL, publication_revision INTEGER NOT NULL DEFAULT 0, check_id UUID NOT NULL,
      checks JSONB NOT NULL DEFAULT '[]', checked_at TIMESTAMPTZ, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS geo_premium_site_articles (
      id UUID PRIMARY KEY, site_id TEXT NOT NULL REFERENCES geo_premium_public_sites_v1(id),
      request_key TEXT NOT NULL, input_hash TEXT NOT NULL, origin TEXT NOT NULL,
      title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', body_hash TEXT, version INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL, sources JSONB NOT NULL DEFAULT '[]', operation_id UUID REFERENCES geo_premium_operations(id),
      issue TEXT NOT NULL DEFAULT '', scheduled_on DATE, published_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE(site_id, request_key), UNIQUE(site_id, body_hash), UNIQUE(site_id, id)
    );
    CREATE INDEX IF NOT EXISTS geo_premium_site_work ON geo_premium_site_articles(status, scheduled_on, updated_at);
    CREATE INDEX IF NOT EXISTS geo_premium_site_article_list ON geo_premium_site_articles(site_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS geo_premium_site_slots (
      site_id TEXT NOT NULL, business_date DATE NOT NULL, stage TEXT NOT NULL CHECK(stage IN ('generate','publish')),
      slot SMALLINT NOT NULL CHECK(slot BETWEEN 1 AND 5), article_id UUID NOT NULL,
      PRIMARY KEY(site_id, business_date, stage, slot), UNIQUE(site_id, stage, article_id),
      FOREIGN KEY(site_id, article_id) REFERENCES geo_premium_site_articles(site_id, id)
    );
    CREATE TABLE IF NOT EXISTS geo_premium_site_visits (
      id UUID PRIMARY KEY, owner_user_id TEXT NOT NULL, client_id TEXT NOT NULL, source TEXT NOT NULL,
      source_id TEXT NOT NULL, visitor_hash TEXT NOT NULL, entry TEXT NOT NULL,
      first_seen TIMESTAMPTZ NOT NULL DEFAULT now(), last_inquiry TIMESTAMPTZ, last_material TIMESTAMPTZ,
      contact TEXT, message TEXT, consent_at TIMESTAMPTZ, stage TEXT NOT NULL DEFAULT 'new',
      UNIQUE(owner_user_id, client_id, source, source_id, visitor_hash)
    );
    CREATE INDEX IF NOT EXISTS geo_premium_site_lead_list ON geo_premium_site_visits(owner_user_id, client_id, consent_at DESC)
  `),
    )
    .then(() => undefined)
    .catch((error) => {
      ready = undefined
      throw error
    }))
}
