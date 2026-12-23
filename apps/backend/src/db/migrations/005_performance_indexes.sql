-- =============================================================================
-- 005_performance_indexes.sql
-- Additive indexes for fast per-network, case-insensitive EVM address, and
-- user-scoped transaction history pagination/sorting.
-- =============================================================================

CREATE INDEX IF NOT EXISTS idx_tx_metadata_net_ts
  ON transaction_metadata (network_id, tx_timestamp DESC NULLS LAST, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_tx_metadata_lower_wallet
  ON transaction_metadata (network_id, LOWER(wallet_address));

CREATE INDEX IF NOT EXISTS idx_tx_metadata_lower_from
  ON transaction_metadata (network_id, LOWER(from_address));

CREATE INDEX IF NOT EXISTS idx_tx_metadata_lower_to
  ON transaction_metadata (network_id, LOWER(to_address));

CREATE INDEX IF NOT EXISTS idx_tx_metadata_user_ts
  ON transaction_metadata (user_id, tx_timestamp DESC NULLS LAST, created_at DESC);
