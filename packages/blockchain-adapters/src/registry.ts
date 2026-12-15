import {
  SUPPORTED_NETWORKS,
  type NetworkId,
} from '@wallet/shared';
import { EvmAdapter } from './evm/EvmAdapter.js';
import { BitcoinAdapter } from './bitcoin/BitcoinAdapter.js';
import { SolanaAdapter } from './solana/SolanaAdapter.js';
import type { BlockchainAdapter, RpcEndpointConfig } from './types.js';

export type AdapterConfigMap = Partial<Record<NetworkId, RpcEndpointConfig>>;

export class BlockchainAdapterRegistry {
  private readonly adapters = new Map<NetworkId, BlockchainAdapter>();

  constructor(configs: AdapterConfigMap) {
    for (const networkId of Object.keys(SUPPORTED_NETWORKS) as NetworkId[]) {
      const net = SUPPORTED_NETWORKS[networkId];
      const cfg = configs[networkId] ?? {};
      if (net.family === 'evm') {
        this.adapters.set(networkId, new EvmAdapter(networkId, cfg));
      } else if (net.family === 'bitcoin') {
        this.adapters.set(
          networkId,
          new BitcoinAdapter(networkId as 'bitcoin' | 'bitcoin-testnet', cfg)
        );
      } else if (net.family === 'solana') {
        this.adapters.set(
          networkId,
          new SolanaAdapter(networkId as 'solana' | 'solana-devnet', cfg)
        );
      }
    }
  }

  get(networkId: NetworkId): BlockchainAdapter {
    const adapter = this.adapters.get(networkId);
    if (!adapter) {
      throw new Error(`Unsupported network: ${networkId}`);
    }
    return adapter;
  }

  getEvm(networkId: NetworkId): EvmAdapter {
    const adapter = this.get(networkId);
    if (!(adapter instanceof EvmAdapter)) {
      throw new Error(`${networkId} is not an EVM adapter`);
    }
    return adapter;
  }

  getBitcoin(networkId: 'bitcoin' | 'bitcoin-testnet' = 'bitcoin'): BitcoinAdapter {
    const adapter = this.get(networkId);
    if (!(adapter instanceof BitcoinAdapter)) {
      throw new Error(`${networkId} is not a Bitcoin adapter`);
    }
    return adapter;
  }

  getSolana(networkId: 'solana' | 'solana-devnet' = 'solana'): SolanaAdapter {
    const adapter = this.get(networkId);
    if (!(adapter instanceof SolanaAdapter)) {
      throw new Error(`${networkId} is not a Solana adapter`);
    }
    return adapter;
  }

  listIds(): NetworkId[] {
    return Array.from(this.adapters.keys());
  }
}
