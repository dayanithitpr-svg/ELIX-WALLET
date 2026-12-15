# ELIX WALLET — Multi-Chain Crypto Wallet

> One Wallet. Multiple Chains. Complete Control.

**ELIX WALLET** (`ELIX`) is a non-custodial, multi-chain cryptocurrency wallet built with TypeScript across mobile (React Native + Expo), web (React + Vite), and backend (Node.js + Express + WebSockets + PostgreSQL + Redis).

## Architecture

- **`packages/shared`**: Network metadata (all 8 mainnets + 3 testnets), Explorer URL builders, and shared TypeScript contracts.
- **`packages/wallet-core`**: Client-side BIP-39 mnemonic generation & verification, BIP-44 EVM (`m/44'/60'/0'/0/0`), BIP-84 Bitcoin Native SegWit (`m/84'/0'/0'/0/0`), SLIP-0010 Solana (`m/44'/501'/0'/0'`), AES-256-GCM + PBKDF2-SHA256 vault encryption, constant-time PIN verification, and local transaction signing (`viem`, `bitcoinjs-lib`, `@solana/web3.js`).
- **`packages/blockchain-adapters`**: Separate `EvmAdapter`, `BitcoinAdapter`, and `SolanaAdapter` with configurable primary & backup endpoints, balance & token retrieval, fee estimation, EVM transaction simulation & risk analysis, broadcast, status tracking, and explorer/indexer transaction history.
- **`apps/backend`**: Express REST + WebSocket server, CoinGecko USD/INR market engine, Portfolio aggregator, 0x/1inch/Jupiter swap router, LI.FI cross-chain bridge, Transak/MoonPay fiat on-ramp/off-ramp, Helmet/CORS/rate-limiting, non-custodial secret payload rejection, and secret-scrubbing audit logger.
- **`apps/web`**: Full React + TypeScript web dashboard covering all 21 wallet screens with dark/light theme, QR generation, and local vault encryption.
- **`apps/mobile`**: Expo React Native mobile app with iOS Keychain / Android Keystore (`expo-secure-store`), Face ID / Fingerprint (`expo-local-authentication`), QR scanner (`expo-camera`), and client-side signing.

## Documentation
- [API Provider Setup Guide](./docs/API_SETUP.md)
- [Build & Deployment Guide](./docs/DEPLOYMENT.md)
- [Database Migration](./apps/backend/src/db/migrations/001_initial_schema.sql)
