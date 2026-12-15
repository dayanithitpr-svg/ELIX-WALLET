-- =============================================================================
-- AEGIS WALLET - MIGRATION 002: API HEALTH TELEMETRY & MARKET PRICE CACHE
-- =============================================================================

ALTER TABLE api_provider_settings
  ADD COLUMN IF NOT EXISTS last_successful_check TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS response_time_ms INTEGER,
  ADD COLUMN IF NOT EXISTS last_error TEXT;

CREATE TABLE IF NOT EXISTS price_cache (
  coin_id VARCHAR(80) PRIMARY KEY,
  symbol VARCHAR(24) NOT NULL,
  price_usd NUMERIC(24, 8),
  price_inr NUMERIC(24, 8),
  change_24h_pct NUMERIC(12, 4),
  provider VARCHAR(64) NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
