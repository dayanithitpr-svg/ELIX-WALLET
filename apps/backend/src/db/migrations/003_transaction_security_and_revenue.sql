-- =============================================================================
-- ELIX WALLET - MIGRATION 003: TRANSACTION OWNERSHIP & PLATFORM REVENUE LEDGER
-- =============================================================================
-- SECURITY & INTEGRITY:
-- - Strictly additive and non-destructive.
-- - Never stores private keys, seed phrases, or plaintext PINs.
-- - Platform fee collection and treasury configs remain disabled by default.
-- =============================================================================

ALTER TABLE transaction_metadata
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS wallet_id UUID REFERENCES wallets_metadata(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS chain_id BIGINT,
  ADD COLUMN IF NOT EXISTS token_identifier VARCHAR(128) NOT NULL DEFAULT 'native',
  ADD COLUMN IF NOT EXISTS platform_fee_amount NUMERIC(38, 18),
  ADD COLUMN IF NOT EXISTS platform_fee_asset VARCHAR(24),
  ADD COLUMN IF NOT EXISTS last_checked_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_tx_metadata_user_created
  ON transaction_metadata(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_tx_metadata_wallet_id_created
  ON transaction_metadata(wallet_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_tx_metadata_pending_status
  ON transaction_metadata(network_id, status)
  WHERE status IN ('pending', 'confirming');

CREATE TABLE IF NOT EXISTS platform_treasury_configs (
  network_id VARCHAR(40) PRIMARY KEY REFERENCES supported_networks(id) ON DELETE CASCADE,
  chain_id BIGINT,
  treasury_address VARCHAR(128) NOT NULL DEFAULT '',
  supported_fee_assets TEXT[] NOT NULL DEFAULT ARRAY['NATIVE']::TEXT[],
  fee_policy_version VARCHAR(32) NOT NULL DEFAULT 'v1.0.0',
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS platform_revenue_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  network_id VARCHAR(40) NOT NULL REFERENCES supported_networks(id),
  tx_hash VARCHAR(128) NOT NULL,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  wallet_address VARCHAR(128) NOT NULL,
  operation_type VARCHAR(32) NOT NULL CHECK (operation_type IN ('send', 'swap', 'bridge', 'fiat')),
  fee_amount NUMERIC(38, 18) NOT NULL CHECK (fee_amount >= 0),
  fee_asset VARCHAR(24) NOT NULL,
  treasury_recipient VARCHAR(128) NOT NULL,
  fee_policy_version VARCHAR(32) NOT NULL,
  collection_status VARCHAR(24) NOT NULL CHECK (
    collection_status IN ('pending', 'collected', 'failed', 'reconciled', 'reversed')
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (network_id, tx_hash, operation_type)
);

CREATE INDEX IF NOT EXISTS idx_revenue_ledger_status_created
  ON platform_revenue_ledger(collection_status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_revenue_ledger_network_asset
  ON platform_revenue_ledger(network_id, fee_asset, created_at DESC);
