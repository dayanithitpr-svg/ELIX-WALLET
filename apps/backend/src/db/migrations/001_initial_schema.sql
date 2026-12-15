-- =============================================================================
-- AEGIS MULTI-CHAIN CRYPTO WALLET - INITIAL POSTGRESQL SCHEMA
-- =============================================================================
-- SECURITY RULE:
-- Seed phrases, mnemonics, and plaintext or server-decrypted private keys
-- MUST NEVER be stored in any database table. Only public addresses,
-- derivation metadata, and encrypted client-side backup hashes/metadata
-- are stored.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. users (Optional Google / Email authentication; never controls private keys)
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(255) UNIQUE,
  google_sub VARCHAR(255) UNIQUE,
  display_name VARCHAR(120),
  avatar_url TEXT,
  auth_provider VARCHAR(32) NOT NULL DEFAULT 'local', -- 'local' | 'google' | 'email'
  password_hash TEXT,
  preferred_fiat VARCHAR(8) NOT NULL DEFAULT 'USD',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. user_sessions
CREATE TABLE IF NOT EXISTS user_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  refresh_token_hash VARCHAR(128) NOT NULL,
  device_name VARCHAR(120),
  ip_address INET,
  user_agent TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id);

-- 3. wallets_metadata (Strictly public metadata; zero key material)
CREATE TABLE IF NOT EXISTS wallets_metadata (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  wallet_fingerprint VARCHAR(64) NOT NULL, -- SHA-256 of primary public address set
  label VARCHAR(120) NOT NULL DEFAULT 'Main Wallet',
  wallet_type VARCHAR(32) NOT NULL DEFAULT 'hd_mnemonic', -- 'hd_mnemonic' | 'watch_only'
  backup_verified BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wallets_fingerprint ON wallets_metadata(wallet_fingerprint);

-- 4. wallet_accounts_metadata
CREATE TABLE IF NOT EXISTS wallet_accounts_metadata (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id UUID NOT NULL REFERENCES wallets_metadata(id) ON DELETE CASCADE,
  account_index INTEGER NOT NULL CHECK (account_index >= 0),
  label VARCHAR(120) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (wallet_id, account_index)
);

-- 5. supported_networks
CREATE TABLE IF NOT EXISTS supported_networks (
  id VARCHAR(40) PRIMARY KEY, -- 'ethereum', 'bsc', 'polygon', 'arbitrum', 'optimism', 'avalanche', 'bitcoin', 'solana', etc.
  name VARCHAR(80) NOT NULL,
  family VARCHAR(16) NOT NULL CHECK (family IN ('evm', 'bitcoin', 'solana')),
  chain_id BIGINT,
  native_symbol VARCHAR(16) NOT NULL,
  native_decimals SMALLINT NOT NULL,
  explorer_url TEXT NOT NULL,
  is_testnet BOOLEAN NOT NULL DEFAULT FALSE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. wallet_addresses
CREATE TABLE IF NOT EXISTS wallet_addresses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES wallet_accounts_metadata(id) ON DELETE CASCADE,
  network_family VARCHAR(16) NOT NULL CHECK (network_family IN ('evm', 'bitcoin', 'solana')),
  address VARCHAR(128) NOT NULL,
  derivation_path VARCHAR(64) NOT NULL,
  is_testnet BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (account_id, network_family, is_testnet)
);
CREATE INDEX IF NOT EXISTS idx_wallet_addresses_address ON wallet_addresses(address);

-- 7. supported_assets
CREATE TABLE IF NOT EXISTS supported_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  network_id VARCHAR(40) NOT NULL REFERENCES supported_networks(id) ON DELETE CASCADE,
  contract_address VARCHAR(128), -- NULL for native asset
  symbol VARCHAR(24) NOT NULL,
  name VARCHAR(80) NOT NULL,
  decimals SMALLINT NOT NULL,
  coingecko_id VARCHAR(80),
  logo_uri TEXT,
  is_native BOOLEAN NOT NULL DEFAULT FALSE,
  is_verified BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_supported_assets_unique
  ON supported_assets(network_id, COALESCE(contract_address, 'NATIVE'));

-- 8. portfolio_cache
CREATE TABLE IF NOT EXISTS portfolio_cache (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_address VARCHAR(128) NOT NULL,
  network_id VARCHAR(40) NOT NULL REFERENCES supported_networks(id) ON DELETE CASCADE,
  contract_address VARCHAR(128),
  symbol VARCHAR(24) NOT NULL,
  raw_balance NUMERIC(78, 0) NOT NULL DEFAULT 0,
  formatted_balance NUMERIC(38, 18) NOT NULL DEFAULT 0,
  price_usd NUMERIC(24, 8),
  price_inr NUMERIC(24, 8),
  value_usd NUMERIC(24, 8),
  value_inr NUMERIC(24, 8),
  provider VARCHAR(64) NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_portfolio_cache_addr_net ON portfolio_cache(wallet_address, network_id);

-- 9. transaction_metadata
CREATE TABLE IF NOT EXISTS transaction_metadata (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tx_hash VARCHAR(128) NOT NULL,
  network_id VARCHAR(40) NOT NULL REFERENCES supported_networks(id) ON DELETE CASCADE,
  wallet_address VARCHAR(128) NOT NULL,
  tx_type VARCHAR(32) NOT NULL, -- 'send' | 'receive' | 'swap' | 'bridge' | 'approval' | 'contract_call'
  status VARCHAR(24) NOT NULL,  -- 'pending' | 'confirming' | 'confirmed' | 'failed'
  from_address VARCHAR(128) NOT NULL,
  to_address VARCHAR(128) NOT NULL,
  amount NUMERIC(38, 18) NOT NULL DEFAULT 0,
  symbol VARCHAR(24) NOT NULL,
  fee_native NUMERIC(38, 18),
  block_number BIGINT,
  explorer_url TEXT NOT NULL,
  note TEXT,
  tx_timestamp TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tx_hash, network_id)
);
CREATE INDEX IF NOT EXISTS idx_tx_metadata_wallet ON transaction_metadata(wallet_address, network_id);

-- 10. swap_orders
CREATE TABLE IF NOT EXISTS swap_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_address VARCHAR(128) NOT NULL,
  network_id VARCHAR(40) NOT NULL REFERENCES supported_networks(id) ON DELETE CASCADE,
  provider VARCHAR(32) NOT NULL, -- '0x' | '1inch' | 'jupiter'
  sell_token VARCHAR(128) NOT NULL,
  buy_token VARCHAR(128) NOT NULL,
  sell_amount_base_units VARCHAR(128) NOT NULL,
  expected_buy_amount_base_units VARCHAR(128) NOT NULL,
  min_buy_amount_base_units VARCHAR(128) NOT NULL,
  slippage_bps INTEGER NOT NULL,
  tx_hash VARCHAR(128),
  status VARCHAR(24) NOT NULL DEFAULT 'quoted', -- 'quoted' | 'submitted' | 'confirmed' | 'failed'
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 11. bridge_orders
CREATE TABLE IF NOT EXISTS bridge_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_address VARCHAR(128) NOT NULL,
  from_network_id VARCHAR(40) NOT NULL REFERENCES supported_networks(id),
  to_network_id VARCHAR(40) NOT NULL REFERENCES supported_networks(id),
  provider VARCHAR(32) NOT NULL DEFAULT 'lifi',
  tool_name VARCHAR(64),
  from_token_address VARCHAR(128) NOT NULL,
  to_token_address VARCHAR(128) NOT NULL,
  from_amount_base_units VARCHAR(128) NOT NULL,
  expected_to_amount_base_units VARCHAR(128) NOT NULL,
  source_tx_hash VARCHAR(128),
  destination_tx_hash VARCHAR(128),
  status VARCHAR(32) NOT NULL DEFAULT 'quoted', -- 'quoted' | 'pending' | 'done' | 'failed'
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 12. buy_sell_orders
CREATE TABLE IF NOT EXISTS buy_sell_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_address VARCHAR(128) NOT NULL,
  provider VARCHAR(32) NOT NULL, -- 'transak' | 'moonpay'
  provider_order_id VARCHAR(128),
  order_mode VARCHAR(16) NOT NULL CHECK (order_mode IN ('buy', 'sell')),
  fiat_currency VARCHAR(8) NOT NULL,
  fiat_amount NUMERIC(18, 2),
  crypto_currency VARCHAR(24) NOT NULL,
  crypto_amount NUMERIC(38, 18),
  network_id VARCHAR(40) NOT NULL REFERENCES supported_networks(id),
  kyc_status VARCHAR(32) NOT NULL DEFAULT 'pending',
  order_status VARCHAR(32) NOT NULL DEFAULT 'initiated',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 13. api_provider_settings
CREATE TABLE IF NOT EXISTS api_provider_settings (
  provider_key VARCHAR(64) PRIMARY KEY,
  category VARCHAR(32) NOT NULL,
  display_name VARCHAR(80) NOT NULL,
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  is_configured BOOLEAN NOT NULL DEFAULT FALSE,
  priority INTEGER NOT NULL DEFAULT 1,
  rate_limit_rpm INTEGER,
  timeout_ms INTEGER NOT NULL DEFAULT 10000,
  last_health_status VARCHAR(32) NOT NULL DEFAULT 'unknown',
  last_checked_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 14. security_audit_logs (Strictly scrubbed: NO secrets, seeds, or keys)
CREATE TABLE IF NOT EXISTS security_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  wallet_address VARCHAR(128),
  event_type VARCHAR(64) NOT NULL,
  severity VARCHAR(16) NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
  ip_address INET,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_security_audit_logs_created ON security_audit_logs(created_at DESC);

-- Watchlist & Price Alerts (supporting Market features)
CREATE TABLE IF NOT EXISTS price_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_fingerprint VARCHAR(64) NOT NULL,
  coin_id VARCHAR(80) NOT NULL,
  symbol VARCHAR(24) NOT NULL,
  target_price_usd NUMERIC(24, 8) NOT NULL,
  condition VARCHAR(8) NOT NULL CHECK (condition IN ('above', 'below')),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  triggered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed supported_networks
INSERT INTO supported_networks (id, name, family, chain_id, native_symbol, native_decimals, explorer_url, is_testnet)
VALUES
  ('ethereum', 'Ethereum Mainnet', 'evm', 1, 'ETH', 18, 'https://etherscan.io', FALSE),
  ('bsc', 'BNB Smart Chain', 'evm', 56, 'BNB', 18, 'https://bscscan.com', FALSE),
  ('polygon', 'Polygon PoS', 'evm', 137, 'POL', 18, 'https://polygonscan.com', FALSE),
  ('arbitrum', 'Arbitrum One', 'evm', 42161, 'ETH', 18, 'https://arbiscan.io', FALSE),
  ('optimism', 'Optimism', 'evm', 10, 'ETH', 18, 'https://optimistic.etherscan.io', FALSE),
  ('avalanche', 'Avalanche C-Chain', 'evm', 43114, 'AVAX', 18, 'https://snowtrace.io', FALSE),
  ('bitcoin', 'Bitcoin Mainnet', 'bitcoin', NULL, 'BTC', 8, 'https://mempool.space', FALSE),
  ('solana', 'Solana Mainnet', 'solana', NULL, 'SOL', 9, 'https://solscan.io', FALSE),
  ('sepolia', 'Ethereum Sepolia', 'evm', 11155111, 'ETH', 18, 'https://sepolia.etherscan.io', TRUE),
  ('bitcoin-testnet', 'Bitcoin Testnet', 'bitcoin', NULL, 'tBTC', 8, 'https://mempool.space/testnet', TRUE),
  ('solana-devnet', 'Solana Devnet', 'solana', NULL, 'SOL', 9, 'https://solscan.io', TRUE)
ON CONFLICT (id) DO NOTHING;
