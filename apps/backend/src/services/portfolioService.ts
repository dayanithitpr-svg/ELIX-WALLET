import crypto from 'node:crypto';
import {
  EVM_MAINNET_IDS,
  SUPPORTED_NETWORKS,
  type NetworkBalanceResult,
  type NetworkId,
  type PortfolioAssetItem,
  type PortfolioSummary,
  type TokenBalance,
} from '@wallet/shared';
import type { BlockchainAdapterRegistry } from '@wallet/adapters';
import type { DataStores } from '../db/pool.js';
import type { MarketService } from './marketService.js';

export interface WalletAddressSet {
  evmAddress?: string;
  bitcoinAddress?: string;
  solanaAddress?: string;
  includeTestnets?: boolean;
  bitcoinTestnetAddress?: string;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const runWorker = async () => {
    while (nextIndex < items.length) {
      const current = nextIndex++;
      results[current] = await worker(items[current]!);
    }
  };
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runWorker());
  await Promise.all(workers);
  return results;
}

export class PortfolioService {
  private static readonly PORTFOLIO_CACHE_TTL_SECONDS = 20;
  private static readonly RPC_CONCURRENCY_LIMIT = 3;

  constructor(
    private readonly registry: BlockchainAdapterRegistry,
    private readonly marketService: MarketService,
    private readonly stores?: DataStores
  ) {}

  async getPortfolio(
    addresses: WalletAddressSet
  ): Promise<PortfolioSummary & { change24hPct: number | null }> {
    const cacheKeyDigest = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          evm: addresses.evmAddress?.toLowerCase() ?? '',
          btc: addresses.bitcoinAddress ?? '',
          sol: addresses.solanaAddress ?? '',
          btcTest: addresses.includeTestnets ? addresses.bitcoinTestnetAddress ?? '' : '',
          includeTestnets: Boolean(addresses.includeTestnets),
        })
      )
      .digest('hex');
    const cacheKey = `portfolio:summary:v1:${cacheKeyDigest}`;

    if (this.stores?.cache.isConfigured) {
      try {
        const cachedRaw = await this.stores.cache.getStrict(cacheKey);
        if (cachedRaw) {
          return JSON.parse(cachedRaw) as PortfolioSummary & { change24hPct: number | null };
        }
      } catch {
        // Redis unavailable/not ready: fetch live on-chain balances without falling back to stale in-memory balances
      }
    }

    const targets: Array<{ networkId: NetworkId; address: string }> = [];

    if (addresses.evmAddress) {
      for (const netId of EVM_MAINNET_IDS) {
        targets.push({ networkId: netId, address: addresses.evmAddress });
      }
      if (addresses.includeTestnets) {
        targets.push({ networkId: 'sepolia', address: addresses.evmAddress });
      }
    }

    if (addresses.bitcoinAddress) {
      targets.push({ networkId: 'bitcoin', address: addresses.bitcoinAddress });
    }
    if (addresses.includeTestnets && addresses.bitcoinTestnetAddress) {
      targets.push({ networkId: 'bitcoin-testnet', address: addresses.bitcoinTestnetAddress });
    }

    if (addresses.solanaAddress) {
      targets.push({ networkId: 'solana', address: addresses.solanaAddress });
      if (addresses.includeTestnets) {
        targets.push({ networkId: 'solana-devnet', address: addresses.solanaAddress });
      }
    }

    const results = await mapWithConcurrency(
      targets,
      PortfolioService.RPC_CONCURRENCY_LIMIT,
      (t) => this.registry.get(t.networkId).getBalances(t.address)
    );

    const networkStatuses = results.map((r) => ({
      networkId: r.networkId,
      status: r.status,
      provider: r.provider,
      message: r.error,
    }));

    const allBalances: Array<TokenBalance & { ownerAddress: string }> = [];
    for (const res of results) {
      if (res.status !== 'ok') continue;
      if (res.nativeBalance) {
        allBalances.push({ ...res.nativeBalance, ownerAddress: res.address });
      }
      for (const tok of res.tokens) {
        if (BigInt(tok.rawBalance || '0') > 0n) {
          allBalances.push({ ...tok, ownerAddress: res.address });
        }
      }
    }

    const coingeckoIds = allBalances
      .map((b) => b.coingeckoId ?? SUPPORTED_NETWORKS[b.networkId]?.coingeckoId)
      .filter((id): id is string => Boolean(id));

    const priceRes = await this.marketService.getSimplePrices(coingeckoIds);
    const priceMap = priceRes.data ?? {};

    // Also fetch contract-level prices for any discovered ERC-20/SPL tokens lacking a coingeckoId
    const contractPricesByNet = new Map<
      NetworkId,
      Record<string, { usd: number | null; inr: number | null; usd_24h_change: number | null }>
    >();
    const missingByPlatform = new Map<string, { networkId: NetworkId; addrs: string[] }>();
    for (const b of allBalances) {
      const net = SUPPORTED_NETWORKS[b.networkId];
      if (!b.coingeckoId && b.contractAddress && net?.coingeckoAssetPlatform && !net.isTestnet) {
        const entry = missingByPlatform.get(net.coingeckoAssetPlatform) ?? {
          networkId: b.networkId,
          addrs: [],
        };
        entry.addrs.push(b.contractAddress);
        missingByPlatform.set(net.coingeckoAssetPlatform, entry);
      }
    }
    await Promise.all(
      Array.from(missingByPlatform.entries()).map(async ([platform, info]) => {
        const pRes = await this.marketService.getTokenPricesByContract(platform, info.addrs);
        if (pRes.data) {
          contractPricesByNet.set(info.networkId, pRes.data);
        }
      })
    );

    let totalUsd: number | null = priceRes.status === 'ok' ? 0 : null;
    let totalInr: number | null = priceRes.status === 'ok' ? 0 : null;
    let weightedChangeNumerator = 0;

    const assets: PortfolioAssetItem[] = allBalances.map((b) => {
      const net = SUPPORTED_NETWORKS[b.networkId as NetworkId];
      const isTestnet = net?.isTestnet ?? false;
      const cgId = b.coingeckoId;
      const contractMarket = b.contractAddress
        ? contractPricesByNet.get(b.networkId)?.[b.contractAddress.toLowerCase()]
        : undefined;
      const market = cgId && !isTestnet ? priceMap[cgId] : contractMarket;

      const qty = Number(b.formattedBalance);
      const priceUsd = isTestnet ? 0 : market?.usd ?? null;
      const priceInr = isTestnet ? 0 : market?.inr ?? null;
      const change24hPct = isTestnet ? 0 : market?.usd_24h_change ?? null;

      const valueUsd = priceUsd !== null && Number.isFinite(qty) ? qty * priceUsd : null;
      const valueInr = priceInr !== null && Number.isFinite(qty) ? qty * priceInr : null;

      if (valueUsd !== null && totalUsd !== null) totalUsd += valueUsd;
      if (valueInr !== null && totalInr !== null) totalInr += valueInr;
      if (valueUsd !== null && change24hPct !== null) {
        weightedChangeNumerator += valueUsd * change24hPct;
      }

      return {
        networkId: b.networkId,
        symbol: b.symbol,
        name: b.name,
        contractAddress: b.contractAddress,
        isNative: b.isNative,
        balance: b.formattedBalance,
        priceUsd,
        priceInr,
        change24hPct,
        valueUsd,
        valueInr,
        allocationPct: null,
        logoUri: b.logoUri,
        coingeckoId: cgId,
      };
    });

    if (totalUsd !== null && totalUsd > 0) {
      for (const asset of assets) {
        if (asset.valueUsd !== null) {
          asset.allocationPct = Number(((asset.valueUsd / totalUsd) * 100).toFixed(2));
        }
      }
    }

    const change24hPct =
      totalUsd !== null && totalUsd > 0
        ? Number((weightedChangeNumerator / totalUsd).toFixed(2))
        : null;

    // Persist snapshot to PostgreSQL portfolio_cache if configured
    if (this.stores?.db.pool && allBalances.length > 0) {
      for (let i = 0; i < allBalances.length; i++) {
        const b = allBalances[i]!;
        const a = assets[i]!;
        this.stores.db
          .query(
            `INSERT INTO portfolio_cache (wallet_address, network_id, contract_address, symbol, raw_balance, formatted_balance, price_usd, price_inr, value_usd, value_inr, provider)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [
              b.ownerAddress,
              b.networkId,
              b.contractAddress,
              b.symbol,
              b.rawBalance || '0',
              b.formattedBalance || '0',
              a.priceUsd,
              a.priceInr,
              a.valueUsd,
              a.valueInr,
              priceRes.provider,
            ]
          )
          .catch(() => undefined);
      }
    }

    const summary: PortfolioSummary & { change24hPct: number | null } = {
      totalValueUsd: totalUsd,
      totalValueInr: totalInr,
      change24hPct,
      priceProvider: priceRes.provider,
      lastUpdated: priceRes.lastUpdated,
      priceDataStatus: priceRes.status,
      networkStatuses,
      assets,
    };

    if (this.stores?.cache.isConfigured && networkStatuses.some((n) => n.status === 'ok')) {
      this.stores.cache
        .setStrict(cacheKey, JSON.stringify(summary), PortfolioService.PORTFOLIO_CACHE_TTL_SECONDS)
        .catch(() => undefined);
    }

    return summary;
  }
}
