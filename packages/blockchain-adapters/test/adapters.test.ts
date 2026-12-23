import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAINNET_NETWORK_IDS } from '@wallet/shared';
import {
  BlockchainAdapterRegistry,
  EvmAdapter,
  BitcoinAdapter,
  SolanaAdapter,
} from '../src/index.js';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('blockchain adapters isolation & validation', () => {
  const registry = new BlockchainAdapterRegistry({});

  it('registers distinct adapters for all 8 required mainnets', () => {
    for (const id of MAINNET_NETWORK_IDS) {
      expect(registry.get(id).networkId).toBe(id);
    }
    expect(registry.get('ethereum')).toBeInstanceOf(EvmAdapter);
    expect(registry.get('bsc')).toBeInstanceOf(EvmAdapter);
    expect(registry.get('polygon')).toBeInstanceOf(EvmAdapter);
    expect(registry.get('arbitrum')).toBeInstanceOf(EvmAdapter);
    expect(registry.get('optimism')).toBeInstanceOf(EvmAdapter);
    expect(registry.get('avalanche')).toBeInstanceOf(EvmAdapter);
    expect(registry.get('bitcoin')).toBeInstanceOf(BitcoinAdapter);
    expect(registry.get('solana')).toBeInstanceOf(SolanaAdapter);
  });

  it('validates addresses strictly per chain family', () => {
    const evm = registry.getEvm('ethereum');
    const btc = registry.getBitcoin('bitcoin');
    const sol = registry.getSolana('solana');

    const evmAddr = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
    const btcAddr = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
    const solAddr = '11111111111111111111111111111111';

    expect(evm.isValidAddress(evmAddr)).toBe(true);
    expect(evm.isValidAddress(btcAddr)).toBe(false);
    expect(evm.isValidAddress(solAddr)).toBe(false);

    expect(btc.isValidAddress(btcAddr)).toBe(true);
    expect(btc.isValidAddress(evmAddr)).toBe(false);
    expect(btc.isValidAddress(solAddr)).toBe(false);

    expect(sol.isValidAddress(solAddr)).toBe(true);
    expect(sol.isValidAddress(evmAddr)).toBe(false);
    expect(sol.isValidAddress(btcAddr)).toBe(false);
  });

  it('returns api_not_configured instead of fake balances when RPC URL is absent', async () => {
    const ethBal = await registry
      .get('ethereum')
      .getBalances('0x9858EfFD232B4033E47d90003D41EC34EcaEda94');
    expect(ethBal.status).toBe('api_not_configured');
    expect(ethBal.nativeBalance).toBeNull();
    expect(ethBal.tokens).toHaveLength(0);

    const solBal = await registry
      .get('solana')
      .getBalances('11111111111111111111111111111111');
    expect(solBal.status).toBe('api_not_configured');
    expect(solBal.nativeBalance).toBeNull();
  });

  it('rejects EVM RPC provider returning a mismatched chain ID (never mixes testnet/mainnet)', async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0xaa36a7' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const eth = new EvmAdapter('ethereum', {
      primaryUrl: 'https://mock-wrong-chain-rpc.example.com',
      expectedChainId: 1,
      maxRetries: 0,
    });
    const health = await eth.checkHealth();
    expect(health.ok).toBe(false);
    expect(health.status).toBe('ERROR');
    expect(health.chainIdVerified).toBe(false);
    expect(health.message).toContain('CHAIN_ID_MISMATCH');
  });

  it('fails over from primary to backup RPC endpoint on EVM and Bitcoin', async () => {
    // 1. EVM primary returns 500, backup returns chainId=1 & blockNumber=0x10
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input);
      if (url.includes('primary-fail')) {
        return new Response('Internal error', { status: 500 });
      }
      const body = JSON.parse(String(init?.body ?? '{}'));
      const result = body.method === 'eth_chainId' ? '0x1' : '0x10';
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id ?? 1, result }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const eth = new EvmAdapter('ethereum', {
      primaryUrl: 'https://primary-fail.example.com',
      backupUrl: 'https://backup-ok.example.com',
      expectedChainId: 1,
      maxRetries: 0,
    });
    const ethHealth = await eth.checkHealth();
    expect(ethHealth.ok).toBe(true);
    expect(ethHealth.status).toBe('CONNECTED');
    expect(ethHealth.blockHeight).toBe(16);

    // 2. Bitcoin Esplora primary fails, backup succeeds for UTXOs & balances (with genesis verification)
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes('esplora-primary')) {
        return new Response('Down', { status: 503 });
      }
      if (url.endsWith('/block-height/0')) {
        return new Response('000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f', {
          status: 200,
        });
      }
      if (url.endsWith('/utxo')) {
        return new Response(
          JSON.stringify([{ txid: 'a'.repeat(64), vout: 0, value: 150000, status: { confirmed: true } }]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          address: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu',
          chain_stats: { funded_txo_sum: 150000, spent_txo_sum: 0, tx_count: 1 },
          mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const btc = new BitcoinAdapter('bitcoin', {
      primaryUrl: 'https://esplora-primary.example.com/api',
      backupUrl: 'https://esplora-backup.example.com/api',
      maxRetries: 0,
    });
    const bal = await btc.getBalances('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu');
    expect(bal.status).toBe('ok');
    expect(bal.nativeBalance?.formattedBalance).toBe('0.0015');
    const utxos = await btc.getUtxos('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu');
    expect(utxos).toHaveLength(1);
    expect(utxos[0]!.valueSats).toBe(150000);
  });

  it('retrieves native SOL and SPL + Token-2022 balances via SolanaAdapter', async () => {
    globalThis.fetch = vi.fn(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (body.method === 'getGenesisHash') {
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: body.id, result: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (body.method === 'getBalance') {
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { context: { slot: 1 }, value: 2_500_000_000 } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (body.method === 'getTokenAccountsByOwner') {
        const progId = body.params?.[1]?.programId;
        const val =
          progId === 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
            ? [
                {
                  pubkey: '11111111111111111111111111111111',
                  account: {
                    executable: false,
                    owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
                    lamports: 2039280,
                    rentEpoch: 0,
                    data: {
                      program: 'spl-token',
                      space: 165,
                      parsed: {
                        type: 'account',
                        info: {
                          mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
                          owner: '11111111111111111111111111111111',
                          state: 'initialized',
                          isNative: false,
                          tokenAmount: {
                            amount: '5000000',
                            decimals: 6,
                            uiAmount: 5,
                            uiAmountString: '5',
                          },
                        },
                      },
                    },
                  },
                },
              ]
            : [];
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { context: { slot: 1 }, value: val } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: null }), { status: 200 });
    }) as typeof fetch;

    const sol = new SolanaAdapter('solana', { primaryUrl: 'https://solana-mock.example.com' });
    const bal = await sol.getBalances('11111111111111111111111111111111');
    expect(bal.status).toBe('ok');
    expect(bal.nativeBalance?.formattedBalance).toBe('2.5');
    expect(bal.tokens).toHaveLength(1);
    expect(bal.tokens[0]?.symbol).toBe('USDC');
    expect(bal.tokens[0]?.formattedBalance).toBe('5');
  });

  it('flags unlimited ERC-20 approvals, zero address, and chain mismatch in risk simulation', async () => {
    const evm = registry.getEvm('ethereum');
    const unlimitedApproveCalldata =
      '0x095ea7b3000000000000000000000000111111125421ca6dc452d289314280a0f8842a65ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff' as `0x${string}`;

    const sim = await evm.simulateAndAssessRisk({
      from: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
      to: '0x0000000000000000000000000000000000000000',
      valueWei: '0',
      data: unlimitedApproveCalldata,
      expectedChainId: 56,
    });

    const codes = sim.warnings.map((w) => w.code);
    expect(codes).toContain('ZERO_ADDRESS');
    expect(codes).toContain('CHAIN_MISMATCH');
    expect(codes).toContain('UNLIMITED_APPROVAL');
    expect(sim.safeToProceed).toBe(false);
  });

  it('enforces Solana RPC timeout, fails over to backup RPC, and rejects Devnet/Mainnet cluster mismatch', async () => {
    const devnetGenesis = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
    const mainnetGenesis = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';

    // 1. Primary RPC times out (via AbortController from SolanaAdapter), backup Devnet succeeds
    globalThis.fetch = vi.fn((input, init) => {
      const url = String(input);
      if (url.includes('primary-timeout')) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason ?? new Error('Aborted due to timeout'));
          });
        });
      }
      const body = JSON.parse(String(init?.body ?? '{}'));
      const result = body.method === 'getGenesisHash' ? devnetGenesis : 987654;
      return Promise.resolve(
        new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    }) as typeof fetch;

    const solTimeoutFailover = new SolanaAdapter('solana-devnet', {
      primaryUrl: 'https://primary-timeout.example.com/?api-key=secret-timeout-key',
      backupUrl: 'https://api.devnet.solana.com',
      heliusApiKey: 'secret-timeout-key',
      timeoutMs: 40,
    });
    const healthOk = await solTimeoutFailover.checkHealth();
    expect(healthOk.ok).toBe(true);
    expect(healthOk.status).toBe('CONNECTED');
    expect(healthOk.blockHeight).toBe(987654);

    // 2. Reject Mainnet genesis hash when running on solana-devnet and scrub ?api-key= in errors
    globalThis.fetch = vi.fn(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (body.method === 'getGenesisHash') {
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: body.id, result: mainnetGenesis }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const solMismatch = new SolanaAdapter('solana-devnet', {
      primaryUrl: 'https://devnet.helius-rpc.com/?api-key=secret-mismatch-key',
      heliusApiKey: 'secret-mismatch-key',
    });
    const healthMismatch = await solMismatch.checkHealth();
    expect(healthMismatch.ok).toBe(false);
    expect(healthMismatch.status).toBe('ERROR');
    expect(healthMismatch.chainIdVerified).toBe(false);
    expect(healthMismatch.message).toContain('CLUSTER_MISMATCH');
    expect(healthMismatch.message).not.toContain('secret-mismatch-key');

    // 3. Scrub credential query parameters if network error includes endpoint URL
    globalThis.fetch = vi.fn(async () => {
      throw new Error(
        'request to https://devnet.helius-rpc.com/?api-key=secret-leak-test failed'
      );
    }) as typeof fetch;
    const solErr = new SolanaAdapter('solana-devnet', {
      primaryUrl: 'https://devnet.helius-rpc.com/?api-key=secret-leak-test',
      heliusApiKey: 'secret-leak-test',
    });
    const leakedHealth = await solErr.checkHealth();
    expect(leakedHealth.ok).toBe(false);
    expect(leakedHealth.message).toContain('[REDACTED]');
    expect(leakedHealth.message).not.toContain('secret-leak-test');
  });

  it('uses Helius Devnet Enhanced Transactions for native & token transfers, handles HTTP 429, and falls back to RPC on failure', async () => {
    const devnetGenesis = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
    const addr = '11111111111111111111111111111111';
    const seenUrls: string[] = [];

    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.includes('api-devnet.helius-rpc.com')) {
        return new Response(
          JSON.stringify([
            {
              signature: 'sig-native-1',
              type: 'TRANSFER',
              fee: 5000,
              slot: 100,
              timestamp: 1700000000,
              nativeTransfers: [{ fromUserAccount: addr, toUserAccount: '22222222222222222222222222222222', amount: 500_000_000 }],
            },
            {
              signature: 'sig-token-2',
              type: 'SWAP',
              fee: 7500,
              slot: 101,
              timestamp: 1700000060,
              nativeTransfers: [],
              tokenTransfers: [
                {
                  fromUserAccount: '33333333333333333333333333333333',
                  toUserAccount: addr,
                  tokenAmount: 25.5,
                  mint: 'Gh9ZwEmdLJ8DscKNTkTqPbNwLNNBjuSzaG9Vp2KGtKJr',
                },
              ],
            },
            {
              signature: 'sig-unknown-3',
              slot: 102,
              timestamp: 1700000120,
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const solDev = new SolanaAdapter('solana-devnet', {
      primaryUrl: 'https://devnet.helius-rpc.com/?api-key=test-helius-dev-key',
      backupUrl: 'https://api.devnet.solana.com',
      heliusApiKey: 'test-helius-dev-key',
    });

    const hist = await solDev.getTransactionHistory(addr, 10);
    expect(hist.status).toBe('ok');
    expect(hist.provider).toBe('Helius Enhanced Transactions API');
    expect(seenUrls[0]).toContain('https://api-devnet.helius-rpc.com/v0/addresses/');
    expect(seenUrls[0]).not.toContain('api-mainnet.helius-rpc.com');
    expect(hist.data).toHaveLength(3);
    expect(hist.data![0]).toMatchObject({ hash: 'sig-native-1', type: 'send', amount: '0.5', symbol: 'SOL' });
    expect(hist.data![1]).toMatchObject({
      hash: 'sig-token-2',
      type: 'swap',
      amount: '25.5',
      tokenAddress: 'Gh9ZwEmdLJ8DscKNTkTqPbNwLNNBjuSzaG9Vp2KGtKJr',
    });
    // Missing transfer details are not invented
    expect(hist.data![2]).toMatchObject({ hash: 'sig-unknown-3', type: 'unknown', from: '', to: '', amount: '0' });

    // HTTP 429 handled distinctly as rate_limited
    globalThis.fetch = vi.fn(async () => new Response('Rate limited', { status: 429 })) as typeof fetch;
    const rateLimitedHist = await solDev.getTransactionHistory(addr, 5);
    expect(rateLimitedHist.status).toBe('rate_limited');

    // Helius HTTP 500 falls back cleanly to standard Solana RPC
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input);
      if (url.includes('api-devnet.helius-rpc.com')) {
        return new Response('Internal server error', { status: 500 });
      }
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (body.method === 'getGenesisHash') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: devnetGenesis }), { status: 200 });
      }
      if (body.method === 'getSignaturesForAddress') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: [] }), { status: 200 });
    }) as typeof fetch;

    const fallbackHist = await solDev.getTransactionHistory(addr, 5);
    expect(fallbackHist.status).toBe('ok');
    expect(fallbackHist.data).toEqual([]);
    expect(fallbackHist.provider).toContain('Solana RPC');
  });

  it('caches EVM chainId verification per endpoint, scrubs Alchemy v2 keys in errors, and verifies Bitcoin genesis block', async () => {
    // 1. EVM chainId caching + /v2/<key> scrubbing
    let chainIdCalls = 0;
    const alchemySecret = 'alch_evmSecretKey12345';
    globalThis.fetch = vi.fn(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (body.method === 'eth_chainId') {
        chainIdCalls++;
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: '0x1' }), { status: 200 });
      }
      if (body.method === 'eth_getBalance') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: '0x0' }), { status: 200 });
      }
      if (body.method === 'eth_call' || body.method === 'alchemy_getTokenBalances') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tokenBalances: [] } }), { status: 200 });
      }
      if (body.method === 'eth_blockNumber') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: '0x123' }), { status: 200 });
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: '0x0' }), { status: 200 });
    }) as typeof fetch;

    const evm = new EvmAdapter('ethereum', {
      primaryUrl: `https://eth-mainnet.g.alchemy.com/v2/${alchemySecret}`,
      expectedChainId: 1,
      alchemyApiKey: alchemySecret,
      maxRetries: 0,
    });
    const bal1 = await evm.getBalances('0x9858EfFD232B4033E47d90003D41EC34EcaEda94');
    const bal2 = await evm.getBalances('0x9858EfFD232B4033E47d90003D41EC34EcaEda94');
    expect(bal1.status).toBe('ok');
    expect(bal2.status).toBe('ok');
    expect(chainIdCalls).toBe(1); // Second getBalances reused verified endpoint cache

    const evmHealth = await evm.checkHealth();
    expect(evmHealth.ok).toBe(true);
    expect(chainIdCalls).toBe(2); // checkHealth forced live chainId re-verification

    globalThis.fetch = vi.fn(async () => {
      throw new Error(`HTTP request failed for https://eth-mainnet.g.alchemy.com/v2/${alchemySecret}`);
    }) as typeof fetch;
    const errHealth = await evm.checkHealth();
    expect(errHealth.ok).toBe(false);
    expect(errHealth.message).toContain('/v2/[REDACTED]');
    expect(errHealth.message).not.toContain(alchemySecret);

    // 2. Bitcoin Mainnet genesis verification & testnet mismatch rejection
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith('/block-height/0')) {
        return new Response('000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f', { status: 200 });
      }
      if (url.endsWith('/blocks/tip/height')) {
        return new Response('875000', { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const btcMain = new BitcoinAdapter('bitcoin', {
      primaryUrl: 'https://blockstream.info/api',
      maxRetries: 0,
    });
    const btcOk = await btcMain.checkHealth();
    expect(btcOk.ok).toBe(true);
    expect(btcOk.chainIdVerified).toBe(true);
    expect(btcOk.blockHeight).toBe(875000);

    // Testnet genesis returned on Mainnet BitcoinAdapter must fail with NETWORK_MISMATCH
    globalThis.fetch = vi.fn(async () => {
      return new Response('000000000933ea01ad0ee984209779baaec3ced90fa3f408719526f8d77f4943', { status: 200 });
    }) as typeof fetch;
    const btcMismatch = await btcMain.checkHealth();
    expect(btcMismatch.ok).toBe(false);
    expect(btcMismatch.status).toBe('ERROR');
    expect(btcMismatch.chainIdVerified).toBe(false);
    expect(btcMismatch.message).toContain('NETWORK_MISMATCH');
  });

  it('never reports chainIdVerified: true during total outage on EVM, Solana, or Bitcoin', async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new Error('Network connection refused');
    }) as typeof fetch;

    const evmDown = new EvmAdapter('ethereum', {
      primaryUrl: 'https://primary-down.example.com',
      backupUrl: 'https://backup-down.example.com',
      expectedChainId: 1,
      maxRetries: 0,
    });
    const evmHealth = await evmDown.checkHealth();
    expect(evmHealth.ok).toBe(false);
    expect(evmHealth.status).toBe('DISCONNECTED');
    expect(evmHealth.chainIdVerified).toBe(false);

    const solDown = new SolanaAdapter('solana', {
      primaryUrl: 'https://sol-primary-down.example.com',
      backupUrl: 'https://sol-backup-down.example.com',
      timeoutMs: 100,
    });
    const solHealth = await solDown.checkHealth();
    expect(solHealth.ok).toBe(false);
    expect(solHealth.status).toBe('DISCONNECTED');
    expect(solHealth.chainIdVerified).toBe(false);

    const btcDown = new BitcoinAdapter('bitcoin', {
      primaryUrl: 'https://btc-primary-down.example.com/api',
      backupUrl: 'https://btc-backup-down.example.com/api',
      maxRetries: 0,
    });
    const btcHealth = await btcDown.checkHealth();
    expect(btcHealth.ok).toBe(false);
    expect(btcHealth.status).toBe('DISCONNECTED');
    expect(btcHealth.chainIdVerified).toBe(false);
  });

  it('verifies Bitcoin genesis identity on both primary and backup data requests and rejects mismatches', async () => {
    const mainnetGenesis = '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f';
    const testnetGenesis = '000000000933ea01ad0ee984209779baaec3ced90fa3f408719526f8d77f4943';
    const btcAddr = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';

    // 1. Primary returns wrong genesis (testnet), no backup -> rejected for data calls
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith('/block-height/0')) {
        return new Response(testnetGenesis, { status: 200 });
      }
      return new Response(
        JSON.stringify({
          address: btcAddr,
          chain_stats: { funded_txo_sum: 999999, spent_txo_sum: 0, tx_count: 1 },
          mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const btcPrimaryOnly = new BitcoinAdapter('bitcoin', {
      primaryUrl: 'https://wrong-net-primary.example.com/api',
      maxRetries: 0,
    });
    const badPrimaryBal = await btcPrimaryOnly.getBalances(btcAddr);
    expect(badPrimaryBal.status).toBe('data_unavailable');
    expect(badPrimaryBal.nativeBalance).toBeNull();
    expect(badPrimaryBal.error).toContain('NETWORK_MISMATCH');

    // 2. Primary is down (503), backup returns wrong genesis -> backup rejected across balances, fees, status & history
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes('primary-down')) {
        return new Response('Service Unavailable', { status: 503 });
      }
      if (url.endsWith('/block-height/0')) {
        return new Response(testnetGenesis, { status: 200 });
      }
      return new Response(
        JSON.stringify({
          address: btcAddr,
          chain_stats: { funded_txo_sum: 123456, spent_txo_sum: 0, tx_count: 1 },
          mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const btcBadBackup = new BitcoinAdapter('bitcoin', {
      primaryUrl: 'https://primary-down.example.com/api',
      backupUrl: 'https://wrong-net-backup.example.com/api',
      maxRetries: 0,
    });
    const badBackupBal = await btcBadBackup.getBalances(btcAddr);
    expect(badBackupBal.status).toBe('data_unavailable');
    expect(badBackupBal.nativeBalance).toBeNull();
    expect(badBackupBal.error).toContain('NETWORK_MISMATCH');

    const badBackupFees = await btcBadBackup.estimateFees();
    expect(badBackupFees.status).toBe('data_unavailable');
    expect(badBackupFees.data).toBeNull();
    expect(badBackupFees.message).toContain('NETWORK_MISMATCH');

    const badBackupStatus = await btcBadBackup.getTransactionStatus('a'.repeat(64));
    expect(badBackupStatus.status).toBe('data_unavailable');
    expect(badBackupStatus.message).toContain('NETWORK_MISMATCH');

    const badBackupHistory = await btcBadBackup.getTransactionHistory(btcAddr);
    expect(badBackupHistory.status).toBe('data_unavailable');
    expect(badBackupHistory.message).toContain('NETWORK_MISMATCH');

    // 3. Primary returns wrong genesis, valid backup succeeds with verified genesis
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes('wrong-primary')) {
        if (url.endsWith('/block-height/0')) return new Response(testnetGenesis, { status: 200 });
        return new Response('{}', { status: 200 });
      }
      if (url.endsWith('/block-height/0')) return new Response(mainnetGenesis, { status: 200 });
      return new Response(
        JSON.stringify({
          address: btcAddr,
          chain_stats: { funded_txo_sum: 250000, spent_txo_sum: 0, tx_count: 1 },
          mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const btcFailoverValid = new BitcoinAdapter('bitcoin', {
      primaryUrl: 'https://wrong-primary.example.com/api',
      backupUrl: 'https://valid-backup.example.com/api',
      maxRetries: 0,
    });
    const okBackupBal = await btcFailoverValid.getBalances(btcAddr);
    expect(okBackupBal.status).toBe('ok');
    expect(okBackupBal.nativeBalance?.formattedBalance).toBe('0.0025');
  });

  it('rejects HTTP 200 HTML and malformed JSON on Bitcoin primary and safely fails over to valid backup', async () => {
    const mainnetGenesis = '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f';
    const btcAddr = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';

    // 1. Primary returns HTTP 200 with HTML on data & tip endpoints; backup returns valid data
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes('html-primary')) {
        if (url.endsWith('/block-height/0')) return new Response(mainnetGenesis, { status: 200 });
        return new Response('<html><body>Cloudflare Challenge</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      if (url.endsWith('/block-height/0')) return new Response(mainnetGenesis, { status: 200 });
      if (url.endsWith('/blocks/tip/height')) return new Response('880123', { status: 200 });
      if (url.endsWith('/fee-estimates')) {
        return new Response(JSON.stringify({ '1': 12, '3': 8, '6': 4 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          address: btcAddr,
          chain_stats: { funded_txo_sum: 500000, spent_txo_sum: 0, tx_count: 1 },
          mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const btcHtmlFailover = new BitcoinAdapter('bitcoin', {
      primaryUrl: 'https://html-primary.example.com/api',
      backupUrl: 'https://clean-backup.example.com/api',
      maxRetries: 0,
    });

    const balAfterHtml = await btcHtmlFailover.getBalances(btcAddr);
    expect(balAfterHtml.status).toBe('ok');
    expect(balAfterHtml.nativeBalance?.formattedBalance).toBe('0.005');

    const feesAfterHtml = await btcHtmlFailover.estimateFees();
    expect(feesAfterHtml.status).toBe('ok');
    expect(feesAfterHtml.data?.standard.raw.satPerVByte).toBe(8);

    const healthAfterHtml = await btcHtmlFailover.checkHealth();
    expect(healthAfterHtml.ok).toBe(true);
    expect(healthAfterHtml.chainIdVerified).toBe(true);
    expect(healthAfterHtml.blockHeight).toBe(880123);

    // 2. Primary returns malformed JSON; backup returns valid JSON
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes('badjson-primary')) {
        if (url.endsWith('/block-height/0')) return new Response(mainnetGenesis, { status: 200 });
        return new Response('{"chain_stats": invalid_json', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/block-height/0')) return new Response(mainnetGenesis, { status: 200 });
      if (url.endsWith('/txs')) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          address: btcAddr,
          chain_stats: { funded_txo_sum: 750000, spent_txo_sum: 0, tx_count: 1 },
          mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const btcBadJsonFailover = new BitcoinAdapter('bitcoin', {
      primaryUrl: 'https://badjson-primary.example.com/api',
      backupUrl: 'https://valid-backup.example.com/api',
      maxRetries: 0,
    });
    const balAfterBadJson = await btcBadJsonFailover.getBalances(btcAddr);
    expect(balAfterBadJson.status).toBe('ok');
    expect(balAfterBadJson.nativeBalance?.formattedBalance).toBe('0.0075');

    const histAfterBadJson = await btcBadJsonFailover.getTransactionHistory(btcAddr);
    expect(histAfterBadJson.status).toBe('ok');
    expect(histAfterBadJson.data).toEqual([]);

    // 3. Valid primary works directly without hitting backup
    const calledUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.endsWith('/block-height/0')) return new Response(mainnetGenesis, { status: 200 });
      return new Response(
        JSON.stringify({
          address: btcAddr,
          chain_stats: { funded_txo_sum: 100000, spent_txo_sum: 0, tx_count: 1 },
          mempool_stats: { funded_txo_sum: 0, spent_txo_sum: 0 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const btcValidPrimary = new BitcoinAdapter('bitcoin', {
      primaryUrl: 'https://valid-primary.example.com/api',
      backupUrl: 'https://unused-backup.example.com/api',
      maxRetries: 0,
    });
    const primaryBal = await btcValidPrimary.getBalances(btcAddr);
    expect(primaryBal.status).toBe('ok');
    expect(primaryBal.nativeBalance?.formattedBalance).toBe('0.001');
    expect(calledUrls.some((u) => u.includes('unused-backup'))).toBe(false);
  });

  it('redacts Alchemy /v2/, Infura /v3/, QuickNode tokens, and userinfo while preserving tx hashes and addresses', async () => {
    const sampleTxHash = '0x' + 'ab'.repeat(32);
    const sampleAddr = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';

    // 1. EVM preserves primary + backup failure context and scrubs Infura /v3/ & QuickNode tokens, keeping tx hashes intact
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes('infura.io')) {
        throw new Error(
          `Primary RPC failed at https://mainnet.infura.io/v3/infuraProjectSecret99 for tx ${sampleTxHash} from ${sampleAddr}`
        );
      }
      throw new Error(
        `Backup RPC failed at https://falling-owl.quiknode.pro/quicknodeSecretToken4455/ for ${sampleAddr}`
      );
    }) as typeof fetch;

    const evmDualFail = new EvmAdapter('ethereum', {
      primaryUrl: 'https://mainnet.infura.io/v3/infuraProjectSecret99',
      backupUrl: 'https://falling-owl.quiknode.pro/quicknodeSecretToken4455/',
      expectedChainId: 1,
      maxRetries: 0,
    });
    const evmFailHealth = await evmDualFail.checkHealth();
    expect(evmFailHealth.ok).toBe(false);
    expect(evmFailHealth.chainIdVerified).toBe(false);
    expect(evmFailHealth.message).toContain('[primary]');
    expect(evmFailHealth.message).toContain('[backup]');
    expect(evmFailHealth.message).toContain('/v3/[REDACTED]');
    expect(evmFailHealth.message).toContain('quiknode.pro/[REDACTED]');
    expect(evmFailHealth.message).toContain(sampleTxHash);
    expect(evmFailHealth.message).toContain(sampleAddr);
    expect(evmFailHealth.message).not.toContain('infuraProjectSecret99');
    expect(evmFailHealth.message).not.toContain('quicknodeSecretToken4455');

    // 2. Solana preserves primary + backup failure context and scrubs userinfo & query keys
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes('helius-rpc.com')) {
        throw new Error('Primary Helius failed: https://devnet.helius-rpc.com/?api-key=heliusSecretABC');
      }
      throw new Error('Backup failed: https://soluser:solpass99@sol-node.example.com/rpc');
    }) as typeof fetch;

    const solDualFail = new SolanaAdapter('solana', {
      primaryUrl: 'https://devnet.helius-rpc.com/?api-key=heliusSecretABC',
      backupUrl: 'https://soluser:solpass99@sol-node.example.com/rpc',
      heliusApiKey: 'heliusSecretABC',
      timeoutMs: 100,
    });
    const solFailHealth = await solDualFail.checkHealth();
    expect(solFailHealth.ok).toBe(false);
    expect(solFailHealth.chainIdVerified).toBe(false);
    expect(solFailHealth.message).toContain('[primary]');
    expect(solFailHealth.message).toContain('[backup]');
    expect(solFailHealth.message).not.toContain('heliusSecretABC');
    expect(solFailHealth.message).not.toContain('solpass99');
    expect(solFailHealth.message).toContain('https://[REDACTED]@sol-node.example.com');

    // 3. Bitcoin sanitizes errors and masks full provider URLs across balances, fees, broadcast, status, and history
    const btcAddr = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes('btc-primary')) {
        throw new Error(
          'Primary failed at https://btcuser:btcsecret1@btc-primary.example.com/secret-path/v1?api-key=btcPrimaryKey'
        );
      }
      throw new Error(
        'Backup failed at https://btc-backup.example.com/private/endpoint?token=btcBackupTok'
      );
    }) as typeof fetch;

    const btcDualFail = new BitcoinAdapter('bitcoin', {
      primaryUrl: 'https://btcuser:btcsecret1@btc-primary.example.com/secret-path/v1?api-key=btcPrimaryKey',
      backupUrl: 'https://btc-backup.example.com/private/endpoint?token=btcBackupTok',
      maxRetries: 0,
    });

    const checks = [
      (await btcDualFail.getBalances(btcAddr)).error,
      (await btcDualFail.estimateFees()).message,
      (await btcDualFail.broadcastTransaction('0200000000')).message,
      (await btcDualFail.getTransactionStatus('a'.repeat(64))).message,
      (await btcDualFail.getTransactionHistory(btcAddr)).message,
      (await btcDualFail.checkHealth()).message,
    ];

    for (const msg of checks) {
      expect(msg).toBeTruthy();
      expect(msg).toContain('[primary]');
      expect(msg).toContain('[backup]');
      expect(msg).toContain('btc-primary.example.com/[REDACTED]');
      expect(msg).toContain('btc-backup.example.com/[REDACTED]');
      expect(msg).not.toContain('btcsecret1');
      expect(msg).not.toContain('btcPrimaryKey');
      expect(msg).not.toContain('btcBackupTok');
      expect(msg).not.toContain('/secret-path/v1');
      expect(msg).not.toContain('/private/endpoint');
    }
  });

  it('uses Alchemy alchemy_getAssetTransfers fallback for EVM history and validates custom ERC-20 & SPL token metadata', async () => {
    const walletAddr = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
    const customTokenAddr = '0x1111111111111111111111111111111111111111';
    const txHash = '0x' + 'ef'.repeat(32);

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (url.includes('alchemy.com')) {
        if (body.method === 'eth_chainId') {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: '0xaa36a7' }), {
            status: 200,
          });
        }
        if (body.method === 'alchemy_getAssetTransfers') {
          const isOutgoing = Boolean(body.params?.[0]?.fromAddress);
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: {
                transfers: isOutgoing
                  ? [
                      {
                        hash: txHash,
                        from: walletAddr,
                        to: '0x2222222222222222222222222222222222222222',
                        value: 0.25,
                        asset: 'ETH',
                        category: 'external',
                        rawContract: { value: '0x3782dace9d90000', decimal: '18' },
                        metadata: { blockTimestamp: '2026-12-20T10:00:00Z' },
                        blockNum: '0x10',
                      },
                    ]
                  : [],
              },
            }),
            { status: 200 }
          );
        }
        if (body.method === 'eth_getBalance') {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: '0xde0b6b3a7640000' }), {
            status: 200,
          });
        }
        if (body.method === 'alchemy_getTokenBalances') {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tokenBalances: [] } }), {
            status: 200,
          });
        }
        if (body.method === 'eth_call') {
          const to = String(body.params?.[0]?.to ?? '').toLowerCase();
          const data = String(body.params?.[0]?.data ?? '').toLowerCase();
          // symbol() selector 0x95d89b41, name() 0x06fdde03, decimals() 0x313ce567, balanceOf 0x70a08231
          if (to === customTokenAddr.toLowerCase()) {
            if (data.startsWith('0x313ce567')) {
              return new Response(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: body.id,
                  result: '0x' + (6).toString(16).padStart(64, '0'),
                }),
                { status: 200 }
              );
            }
            if (data.startsWith('0x95d89b41') || data.startsWith('0x06fdde03')) {
              const label = data.startsWith('0x95d89b41') ? 'MYT' : 'My Token';
              const hexBytes = Buffer.from(label, 'utf8').toString('hex');
              const encoded =
                '0x' +
                (32).toString(16).padStart(64, '0') +
                label.length.toString(16).padStart(64, '0') +
                hexBytes.padEnd(64, '0');
              return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: encoded }), {
                status: 200,
              });
            }
            if (data.startsWith('0x70a08231')) {
              return new Response(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: body.id,
                  result: '0x' + (15_000_000).toString(16).padStart(64, '0'),
                }),
                { status: 200 }
              );
            }
          }
          return new Response(
            JSON.stringify({
              jsonrpc: '2.0',
              id: body.id,
              result: '0x' + (0).toString(16).padStart(64, '0'),
            }),
            { status: 200 }
          );
        }
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const sepoliaAdapter = new EvmAdapter('sepolia', {
      primaryUrl: 'https://eth-sepolia.g.alchemy.com/v2/testAlchemyKey99',
      expectedChainId: 11155111,
      alchemyApiKey: 'testAlchemyKey99',
      maxRetries: 0,
    });

    const hist = await sepoliaAdapter.getTransactionHistory(walletAddr, 10);
    expect(hist.status).toBe('ok');
    expect(hist.data).toHaveLength(1);
    expect(hist.data?.[0]?.hash).toBe(txHash);
    expect(hist.data?.[0]?.type).toBe('send');
    expect(hist.data?.[0]?.networkId).toBe('sepolia');

    const badMeta = await sepoliaAdapter.inspectTokenMetadata('not-an-address');
    expect(badMeta.status).toBe('error');

    const tokenMeta = await sepoliaAdapter.inspectTokenMetadata(customTokenAddr);
    expect(tokenMeta.status).toBe('ok');
    expect(tokenMeta.data?.symbol).toBe('MYT');
    expect(tokenMeta.data?.name).toBe('My Token');
    expect(tokenMeta.data?.decimals).toBe(6);
    expect(tokenMeta.data?.verified).toBe(false);

    const bal = await sepoliaAdapter.getBalances(walletAddr, [
      {
        networkId: 'sepolia',
        contractAddress: customTokenAddr,
        symbol: 'MYT',
        name: 'My Token',
        decimals: 6,
        verified: false,
        source: 'onchain_rpc',
      },
    ]);
    expect(bal.status).toBe('ok');
    const customBal = bal.tokens.find(
      (t) => t.contractAddress?.toLowerCase() === customTokenAddr.toLowerCase()
    );
    expect(customBal?.formattedBalance).toBe('15');
    expect(customBal?.symbol).toBe('MYT');

    // Solana SPL mint inspection validates parsed mint account on-chain
    const devnetGenesis = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
    const splMint = 'So11111111111111111111111111111111111111112';
    globalThis.fetch = vi.fn(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (body.method === 'getGenesisHash') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: devnetGenesis }), {
          status: 200,
        });
      }
      if (body.method === 'getAccountInfo') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              context: { slot: 10 },
              value: {
                lamports: 1000000,
                owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
                executable: false,
                rentEpoch: 0,
                space: 82,
                data: { program: 'spl-token', space: 82, parsed: { type: 'mint', info: { decimals: 9 } } },
              },
            },
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const solDev = new SolanaAdapter('solana-devnet', {
      primaryUrl: 'https://api.devnet.solana.com',
      timeoutMs: 2000,
    });
    const splMeta = await solDev.inspectTokenMetadata(splMint);
    expect(splMeta.status).toBe('ok');
    expect(splMeta.data?.decimals).toBe(9);
  });
});
