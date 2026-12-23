import {
  calculatePlatformFee,
  DEFAULT_PLATFORM_FEE_POLICIES,
  DEFAULT_PLATFORM_TREASURY_CONFIGS,
  getTrustedExplorerTxUrl,
  isValidTreasuryAddressForNetwork,
  SUPPORTED_NETWORKS,
  type FeeOperationType,
  type NetworkId,
  type PlatformFeeCalculationResult,
  type PlatformFeePolicy,
  type PlatformTreasuryConfig,
  type RevenueCollectionStatus,
  type TransactionStatus,
  type TransactionType,
} from '@wallet/shared';
import type { BlockchainAdapterRegistry } from '@wallet/adapters';
import type { AppConfig } from '../config/env.js';
import type { DataStores } from '../db/pool.js';
import { AuditService } from './auditService.js';

export interface RevenueLedgerRow {
  id: string;
  networkId: NetworkId;
  txHash: string;
  userId: string | null;
  walletAddress: string;
  operationType: FeeOperationType;
  feeAmount: string;
  feeAsset: string;
  treasuryRecipient: string;
  feePolicyVersion: string;
  collectionStatus: RevenueCollectionStatus;
  explorerUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminRevenueSummary {
  feeCollectionEnabled: boolean;
  defaultPolicyVersion: string;
  totalCollectedCount: number;
  totalCollectedByAsset: Array<{ asset: string; totalAmount: string; count: number }>;
  pendingCount: number;
  pendingByAsset: Array<{ asset: string; totalAmount: string; count: number }>;
  failedCount: number;
  byNetwork: Array<{ networkId: NetworkId; networkName: string; asset: string; collectedAmount: string; count: number }>;
  byToken: Array<{ asset: string; collectedAmount: string; count: number }>;
  byOperationType: Array<{ operationType: FeeOperationType; asset: string; collectedAmount: string; count: number }>;
  byDate: Array<{ date: string; asset: string; collectedAmount: string; count: number }>;
  treasuries: PlatformTreasuryConfig[];
  recentEntries: RevenueLedgerRow[];
}

export class RevenueService {
  private policies: Record<FeeOperationType, PlatformFeePolicy>;
  private treasuries: Record<NetworkId, PlatformTreasuryConfig>;

  constructor(
    private readonly config: AppConfig,
    private readonly stores: DataStores,
    private readonly audit?: AuditService,
    customPolicies?: Partial<Record<FeeOperationType, PlatformFeePolicy>>,
    customTreasuries?: Partial<Record<NetworkId, PlatformTreasuryConfig>>
  ) {
    this.policies = {
      ...DEFAULT_PLATFORM_FEE_POLICIES,
      ...(customPolicies ?? {}),
    };
    this.treasuries = {
      ...DEFAULT_PLATFORM_TREASURY_CONFIGS,
      ...(customTreasuries ?? {}),
    };
  }

  getFeeCollectionEnabled(): boolean {
    const anyPolicyEnabled = Object.values(this.policies).some((p) => p.enabled);
    const anyTreasuryEnabled = Object.values(this.treasuries).some((t) => t.enabled);
    return anyPolicyEnabled && anyTreasuryEnabled;
  }

  getPolicies(): Record<FeeOperationType, PlatformFeePolicy> {
    return { ...this.policies };
  }

  getTreasuryConfigs(): PlatformTreasuryConfig[] {
    return Object.values(this.treasuries);
  }

  previewFee(params: {
    networkId: NetworkId;
    operationType: FeeOperationType;
    amountBaseUnits: string;
    assetDecimals: number;
    assetSymbol: string;
    senderAddress?: string;
    recipientAddress?: string;
  }): PlatformFeeCalculationResult {
    return calculatePlatformFee({
      ...params,
      policy: this.policies[params.operationType],
      treasury: this.treasuries[params.networkId],
    });
  }

  async updateTreasuryConfig(
    networkId: NetworkId,
    next: {
      treasuryAddress: string;
      supportedFeeAssets: string[];
      enabled: boolean;
      feePolicyVersion?: string;
    },
    actorUserId?: string,
    ipAddress?: string
  ): Promise<PlatformTreasuryConfig> {
    const net = SUPPORTED_NETWORKS[networkId];
    if (!net) {
      throw new Error(`Unsupported network: ${networkId}`);
    }
    if (next.treasuryAddress && !isValidTreasuryAddressForNetwork(networkId, next.treasuryAddress)) {
      throw new Error(`Invalid treasury address for ${net.name}.`);
    }
    if (next.enabled && !next.treasuryAddress.trim()) {
      throw new Error('Cannot enable fee collection without a validated treasury address.');
    }

    const updated: PlatformTreasuryConfig = {
      networkId,
      chainId: net.chainId,
      treasuryAddress: next.treasuryAddress.trim(),
      supportedFeeAssets:
        next.supportedFeeAssets.length > 0 ? next.supportedFeeAssets : [net.nativeSymbol],
      feePolicyVersion: next.feePolicyVersion ?? 'v1.0.0',
      enabled: next.enabled,
    };

    if (this.stores.db.pool) {
      await this.stores.db.query(
        `INSERT INTO platform_treasury_configs (network_id, chain_id, treasury_address, supported_fee_assets, fee_policy_version, enabled, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW())
         ON CONFLICT (network_id) DO UPDATE SET
           chain_id = EXCLUDED.chain_id,
           treasury_address = EXCLUDED.treasury_address,
           supported_fee_assets = EXCLUDED.supported_fee_assets,
           fee_policy_version = EXCLUDED.fee_policy_version,
           enabled = EXCLUDED.enabled,
           updated_at = NOW()`,
        [
          updated.networkId,
          updated.chainId,
          updated.treasuryAddress,
          updated.supportedFeeAssets,
          updated.feePolicyVersion,
          updated.enabled,
        ]
      );
    }

    this.treasuries[networkId] = updated;
    await this.audit?.record({
      userId: actorUserId,
      eventType: 'PLATFORM_TREASURY_UPDATED',
      severity: 'warning',
      ipAddress,
      metadata: {
        networkId,
        enabled: updated.enabled,
        feePolicyVersion: updated.feePolicyVersion,
        hasTreasuryAddress: Boolean(updated.treasuryAddress),
      },
    });
    return updated;
  }

  /**
   * Atomically persists broadcast transaction metadata (always starting as 'pending')
   * and, if an approved fee policy applies, appends a 'pending' revenue ledger record
   * inside the same PostgreSQL transaction. Never marks an unconfirmed fee as collected.
   */
  async recordBroadcastTransaction(params: {
    networkId: NetworkId;
    txHash: string;
    userId: string | null;
    walletId: string | null;
    walletAddress: string;
    fromAddress: string;
    toAddress: string;
    txType: TransactionType;
    amount: string;
    symbol: string;
    tokenIdentifier?: string;
    feePreview?: PlatformFeeCalculationResult;
  }): Promise<void> {
    if (!this.stores.db.pool) return;

    const net = SUPPORTED_NETWORKS[params.networkId];
    const trustedExplorer = getTrustedExplorerTxUrl(params.networkId, params.txHash) ?? net.explorerUrl;
    const feeApplied = Boolean(
      params.feePreview?.applied &&
        params.feePreview.treasuryAddress &&
        Number(params.feePreview.feeFormatted) > 0
    );
    const feeAmount = feeApplied ? params.feePreview!.feeFormatted : '0';
    const feeAsset = feeApplied ? params.feePreview!.feeAsset : params.symbol;

    const client = await this.stores.db.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO transaction_metadata (
           tx_hash, network_id, chain_id, user_id, wallet_id, wallet_address,
           tx_type, status, from_address, to_address, amount, symbol, token_identifier,
           platform_fee_amount, platform_fee_asset, explorer_url, tx_timestamp, last_checked_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8, $9, $10, $11, $12, $13, $14, $15, NOW(), NOW())
         ON CONFLICT (tx_hash, network_id) DO NOTHING`,
        [
          params.txHash,
          params.networkId,
          net.chainId,
          params.userId,
          params.walletId,
          params.walletAddress,
          params.txType,
          params.fromAddress,
          params.toAddress,
          params.amount,
          params.symbol,
          params.tokenIdentifier ?? 'native',
          feeAmount,
          feeAsset,
          trustedExplorer,
        ]
      );

      if (feeApplied && params.feePreview?.treasuryAddress) {
        const opType: FeeOperationType =
          params.txType === 'swap' || params.txType === 'bridge' ? params.txType : 'send';
        await client.query(
          `INSERT INTO platform_revenue_ledger (
             network_id, tx_hash, user_id, wallet_address, operation_type,
             fee_amount, fee_asset, treasury_recipient, fee_policy_version, collection_status
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending')
           ON CONFLICT (network_id, tx_hash, operation_type) DO NOTHING`,
          [
            params.networkId,
            params.txHash,
            params.userId,
            params.walletAddress,
            opType,
            feeAmount,
            feeAsset,
            params.feePreview.treasuryAddress,
            params.feePreview.policyVersion,
          ]
        );
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Reconciles pending revenue ledger rows strictly against on-chain confirmation status.
   */
  async reconcileTransactionOutcome(
    networkId: NetworkId,
    txHash: string,
    onChainStatus: TransactionStatus
  ): Promise<void> {
    if (!this.stores.db.pool) return;
    if (onChainStatus !== 'confirmed' && onChainStatus !== 'failed' && onChainStatus !== 'replaced') {
      return;
    }
    const nextCollectionStatus: RevenueCollectionStatus =
      onChainStatus === 'confirmed' ? 'collected' : 'failed';

    await this.stores.db
      .query(
        `UPDATE platform_revenue_ledger
         SET collection_status = $1, updated_at = NOW()
         WHERE network_id = $2
           AND tx_hash = $3
           AND collection_status = 'pending'`,
        [nextCollectionStatus, networkId, txHash]
      )
      .catch(() => undefined);
  }

  async reconcilePendingLedger(registry: BlockchainAdapterRegistry): Promise<{ checked: number; updated: number }> {
    if (!this.stores.db.pool) {
      return { checked: 0, updated: 0 };
    }
    const pendingRes = await this.stores.db.query(
      `SELECT network_id, tx_hash
       FROM platform_revenue_ledger
       WHERE collection_status = 'pending'
       ORDER BY created_at ASC
       LIMIT 25`
    );
    let updated = 0;
    for (const row of pendingRes.rows as Array<{ network_id: NetworkId; tx_hash: string }>) {
      if (!(row.network_id in SUPPORTED_NETWORKS)) continue;
      const st = await registry.get(row.network_id).getTransactionStatus(row.tx_hash).catch(() => null);
      if (st?.status === 'ok' && st.data && (st.data.status === 'confirmed' || st.data.status === 'failed')) {
        await this.reconcileTransactionOutcome(row.network_id, row.tx_hash, st.data.status);
        updated += 1;
      }
    }
    return { checked: pendingRes.rows.length, updated };
  }

  async getAdminRevenueSummary(): Promise<AdminRevenueSummary> {
    const treasuries = this.getTreasuryConfigs();

    if (!this.stores.db.pool) {
      return {
        feeCollectionEnabled: this.getFeeCollectionEnabled(),
        defaultPolicyVersion: 'v1.0.0',
        totalCollectedCount: 0,
        totalCollectedByAsset: [],
        pendingCount: 0,
        pendingByAsset: [],
        failedCount: 0,
        byNetwork: [],
        byToken: [],
        byOperationType: [],
        byDate: [],
        treasuries,
        recentEntries: [],
      };
    }

    const [
      dbTreasuriesRes,
      collectedByAssetRes,
      pendingByAssetRes,
      failedCountRes,
      byNetRes,
      byOpRes,
      byDateRes,
      recentRes,
    ] = await Promise.all([
      this.stores.db
        .query(
          `SELECT network_id, chain_id, treasury_address, supported_fee_assets, fee_policy_version, enabled
           FROM platform_treasury_configs`
        )
        .catch(() => ({ rows: [] })),
      this.stores.db.query(
        `SELECT fee_asset AS asset, SUM(fee_amount)::text AS total_amount, COUNT(*)::int AS cnt
         FROM platform_revenue_ledger
         WHERE collection_status IN ('collected', 'reconciled')
         GROUP BY fee_asset
         ORDER BY fee_asset`
      ),
      this.stores.db.query(
        `SELECT fee_asset AS asset, SUM(fee_amount)::text AS total_amount, COUNT(*)::int AS cnt
         FROM platform_revenue_ledger
         WHERE collection_status = 'pending'
         GROUP BY fee_asset
         ORDER BY fee_asset`
      ),
      this.stores.db.query(
        `SELECT COUNT(*)::int AS cnt
         FROM platform_revenue_ledger
         WHERE collection_status = 'failed'`
      ),
      this.stores.db.query(
        `SELECT network_id, fee_asset AS asset, SUM(fee_amount)::text AS total_amount, COUNT(*)::int AS cnt
         FROM platform_revenue_ledger
         WHERE collection_status IN ('collected', 'reconciled')
         GROUP BY network_id, fee_asset
         ORDER BY network_id, fee_asset`
      ),
      this.stores.db.query(
        `SELECT operation_type, fee_asset AS asset, SUM(fee_amount)::text AS total_amount, COUNT(*)::int AS cnt
         FROM platform_revenue_ledger
         WHERE collection_status IN ('collected', 'reconciled')
         GROUP BY operation_type, fee_asset
         ORDER BY operation_type, fee_asset`
      ),
      this.stores.db.query(
        `SELECT TO_CHAR(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, fee_asset AS asset, SUM(fee_amount)::text AS total_amount, COUNT(*)::int AS cnt
         FROM platform_revenue_ledger
         WHERE collection_status IN ('collected', 'reconciled')
         GROUP BY day, fee_asset
         ORDER BY day DESC, fee_asset
         LIMIT 30`
      ),
      this.stores.db.query(
        `SELECT id, network_id, tx_hash, user_id, wallet_address, operation_type,
                fee_amount::text AS fee_amount, fee_asset, treasury_recipient,
                fee_policy_version, collection_status, created_at, updated_at
         FROM platform_revenue_ledger
         ORDER BY created_at DESC
         LIMIT 50`
      ),
    ]);

    const dbTreasuryMap = new Map<string, PlatformTreasuryConfig>();
    for (const r of dbTreasuriesRes.rows as Array<Record<string, any>>) {
      const id = r.network_id as NetworkId;
      if (id in SUPPORTED_NETWORKS) {
        dbTreasuryMap.set(id, {
          networkId: id,
          chainId: r.chain_id !== null ? Number(r.chain_id) : null,
          treasuryAddress: String(r.treasury_address ?? ''),
          supportedFeeAssets: Array.isArray(r.supported_fee_assets)
            ? r.supported_fee_assets.map(String)
            : [SUPPORTED_NETWORKS[id].nativeSymbol],
          feePolicyVersion: String(r.fee_policy_version ?? 'v1.0.0'),
          enabled: Boolean(r.enabled),
        });
      }
    }

    const mergedTreasuries = treasuries.map((t) => dbTreasuryMap.get(t.networkId) ?? t);
    const totalCollectedByAsset = (collectedByAssetRes.rows as Array<Record<string, any>>).map((r) => ({
      asset: String(r.asset),
      totalAmount: String(r.total_amount ?? '0'),
      count: Number(r.cnt ?? 0),
    }));
    const pendingByAsset = (pendingByAssetRes.rows as Array<Record<string, any>>).map((r) => ({
      asset: String(r.asset),
      totalAmount: String(r.total_amount ?? '0'),
      count: Number(r.cnt ?? 0),
    }));

    return {
      feeCollectionEnabled:
        this.getFeeCollectionEnabled() || mergedTreasuries.some((t) => t.enabled),
      defaultPolicyVersion: 'v1.0.0',
      totalCollectedCount: totalCollectedByAsset.reduce((s, x) => s + x.count, 0),
      totalCollectedByAsset,
      pendingCount: pendingByAsset.reduce((s, x) => s + x.count, 0),
      pendingByAsset,
      failedCount: Number((failedCountRes.rows[0] as { cnt?: number } | undefined)?.cnt ?? 0),
      byNetwork: (byNetRes.rows as Array<Record<string, any>>).map((r) => {
        const netId = r.network_id as NetworkId;
        return {
          networkId: netId,
          networkName: SUPPORTED_NETWORKS[netId]?.name ?? netId,
          asset: String(r.asset),
          collectedAmount: String(r.total_amount ?? '0'),
          count: Number(r.cnt ?? 0),
        };
      }),
      byToken: totalCollectedByAsset.map((r) => ({
        asset: r.asset,
        collectedAmount: r.totalAmount,
        count: r.count,
      })),
      byOperationType: (byOpRes.rows as Array<Record<string, any>>).map((r) => ({
        operationType: r.operation_type as FeeOperationType,
        asset: String(r.asset),
        collectedAmount: String(r.total_amount ?? '0'),
        count: Number(r.cnt ?? 0),
      })),
      byDate: (byDateRes.rows as Array<Record<string, any>>).map((r) => ({
        date: String(r.day),
        asset: String(r.asset),
        collectedAmount: String(r.total_amount ?? '0'),
        count: Number(r.cnt ?? 0),
      })),
      treasuries: mergedTreasuries,
      recentEntries: (recentRes.rows as Array<Record<string, any>>).map((r) => {
        const netId = r.network_id as NetworkId;
        const txHash = String(r.tx_hash);
        return {
          id: String(r.id),
          networkId: netId,
          txHash,
          userId: r.user_id ? String(r.user_id) : null,
          walletAddress: String(r.wallet_address),
          operationType: r.operation_type as FeeOperationType,
          feeAmount: String(r.fee_amount),
          feeAsset: String(r.fee_asset),
          treasuryRecipient: String(r.treasury_recipient),
          feePolicyVersion: String(r.fee_policy_version),
          collectionStatus: r.collection_status as RevenueCollectionStatus,
          explorerUrl: getTrustedExplorerTxUrl(netId, txHash),
          createdAt: new Date(r.created_at).toISOString(),
          updatedAt: new Date(r.updated_at).toISOString(),
        };
      }),
    };
  }
}
