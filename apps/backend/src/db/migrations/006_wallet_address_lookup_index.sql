CREATE INDEX IF NOT EXISTS idx_wallet_addresses_family_testnet_lower
  ON wallet_addresses (network_family, is_testnet, LOWER(address));
