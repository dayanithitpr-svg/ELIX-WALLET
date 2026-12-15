# ELIX WALLET — Complete API Provider Setup & Missing-Credentials Guide

> **ELIX WALLET (`ELIX`)** — Multi-Chain Crypto Wallet · *One Wallet. Multiple Chains. Complete Control.*

This application **never** uses mock balances, fake transaction history, or hardcoded prices. Every unconfigured integration displays `NOT CONFIGURED` / `API Not Configured` until credentials are added to `.env` (or `.env.development` / `.env.staging` / `.env.production`).

---

## Missing-Credentials Report (Default Clean Repository State)

| Provider | Required Env Variable(s) | Default Status |
| :--- | :--- | :--- |
| **PostgreSQL** | `DATABASE_URL` | Not running locally unless started via Docker/Postgres |
| **Redis** | `REDIS_URL` | Not running locally unless started via Docker/Redis |
| **Alchemy / QuickNode / Infura RPC** | `ETH_MAINNET_RPC_URL`, `BSC_MAINNET_RPC_URL`, `POLYGON_MAINNET_RPC_URL`, `ARBITRUM_MAINNET_RPC_URL`, `OPTIMISM_MAINNET_RPC_URL`, `AVALANCHE_MAINNET_RPC_URL`, `SOLANA_MAINNET_RPC_URL`, `ETH_SEPOLIA_RPC_URL` | `NOT CONFIGURED` (Required for EVM & Solana RPC) |
| **Etherscan V2** | `ETHERSCAN_V2_API_KEY` | `NOT CONFIGURED` (Required for EVM tx history) |
| **Helius** | `HELIUS_API_KEY` | `NOT CONFIGURED` (Optional; enhances Solana tx history) |
| **CoinGecko** | `COINGECKO_API_KEY`, `COINGECKO_API_TIER` | Public tier active (`free` without key; key recommended) |
| **0x Swap API v2** | `ZEROX_API_KEY` | `NOT CONFIGURED` (Required for 0x EVM swaps) |
| **1inch Swap API v6** | `ONEINCH_API_KEY` | `NOT CONFIGURED` (Alternative EVM swap provider) |
| **Jupiter Swap API v1** | `JUPITER_API_KEY` | `NOT CONFIGURED` (Required by `api.jup.ag/swap/v1`) |
| **LI.FI Bridge** | `LIFI_API_KEY` | Public tier active (key recommended for higher RPS) |
| **Transak** | `TRANSAK_API_KEY`, `TRANSAK_API_SECRET`, `TRANSAK_ENVIRONMENT` | `NOT CONFIGURED` (Staging mode by default) |
| **MoonPay** | `MOONPAY_API_KEY`, `MOONPAY_SECRET_KEY`, `MOONPAY_WEBHOOK_SECRET` | `NOT CONFIGURED` (Sandbox mode by default) |
| **Google OAuth** | `GOOGLE_OAUTH_CLIENT_ID`, `VITE_GOOGLE_CLIENT_ID`, `EXPO_PUBLIC_GOOGLE_CLIENT_ID` | `NOT CONFIGURED` (Optional account sign-in) |

---

## 1. Alchemy (EVM & Solana RPC + Enhanced Token Balances)
1. **Official Signup URL**: https://dashboard.alchemy.com/signup
2. **Create Account**: Sign up with email/GitHub and verify your account.
3. **Generate API Key**: Create a new App per network (Ethereum, Polygon, Arbitrum, Optimism, Solana, Sepolia) and copy the HTTPS RPC URL and API Key.
4. **Required Env Vars**: `ALCHEMY_API_KEY`, `ETH_MAINNET_RPC_URL`, `POLYGON_MAINNET_RPC_URL`, `ARBITRUM_MAINNET_RPC_URL`, `OPTIMISM_MAINNET_RPC_URL`, `SOLANA_MAINNET_RPC_URL`, `ETH_SEPOLIA_RPC_URL`.
5. **Supported Networks**: Ethereum (`1`), Polygon (`137`), Arbitrum (`42161`), Optimism (`10`), BNB/Avalanche (via QuickNode/dedicated), Solana, Sepolia (`11155111`).
6. **Required Permissions**: Standard JSON-RPC (`eth_chainId`, `eth_getBalance`, `eth_call`, `eth_sendRawTransaction`) + Token API (`alchemy_getTokenBalances`).
7. **Free Tier Limitations**: Compute Units (CU/month) and throughput limits apply per Alchemy Free plan; rate-limited with HTTP 429 on bursts.
8. **Production Config**: Configure distinct primary Alchemy URLs and non-Alchemy backup RPC URLs (`*_BACKUP_RPC_URL`); enforce domain/IP allowlists in Alchemy Dashboard.
9. **Test Connection**: Call `GET /api/health` and verify `rpc_ethereum` and `alchemy` report `CONNECTED`.

---

## 2. QuickNode (BSC, Avalanche, EVM & Solana Backup RPCs)
1. **Official Signup URL**: https://dashboard.quicknode.com/signup
2. **Create Account**: Register and select a plan.
3. **Generate API Key / Endpoint**: Click **Create Endpoint**, select chain (e.g., BNB Smart Chain Mainnet `56`, Avalanche C-Chain `43114`, Solana Mainnet), and copy the HTTPS endpoint URL.
4. **Required Env Vars**: `BSC_MAINNET_RPC_URL`, `AVALANCHE_MAINNET_RPC_URL`, `QUICKNODE_HEALTH_ENDPOINT`, or any `*_BACKUP_RPC_URL`.
5. **Supported Networks**: Ethereum, BSC, Polygon, Arbitrum, Optimism, Avalanche, Solana.
6. **Required Permissions**: JSON-RPC read/write + `eth_sendRawTransaction`.
7. **Free Tier Limitations**: Limited monthly API credits and requests/sec on Discover/Free tier.
8. **Production Config**: Enable token/referrer/IP authentication in QuickNode Security settings.
9. **Test Connection**: `GET /api/health` -> `quicknode` and `rpc_bsc`/`rpc_avalanche` show `CONNECTED`.

---

## 3. Bitcoin Esplora (Blockstream / Mempool.space)
1. **Official URLs**: https://blockstream.info/api and https://mempool.space/api (or self-hosted `electrs` / `esplora`).
2. **Create Account**: No account required for public endpoints; optional enterprise/self-hosted node recommended for high volume.
3. **Generate API Key**: None required for default Esplora URLs.
4. **Required Env Vars**: `BTC_ESPLORA_API_URL`, `BTC_ESPLORA_BACKUP_API_URL`, `BTC_TESTNET_ESPLORA_API_URL`.
5. **Supported Networks**: Bitcoin Mainnet (`bitcoin`) and Bitcoin Testnet (`bitcoin-testnet`).
6. **Required Permissions**: Public REST `GET /address/*`, `GET /fee-estimates`, `GET /blocks/tip/height`, `POST /tx`.
7. **Free Tier Limitations**: Public instances enforce rate limits (HTTP 429) under heavy polling.
8. **Production Config**: Run your own Esplora/Mempool backend or dedicated provider and set `BTC_ESPLORA_API_URL` + backup.
9. **Test Connection**: `GET /api/health` -> `bitcoin_esplora` and `rpc_bitcoin` show `CONNECTED`.

---

## 4. Helius (Solana RPC & Enhanced Transactions API)
1. **Official Signup URL**: https://dashboard.helius.dev/
2. **Create Account**: Sign up via email, wallet, or GitHub.
3. **Generate API Key**: Create a project in the Helius Dashboard and copy the API Key and Mainnet RPC URL (`https://mainnet.helius-rpc.com/?api-key=...`).
4. **Required Env Vars**: `HELIUS_API_KEY`, `SOLANA_MAINNET_RPC_URL`.
5. **Supported Networks**: Solana Mainnet (`mainnet-beta`) and Devnet.
6. **Required Permissions**: Standard Solana RPC + Enhanced Transactions `GET /v0/addresses/{address}/transactions`.
7. **Free Tier Limitations**: Monthly credit and RPS caps on Free tier.
8. **Production Config**: Keep `HELIUS_API_KEY` strictly on backend; configure `SOLANA_MAINNET_BACKUP_RPC_URL`.
9. **Test Connection**: `GET /api/health` -> `helius` and `solana_rpc` show `CONNECTED`.

---

## 5. Etherscan V2 (Unified Multichain EVM Transaction History)
1. **Official Signup URL**: https://etherscan.io/register
2. **Create Account**: Register and verify your email.
3. **Generate API Key**: Open **API Keys** in your Etherscan account dashboard -> **+ Add** -> copy the single V2 key.
4. **Required Env Vars**: `ETHERSCAN_V2_API_KEY`.
5. **Supported Networks**: Ethereum (`1`), BSC (`56`), Polygon (`137`), Arbitrum (`42161`), Optimism (`10`), Avalanche (`43114`), Sepolia (`11155111`) via `https://api.etherscan.io/v2/api?chainid={id}`.
6. **Required Permissions**: `account` (`txlist`) and `stats` (`ethprice`).
7. **Free Tier Limitations**: 5 calls/sec and daily call quota on Free tier; some L2s may require paid Etherscan V2 tiers depending on current Etherscan plan rules.
8. **Production Config**: Keep `ETHERSCAN_V2_API_KEY` server-side only.
9. **Test Connection**: `GET /api/health` -> `etherscan` shows `CONNECTED`.

---

## 6. CoinGecko (Real-Time USD & INR Market Data)
1. **Official Signup URL**: https://www.coingecko.com/en/api/pricing
2. **Create Account**: Register for a CoinGecko Developer account.
3. **Generate API Key**: Open Developer Dashboard -> create a **Demo** (free) or **Pro** API key.
4. **Required Env Vars**: `COINGECKO_API_KEY`, `COINGECKO_API_TIER` (`free` for `x-cg-demo-api-key`, `pro` for `x-cg-pro-api-key`).
5. **Supported Networks**: Market-wide coins & ERC-20/SPL platform token pricing.
6. **Required Permissions**: `/ping`, `/simple/price`, `/simple/token_price/{platform}`, `/coins/markets`, `/coins/{id}`, `/coins/{id}/market_chart`, `/search/trending`, `/search`.
7. **Free Tier Limitations**: Demo plan rate limits (typically ~30 calls/min and monthly call cap). Backend caches responses in Redis (`30s–120s`) to minimize calls.
8. **Production Config**: Use `COINGECKO_API_TIER=pro` with a Pro API key and Redis caching enabled.
9. **Test Connection**: `GET /api/health` -> `coingecko` shows `CONNECTED`; `GET /api/market/prices?ids=bitcoin` returns live USD & INR values.

---

## 7. 0x Swap API v2 (EVM DEX Aggregation)
1. **Official Signup URL**: https://dashboard.0x.org/
2. **Create Account**: Create a 0x Dashboard account.
3. **Generate API Key**: Create a new app/integration and copy the API key (`0x-api-key`). Backend automatically sends required header `0x-version: v2`.
4. **Required Env Vars**: `ZEROX_API_KEY`, `ENABLE_SWAP=true`.
5. **Supported Networks**: Ethereum (`1`), BSC (`56`), Polygon (`137`), Arbitrum (`42161`), Optimism (`10`), Avalanche (`43114`).
6. **Required Permissions**: Swap API v2 AllowanceHolder (`/swap/allowance-holder/quote`).
7. **Free Tier Limitations**: Monthly request/RPS caps per 0x Dashboard tier.
8. **Production Config**: Set `ENABLE_MAINNET_TRANSACTIONS=true` and `ENABLE_SWAP=true`.
9. **Test Connection**: `GET /api/health` -> `zerox` shows `CONNECTED`.

---

## 8. 1inch Swap API v6 (EVM DEX Aggregation Alternative)
1. **Official Signup URL**: https://portal.1inch.dev/
2. **Create Account**: Register on the 1inch Developer Portal.
3. **Generate API Key**: Create an application and copy the Bearer token.
4. **Required Env Vars**: `ONEINCH_API_KEY`, `ENABLE_SWAP=true`.
5. **Supported Networks**: Ethereum (`1`), BSC (`56`), Polygon (`137`), Arbitrum (`42161`), Optimism (`10`), Avalanche (`43114`).
6. **Required Permissions**: Classic Swap API v6.0 (`/swap/v6.0/{chainId}/swap`, `/healthcheck`).
7. **Free Tier Limitations**: 1 RPS / monthly call limits on free developer tier.
8. **Production Config**: Keep Bearer key strictly on backend.
9. **Test Connection**: `GET /api/health` -> `oneinch` shows `CONNECTED`.

---

## 9. Jupiter Swap API v1 (Solana DEX Aggregation)
1. **Official Signup URL**: https://developers.jup.ag/portal
2. **Create Account**: Sign up on the Jupiter Developer Portal.
3. **Generate API Key**: Generate an API key (`x-api-key`) for `api.jup.ag/swap/v1`.
4. **Required Env Vars**: `JUPITER_API_URL=https://api.jup.ag/swap/v1`, `JUPITER_API_KEY`, `ENABLE_SWAP=true`.
5. **Supported Networks**: Solana Mainnet.
6. **Required Permissions**: `/swap/v1/quote` and `/swap/v1/swap`.
7. **Free Tier Limitations**: Rate-limited per Jupiter Portal tier.
8. **Production Config**: Keep `JUPITER_API_KEY` server-side only; ensure `ENABLE_MAINNET_TRANSACTIONS=true` when executing on Solana Mainnet.
9. **Test Connection**: `GET /api/health` -> `jupiter` shows `CONNECTED`.

---

## 10. LI.FI (Cross-Chain Bridge Aggregator)
1. **Official Signup URL**: https://li.fi/ (Portal / Integrator contact for production API keys: https://docs.li.fi/)
2. **Create Account / Key**: Public `https://li.quest/v1` works without a key at public rate limits; request an integrator `x-lifi-api-key` for production throughput.
3. **Required Env Vars**: `LIFI_API_KEY` (optional), `LIFI_INTEGRATOR_ID=aegis-wallet`, `ENABLE_BRIDGE=true`.
4. **Supported Networks**: Ethereum (`1`), BNB Chain (`56`), Polygon (`137`), Arbitrum (`42161`), Optimism (`10`), Avalanche (`43114`).
5. **Required Permissions**: `GET /v1/chains`, `GET /v1/quote`, `GET /v1/status`.
6. **Free Tier Limitations**: Public tier is rate-limited; production keys increase RPS.
7. **Production Config**: Keep `LIFI_API_KEY` strictly on backend.
8. **Test Connection**: `GET /api/health` -> `lifi` shows `CONNECTED`.

---

## 11. Transak (Fiat On-Ramp & Off-Ramp)
1. **Official Signup URL**: https://dashboard.transak.com/
2. **Create Account**: Register a Partner account (Staging first, then KYB approval for Production).
3. **Generate API Keys**: Retrieve `API Key` and `API Secret` from Partner Dashboard -> API Settings, and register your `referrerDomain`.
4. **Required Env Vars**: `TRANSAK_API_KEY`, `TRANSAK_API_SECRET`, `TRANSAK_ENVIRONMENT=STAGING` (or `PRODUCTION`), `TRANSAK_REFERRER_DOMAIN`, `ENABLE_BUY_SELL=true`.
5. **Supported Networks**: Ethereum, BSC, Polygon, Arbitrum, Optimism, Avalanche, Bitcoin, Solana.
6. **Required Permissions**: Partner Token Exchange (`POST /partners/api/v2/refresh-token`), Create Widget Session (`POST /api/v2/auth/session`), Fiat Currencies (`GET /api/v2/currencies/fiat-currencies`).
7. **Free / Staging Limitations**: Staging uses test cards/mock KYC; INR and live payouts depend on KYB approval and regional compliance.
8. **Production Config**: Switch `TRANSAK_ENVIRONMENT=PRODUCTION`, use production key/secret, and keep `TRANSAK_API_SECRET` strictly on backend.
9. **Test Connection**: `GET /api/health` -> `transak` shows `CONNECTED`.

---

## 12. MoonPay (Fiat On-Ramp & Off-Ramp)
1. **Official Signup URL**: https://dashboard.moonpay.com/
2. **Create Account**: Register a MoonPay Partner account (Sandbox available immediately; Production requires KYB).
3. **Generate API Keys**: Copy Publishable Key (`pk_test_...` / `pk_live_...`), Secret Key (`sk_test_...` / `sk_live_...`), and Webhook Secret.
4. **Required Env Vars**: `MOONPAY_API_KEY`, `MOONPAY_SECRET_KEY`, `MOONPAY_WEBHOOK_SECRET`, `MOONPAY_ENVIRONMENT=sandbox` (or `production`), `ENABLE_BUY_SELL=true`.
5. **Supported Networks**: Ethereum, BSC, Polygon, Arbitrum, Optimism, Avalanche, Bitcoin, Solana.
6. **Required Permissions**: URL Signing (`HMAC-SHA256`), Currencies API (`/v3/currencies`), Webhook `Moonpay-Signature-V2`.
7. **Free / Sandbox Limitations**: Sandbox supports test flows only; INR is not supported on MoonPay (use USD/EUR/GBP).
8. **Production Config**: Set `MOONPAY_ENVIRONMENT=production` with `pk_live_`/`sk_live_` keys and register `/api/trade/fiat/moonpay-webhook`.
9. **Test Connection**: `GET /api/health` -> `moonpay` shows `CONNECTED`.
