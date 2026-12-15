# ELIX WALLET — Build & Deployment Guide

> **ELIX WALLET (`ELIX`)** — Multi-Chain Crypto Wallet · *One Wallet. Multiple Chains. Complete Control.*

## 1. Prerequisites
- Node.js >= 20 LTS (`npm` workspaces)
- PostgreSQL 16+
- Redis 7+
- Expo CLI / EAS CLI (for iOS & Android mobile builds)

## 2. Local Development Setup

1. **Copy environment template**:
   ```bash
   cp .env.example .env
   ```
   Fill in your RPC URLs and API keys (see [API_SETUP.md](./API_SETUP.md)).

2. **Start PostgreSQL and Redis**:
   ```bash
   docker compose up -d
   ```
   The initial PostgreSQL migration at `apps/backend/src/db/migrations/001_initial_schema.sql` is automatically applied on first Postgres container boot, or apply manually:
   ```bash
   psql "$DATABASE_URL" -f apps/backend/src/db/migrations/001_initial_schema.sql
   ```

3. **Install dependencies**:
   ```bash
   npm install
   ```

4. **Build shared packages & run tests**:
   ```bash
   npm run build
   npm test
   ```

5. **Run Backend, Web Dashboard, and Mobile App**:
   ```bash
   # Terminal 1: Backend REST + WebSocket API (port 4000)
   npm run dev:backend

   # Terminal 2: React Web Dashboard (port 5173)
   npm run dev:web

   # Terminal 3: Expo Mobile App
   npm run dev:mobile
   ```

## 3. Production Build & Hardening Checklist
- Set `NODE_ENV=production` and `NETWORK_ENVIRONMENT=mainnet`.
- Terminate TLS (HTTPS/WSS) at a reverse proxy (Nginx / Cloudflare / AWS ALB) in front of `apps/backend`.
- Set strong random 64-char `JWT_SECRET` and `ENCRYPTION_PEPPER`.
- Restrict `CORS_ORIGIN` to your exact production web domain.
- Never place backend API keys (`ZEROX_API_KEY`, `ONEINCH_API_KEY`, `MOONPAY_SECRET_KEY`, `ETHERSCAN_V2_API_KEY`, RPC provider keys) in `VITE_*` or `EXPO_PUBLIC_*` variables.
- Run `npm audit` continuously in CI to detect vulnerable dependencies.
- Conduct an independent third-party cryptographic and smart-contract security audit prior to public mainnet launch.

## 4. Mobile App Production Builds (Expo EAS)
```bash
cd apps/mobile
npx expo prebuild
eas build --platform android
eas build --platform ios
```
