import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deriveAllAddresses } from '@wallet/core';
import {
  getConfiguredAssetsForNetwork,
  getNetworkEnvironmentLabel,
  getNetworksForEnvironment,
  getTrustedExplorerTxUrl,
  isValidRecipientAddressForNetwork,
  SUPPORTED_NETWORKS,
  TESTNET_NETWORK_IDS,
} from '@wallet/shared';
import { createBackendApp } from '../src/app.js';
import type { AppConfig } from '../src/config/env.js';
import type { DataStores } from '../src/db/pool.js';

const testMnemonic =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const acc0 = deriveAllAddresses(testMnemonic, 0, 'Account 1');
const acc1 = deriveAllAddresses(testMnemonic, 1, 'Account 2');

afterEach(() => {
  vi.restoreAllMocks();
});

function makeTestConfig(overrides?: Partial<AppConfig>): AppConfig {
  return {
    nodeEnv: 'test',
    port: 4000,
    jwtSecret: 'test-jwt-secret-testnet-send-recv-1234567890',
    adminUserIds: ['admin-user-1'],
    adminEmails: ['admin@elix.local'],
    corsOrigins: ['http://localhost:5173'],
    rateLimitWindowMs: 60_000,
    rateLimitMaxRequests: 1000,
    networkEnvironment: 'testnet',
    enableMainnetTransactions: false,
    enableSwap: false,
    enableBridge: false,
    enableBuySell: false,
    databaseUrl: '',
    redisUrl: '',
    zeroxApiKey: '',
    oneinchApiKey: '',
    jupiterApiKey: '',
    transakApiKey: '',
    transakApiSecret: '',
    moonpayApiKey: '',
    moonpaySecretKey: '',
    etherscanV2ApiKey: '',
    rpc: {},
    ...overrides,
  };
}

function signUserToken(secret: string, userId = 'user-testnet-1'): string {
  return jwt.sign({ sub: userId, email: 'tester@elix.local', role: 'user', provider: 'email' }, secret, {
    expiresIn: '15m',
  });
}

describe('Testnet Send, Receive, Validation & Mainnet Block Safeguards', () => {
  it('verifies supported testnets, environment helpers, and strict network token registries', () => {
    expect(TESTNET_NETWORK_IDS).toEqual(['sepolia', 'bitcoin-testnet', 'solana-devnet']);
    expect(getNetworksForEnvironment('testnet')).toEqual(['sepolia', 'bitcoin-testnet', 'solana-devnet']);
    expect(getNetworksForEnvironment('mainnet')).toHaveLength(8);

    expect(getNetworkEnvironmentLabel('sepolia')).toBe('Testnet');
    expect(getNetworkEnvironmentLabel('bitcoin-testnet')).toBe('Testnet');
    expect(getNetworkEnvironmentLabel('solana-devnet')).toBe('Devnet');
    expect(getNetworkEnvironmentLabel('ethereum')).toBe('Mainnet');

    expect(SUPPORTED_NETWORKS.sepolia.chainId).toBe(11155111);
    expect(SUPPORTED_NETWORKS['bitcoin-testnet'].nativeSymbol).toBe('tBTC');
    expect(SUPPORTED_NETWORKS['solana-devnet'].nativeSymbol).toBe('SOL');

    // Sepolia must only include Sepolia configured tokens (WETH, USDC), never mainnet WBTC
    const sepoliaAssets = getConfiguredAssetsForNetwork('sepolia');
    expect(sepoliaAssets.native.label).toBe('Native');
    expect(sepoliaAssets.tokens.map((t) => t.symbol)).toEqual(['WETH', 'USDC']);

    // Custom devnet SPL token appears only on solana-devnet and never leaks to solana mainnet
    const customDevnetMint = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
    const solDevAssets = getConfiguredAssetsForNetwork('solana-devnet', [
      {
        networkId: 'solana-devnet',
        contractAddress: customDevnetMint,
        symbol: 'USDC-Dev',
        name: 'Devnet USDC',
        decimals: 6,
      },
    ]);
    expect(solDevAssets.native.symbol).toBe('SOL');
    expect(solDevAssets.tokens.map((t) => t.address)).toEqual([customDevnetMint]);
    expect(getConfiguredAssetsForNetwork('solana').tokens.some((t) => t.address === customDevnetMint)).toBe(false);
  });

  it('rejects wrong-network addresses in shared validator and /api/security/verify-address', async () => {
    // Shared validator rejects mainnet/testnet cross-use
    expect(isValidRecipientAddressForNetwork('bitcoin-testnet', acc0.bitcoinTestnetAddress).valid).toBe(true);
    expect(isValidRecipientAddressForNetwork('bitcoin-testnet', acc0.bitcoinAddress).valid).toBe(false);
    expect(isValidRecipientAddressForNetwork('bitcoin', acc0.bitcoinTestnetAddress).valid).toBe(false);
    expect(isValidRecipientAddressForNetwork('solana-devnet', acc0.evmAddress).valid).toBe(false);
    expect(isValidRecipientAddressForNetwork('sepolia', acc0.solanaAddress).valid).toBe(false);

    const cfg = makeTestConfig();
    const { app } = createBackendApp(cfg);

    const btcTestValid = await request(app)
      .post('/api/security/verify-address')
      .send({ networkId: 'bitcoin-testnet', address: acc0.bitcoinTestnetAddress });
    expect(btcTestValid.status).toBe(200);
    expect(btcTestValid.body.valid).toBe(true);

    const btcMainnetOnTestnet = await request(app)
      .post('/api/security/verify-address')
      .send({ networkId: 'bitcoin-testnet', address: acc0.bitcoinAddress });
    expect(btcMainnetOnTestnet.status).toBe(200);
    expect(btcMainnetOnTestnet.body.valid).toBe(false);

    const btcTestnetOnMainnet = await request(app)
      .post('/api/security/verify-address')
      .send({ networkId: 'bitcoin', address: acc0.bitcoinTestnetAddress });
    expect(btcTestnetOnMainnet.status).toBe(200);
    expect(btcTestnetOnMainnet.body.valid).toBe(false);
  });

  it('enforces prepare safety: rejects cross-network tokens/addresses, mismatched chain IDs, and keeps mainnet blocked', async () => {
    const cfg = makeTestConfig({ networkEnvironment: 'testnet', enableMainnetTransactions: false });
    const { app, registry } = createBackendApp(cfg);

    // 1. Mainnet prepare and broadcast remain strictly blocked (403)
    const ethPrepBlocked = await request(app)
      .post('/api/networks/ethereum/prepare/evm')
      .send({ from: acc0.evmAddress, to: acc1.evmAddress, amountFormatted: '0.01' });
    expect(ethPrepBlocked.status).toBe(403);
    expect(ethPrepBlocked.body.error).toBe('MAINNET_TRANSACTIONS_DISABLED');

    const btcPrepBlocked = await request(app)
      .post('/api/networks/bitcoin/prepare/bitcoin')
      .send({ fromAddress: acc0.bitcoinAddress, toAddress: acc1.bitcoinAddress, amountSats: 10000, satPerVByte: 5 });
    expect(btcPrepBlocked.status).toBe(403);

    const solPrepBlocked = await request(app)
      .post('/api/networks/solana/prepare/solana')
      .send({ fromAddress: acc0.solanaAddress, toAddress: acc1.solanaAddress, lamports: 100000 });
    expect(solPrepBlocked.status).toBe(403);

    const ethBcBlocked = await request(app)
      .post('/api/networks/ethereum/broadcast')
      .send({ signedPayload: `0x${'1'.repeat(64)}`, walletAddress: acc0.evmAddress });
    expect(ethBcBlocked.status).toBe(403);

    // 2. Rejects Ethereum Mainnet USDC contract address submitted on Sepolia prepare
    const mainnetUsdcOnSepolia = await request(app)
      .post('/api/networks/sepolia/prepare/evm')
      .send({
        from: acc0.evmAddress,
        to: acc1.evmAddress,
        amountFormatted: '5',
        tokenContractAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
        tokenDecimals: 6,
      });
    expect(mainnetUsdcOnSepolia.status).toBe(400);
    expect(mainnetUsdcOnSepolia.body.error).toBe('CROSS_NETWORK_TOKEN_REJECTED');

    // 3. Rejects Bitcoin Mainnet address on bitcoin-testnet prepare
    const mainnetAddrOnBtcTest = await request(app)
      .post('/api/networks/bitcoin-testnet/prepare/bitcoin')
      .send({
        fromAddress: acc0.bitcoinAddress,
        toAddress: acc1.bitcoinTestnetAddress,
        amountSats: 5000,
        satPerVByte: 5,
      });
    expect(mainnetAddrOnBtcTest.status).toBe(400);
    expect(mainnetAddrOnBtcTest.body.error).toBe('INVALID_ADDRESS');

    // 4. Rejects EVM address on solana-devnet prepare
    const evmOnSolDev = await request(app)
      .post('/api/networks/solana-devnet/prepare/solana')
      .send({
        fromAddress: acc0.solanaAddress,
        toAddress: acc1.evmAddress,
        lamports: 100000,
      });
    expect(evmOnSolDev.status).toBe(400);
    expect(evmOnSolDev.body.error).toBe('INVALID_ADDRESS');

    // 5. Rejects chainId mismatch if an EVM adapter tries substituting chainId 1 on Sepolia
    vi.spyOn(registry.getEvm('sepolia'), 'prepareUnsignedTransaction').mockResolvedValue({
      chainId: 1,
      to: acc1.evmAddress as `0x${string}`,
      value: '1000000000000000',
      data: '0x',
      nonce: 0,
      gas: '21000',
      maxFeePerGas: '2000000000',
      maxPriorityFeePerGas: '1000000000',
    });
    const wrongChainId = await request(app)
      .post('/api/networks/sepolia/prepare/evm')
      .send({ from: acc0.evmAddress, to: acc1.evmAddress, amountFormatted: '0.001' });
    expect(wrongChainId.status).toBe(400);
    expect(wrongChainId.body.message).toContain('Chain ID mismatch');
  });

  it('records mocked testnet broadcasts with trusted testnet explorer links into Activity storage', async () => {
    const cfg = makeTestConfig({ networkEnvironment: 'testnet', enableMainnetTransactions: false });
    const { app, stores, registry } = createBackendApp(cfg);

    const insertedRows: Array<Record<string, unknown>> = [];
    const mockQuery = vi.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes('FROM wallet_addresses wa')) {
        return { rows: [{ wallet_id: 'wallet-test-1', user_id: 'user-testnet-1' }] };
      }
      if (sql.includes('INSERT INTO transaction_metadata')) {
        insertedRows.push({
          tx_hash: params?.[0],
          network_id: params?.[1],
          chain_id: params?.[2],
          user_id: params?.[3],
          wallet_address: params?.[5],
          tx_type: params?.[6],
          status: 'pending',
          from_address: params?.[7],
          to_address: params?.[8],
          amount: params?.[9],
          symbol: params?.[10],
          token_identifier: params?.[11],
          explorer_url: params?.[14],
          tx_timestamp: new Date().toISOString(),
          last_checked_at: new Date().toISOString(),
        });
        return { rows: [] };
      }
      if (sql.includes('FROM transaction_metadata')) {
        return { rows: insertedRows };
      }
      return { rows: [] };
    });
    const mockClient = { query: mockQuery, release: vi.fn() };

    stores.db.pool = {
      connect: vi.fn().mockResolvedValue(mockClient),
      query: mockQuery,
    } as unknown as DataStores['db']['pool'];
    stores.db.query = mockQuery as unknown as DataStores['db']['query'];

    const sepoliaHash = `0x${'e'.repeat(64)}`;
    const btcTestHash = 'f'.repeat(64);
    const solDevSig = '5J7X8kR9sP3vQ2wL4nM6pT8yB1cD3eF5gH7jK9mN2pQ4rS6tU8vW1xY3z';

    vi.spyOn(registry.get('sepolia'), 'broadcastTransaction').mockResolvedValue({
      status: 'ok',
      provider: 'Mock Sepolia RPC',
      lastUpdated: new Date().toISOString(),
      data: { txHash: sepoliaHash },
    });
    vi.spyOn(registry.get('bitcoin-testnet'), 'broadcastTransaction').mockResolvedValue({
      status: 'ok',
      provider: 'Mock BTC Testnet Esplora',
      lastUpdated: new Date().toISOString(),
      data: { txHash: btcTestHash },
    });
    vi.spyOn(registry.get('solana-devnet'), 'broadcastTransaction').mockResolvedValue({
      status: 'ok',
      provider: 'Mock Solana Devnet RPC',
      lastUpdated: new Date().toISOString(),
      data: { txHash: solDevSig },
    });

    const token = signUserToken(cfg.jwtSecret, 'user-testnet-1');

    const sepBc = await request(app)
      .post('/api/networks/sepolia/broadcast')
      .set('Authorization', `Bearer ${token}`)
      .send({
        signedPayload: '0xdeadbeef123456',
        walletAddress: acc0.evmAddress,
        toAddress: acc1.evmAddress,
        amount: '0.01',
        symbol: 'ETH',
        tokenIdentifier: 'native',
        txType: 'send',
      });
    expect(sepBc.status).toBe(200);
    expect(sepBc.body.data.txHash).toBe(sepoliaHash);

    const btcBc = await request(app)
      .post('/api/networks/bitcoin-testnet/broadcast')
      .set('Authorization', `Bearer ${token}`)
      .send({
        signedPayload: '020000000001deadbeef',
        walletAddress: acc0.bitcoinTestnetAddress,
        toAddress: acc1.bitcoinTestnetAddress,
        amount: '0.001',
        symbol: 'tBTC',
        tokenIdentifier: 'native',
        txType: 'send',
      });
    expect(btcBc.status).toBe(200);
    expect(btcBc.body.data.txHash).toBe(btcTestHash);

    const solBc = await request(app)
      .post('/api/networks/solana-devnet/broadcast')
      .set('Authorization', `Bearer ${token}`)
      .send({
        signedPayload: 'AQAAAAAAAAAAAAAA',
        walletAddress: acc0.solanaAddress,
        toAddress: acc1.solanaAddress,
        amount: '0.5',
        symbol: 'SOL',
        tokenIdentifier: 'native',
        txType: 'send',
      });
    expect(solBc.status).toBe(200);
    expect(solBc.body.data.txHash).toBe(solDevSig);

    // Confirm Activity /stored returns all 3 testnet entries with trusted testnet explorer URLs
    const storedRes = await request(app)
      .get('/api/networks/transactions/stored')
      .set('Authorization', `Bearer ${token}`);
    expect(storedRes.status).toBe(200);
    expect(storedRes.body.transactions).toHaveLength(3);
    expect(storedRes.body.transactions.map((t: { explorerUrl: string }) => t.explorerUrl)).toEqual([
      getTrustedExplorerTxUrl('sepolia', sepoliaHash),
      getTrustedExplorerTxUrl('bitcoin-testnet', btcTestHash),
      getTrustedExplorerTxUrl('solana-devnet', solDevSig),
    ]);
  });
});
