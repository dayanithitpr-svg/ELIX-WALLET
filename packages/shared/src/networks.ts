export type ChainFamily = 'evm' | 'bitcoin' | 'solana';

export type NetworkId =
  | 'ethereum'
  | 'bsc'
  | 'polygon'
  | 'arbitrum'
  | 'optimism'
  | 'avalanche'
  | 'bitcoin'
  | 'solana'
  | 'sepolia'
  | 'bitcoin-testnet'
  | 'solana-devnet';

export interface NetworkConfig {
  id: NetworkId;
  name: string;
  shortName: string;
  family: ChainFamily;
  chainId: number | null; // null for non-EVM chains
  nativeSymbol: string;
  nativeName: string;
  nativeDecimals: number;
  derivationPathTemplate: string; // e.g. m/44'/60'/0'/0/{index}
  coingeckoId: string;
  coingeckoAssetPlatform?: string;
  explorerUrl: string;
  txExplorerPath: string;
  addressExplorerPath: string;
  isTestnet: boolean;
  supportsEip1559: boolean;
  supportsSwaps: boolean;
  supportsBridge: boolean;
  wrappedNativeAddress?: string;
  color: string;
}

export const SUPPORTED_NETWORKS: Record<NetworkId, NetworkConfig> = {
  ethereum: {
    id: 'ethereum',
    name: 'Ethereum Mainnet',
    shortName: 'Ethereum',
    family: 'evm',
    chainId: 1,
    nativeSymbol: 'ETH',
    nativeName: 'Ether',
    nativeDecimals: 18,
    derivationPathTemplate: "m/44'/60'/0'/0/{index}",
    coingeckoId: 'ethereum',
    coingeckoAssetPlatform: 'ethereum',
    explorerUrl: 'https://etherscan.io',
    txExplorerPath: '/tx/{hash}',
    addressExplorerPath: '/address/{address}',
    isTestnet: false,
    supportsEip1559: true,
    supportsSwaps: true,
    supportsBridge: true,
    wrappedNativeAddress: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
    color: '#627EEA',
  },
  bsc: {
    id: 'bsc',
    name: 'BNB Smart Chain',
    shortName: 'BNB Chain',
    family: 'evm',
    chainId: 56,
    nativeSymbol: 'BNB',
    nativeName: 'BNB',
    nativeDecimals: 18,
    derivationPathTemplate: "m/44'/60'/0'/0/{index}",
    coingeckoId: 'binancecoin',
    coingeckoAssetPlatform: 'binance-smart-chain',
    explorerUrl: 'https://bscscan.com',
    txExplorerPath: '/tx/{hash}',
    addressExplorerPath: '/address/{address}',
    isTestnet: false,
    supportsEip1559: false,
    supportsSwaps: true,
    supportsBridge: true,
    wrappedNativeAddress: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c',
    color: '#F3BA2F',
  },
  polygon: {
    id: 'polygon',
    name: 'Polygon PoS',
    shortName: 'Polygon',
    family: 'evm',
    chainId: 137,
    nativeSymbol: 'POL',
    nativeName: 'POL (ex-MATIC)',
    nativeDecimals: 18,
    derivationPathTemplate: "m/44'/60'/0'/0/{index}",
    coingeckoId: 'polygon-ecosystem-token',
    coingeckoAssetPlatform: 'polygon-pos',
    explorerUrl: 'https://polygonscan.com',
    txExplorerPath: '/tx/{hash}',
    addressExplorerPath: '/address/{address}',
    isTestnet: false,
    supportsEip1559: true,
    supportsSwaps: true,
    supportsBridge: true,
    wrappedNativeAddress: '0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270',
    color: '#8247E5',
  },
  arbitrum: {
    id: 'arbitrum',
    name: 'Arbitrum One',
    shortName: 'Arbitrum',
    family: 'evm',
    chainId: 42161,
    nativeSymbol: 'ETH',
    nativeName: 'Ether',
    nativeDecimals: 18,
    derivationPathTemplate: "m/44'/60'/0'/0/{index}",
    coingeckoId: 'ethereum',
    coingeckoAssetPlatform: 'arbitrum-one',
    explorerUrl: 'https://arbiscan.io',
    txExplorerPath: '/tx/{hash}',
    addressExplorerPath: '/address/{address}',
    isTestnet: false,
    supportsEip1559: true,
    supportsSwaps: true,
    supportsBridge: true,
    wrappedNativeAddress: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1',
    color: '#28A0F0',
  },
  optimism: {
    id: 'optimism',
    name: 'Optimism',
    shortName: 'Optimism',
    family: 'evm',
    chainId: 10,
    nativeSymbol: 'ETH',
    nativeName: 'Ether',
    nativeDecimals: 18,
    derivationPathTemplate: "m/44'/60'/0'/0/{index}",
    coingeckoId: 'ethereum',
    coingeckoAssetPlatform: 'optimistic-ethereum',
    explorerUrl: 'https://optimistic.etherscan.io',
    txExplorerPath: '/tx/{hash}',
    addressExplorerPath: '/address/{address}',
    isTestnet: false,
    supportsEip1559: true,
    supportsSwaps: true,
    supportsBridge: true,
    wrappedNativeAddress: '0x4200000000000000000000000000000000000006',
    color: '#FF0420',
  },
  avalanche: {
    id: 'avalanche',
    name: 'Avalanche C-Chain',
    shortName: 'Avalanche',
    family: 'evm',
    chainId: 43114,
    nativeSymbol: 'AVAX',
    nativeName: 'Avalanche',
    nativeDecimals: 18,
    derivationPathTemplate: "m/44'/60'/0'/0/{index}",
    coingeckoId: 'avalanche-2',
    coingeckoAssetPlatform: 'avalanche',
    explorerUrl: 'https://snowtrace.io',
    txExplorerPath: '/tx/{hash}',
    addressExplorerPath: '/address/{address}',
    isTestnet: false,
    supportsEip1559: true,
    supportsSwaps: true,
    supportsBridge: true,
    wrappedNativeAddress: '0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7',
    color: '#E84142',
  },
  bitcoin: {
    id: 'bitcoin',
    name: 'Bitcoin Mainnet',
    shortName: 'Bitcoin',
    family: 'bitcoin',
    chainId: null,
    nativeSymbol: 'BTC',
    nativeName: 'Bitcoin',
    nativeDecimals: 8,
    derivationPathTemplate: "m/84'/0'/0'/0/{index}",
    coingeckoId: 'bitcoin',
    explorerUrl: 'https://mempool.space',
    txExplorerPath: '/tx/{hash}',
    addressExplorerPath: '/address/{address}',
    isTestnet: false,
    supportsEip1559: false,
    supportsSwaps: false,
    supportsBridge: false,
    color: '#F7931A',
  },
  solana: {
    id: 'solana',
    name: 'Solana Mainnet',
    shortName: 'Solana',
    family: 'solana',
    chainId: null,
    nativeSymbol: 'SOL',
    nativeName: 'Solana',
    nativeDecimals: 9,
    derivationPathTemplate: "m/44'/501'/{index}'/0'",
    coingeckoId: 'solana',
    coingeckoAssetPlatform: 'solana',
    explorerUrl: 'https://solscan.io',
    txExplorerPath: '/tx/{hash}',
    addressExplorerPath: '/account/{address}',
    isTestnet: false,
    supportsEip1559: false,
    supportsSwaps: true,
    supportsBridge: false,
    wrappedNativeAddress: 'So11111111111111111111111111111111111111112',
    color: '#14F195',
  },
  sepolia: {
    id: 'sepolia',
    name: 'Ethereum Sepolia',
    shortName: 'Sepolia',
    family: 'evm',
    chainId: 11155111,
    nativeSymbol: 'ETH',
    nativeName: 'Sepolia Ether',
    nativeDecimals: 18,
    derivationPathTemplate: "m/44'/60'/0'/0/{index}",
    coingeckoId: 'ethereum',
    explorerUrl: 'https://sepolia.etherscan.io',
    txExplorerPath: '/tx/{hash}',
    addressExplorerPath: '/address/{address}',
    isTestnet: true,
    supportsEip1559: true,
    supportsSwaps: true,
    supportsBridge: false,
    wrappedNativeAddress: '0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14',
    color: '#9CA3AF',
  },
  'bitcoin-testnet': {
    id: 'bitcoin-testnet',
    name: 'Bitcoin Testnet',
    shortName: 'BTC Testnet',
    family: 'bitcoin',
    chainId: null,
    nativeSymbol: 'tBTC',
    nativeName: 'Testnet Bitcoin',
    nativeDecimals: 8,
    derivationPathTemplate: "m/84'/1'/0'/0/{index}",
    coingeckoId: 'bitcoin',
    explorerUrl: 'https://mempool.space/testnet',
    txExplorerPath: '/tx/{hash}',
    addressExplorerPath: '/address/{address}',
    isTestnet: true,
    supportsEip1559: false,
    supportsSwaps: false,
    supportsBridge: false,
    color: '#D97706',
  },
  'solana-devnet': {
    id: 'solana-devnet',
    name: 'Solana Devnet',
    shortName: 'SOL Devnet',
    family: 'solana',
    chainId: null,
    nativeSymbol: 'SOL',
    nativeName: 'Devnet Solana',
    nativeDecimals: 9,
    derivationPathTemplate: "m/44'/501'/{index}'/0'",
    coingeckoId: 'solana',
    explorerUrl: 'https://solscan.io',
    txExplorerPath: '/tx/{hash}?cluster=devnet',
    addressExplorerPath: '/account/{address}?cluster=devnet',
    isTestnet: true,
    supportsEip1559: false,
    supportsSwaps: false,
    supportsBridge: false,
    color: '#0D9488',
  },
};

export const MAINNET_NETWORK_IDS: NetworkId[] = [
  'ethereum',
  'bsc',
  'polygon',
  'arbitrum',
  'optimism',
  'avalanche',
  'bitcoin',
  'solana',
];

export const TESTNET_NETWORK_IDS: NetworkId[] = [
  'sepolia',
  'bitcoin-testnet',
  'solana-devnet',
];

export const EVM_MAINNET_IDS: NetworkId[] = [
  'ethereum',
  'bsc',
  'polygon',
  'arbitrum',
  'optimism',
  'avalanche',
];

export function isValidTxHashForNetwork(networkId: NetworkId, hash: string): boolean {
  const net = SUPPORTED_NETWORKS[networkId];
  const trimmed = hash.trim();
  if (!net || !trimmed) return false;
  if (net.family === 'evm') return /^0x[a-fA-F0-9]{64}$/.test(trimmed);
  if (net.family === 'bitcoin') return /^[a-fA-F0-9]{64}$/.test(trimmed);
  return /^[1-9A-HJ-NP-Za-km-z]{43,88}$/.test(trimmed);
}

export function getTrustedExplorerTxUrl(networkId: NetworkId, hash: string): string | null {
  const net = SUPPORTED_NETWORKS[networkId];
  const trimmed = hash.trim();
  if (!net || !isValidTxHashForNetwork(networkId, trimmed)) {
    return null;
  }
  try {
    const base = new URL(net.explorerUrl);
    if (base.protocol !== 'https:') return null;
    const candidate = new URL(`${net.explorerUrl}${net.txExplorerPath.replace('{hash}', encodeURIComponent(trimmed))}`);
    if (candidate.origin !== base.origin || candidate.protocol !== 'https:') {
      return null;
    }
    return candidate.toString();
  } catch {
    return null;
  }
}

export function getExplorerTxUrl(networkId: NetworkId, hash: string): string {
  const trusted = getTrustedExplorerTxUrl(networkId, hash);
  if (trusted) return trusted;
  const net = SUPPORTED_NETWORKS[networkId];
  if (!net) return '';
  const trimmed = hash.trim();
  if (!trimmed) return net.explorerUrl;
  return `${net.explorerUrl}${net.txExplorerPath.replace('{hash}', encodeURIComponent(trimmed))}`;
}

export function getExplorerAddressUrl(networkId: NetworkId, address: string): string {
  const net = SUPPORTED_NETWORKS[networkId];
  if (!net) return '';
  return `${net.explorerUrl}${net.addressExplorerPath.replace('{address}', encodeURIComponent(address.trim()))}`;
}

export interface DefaultTokenDef {
  networkId: NetworkId;
  address: string;
  symbol: string;
  name: string;
  decimals: number;
  coingeckoId: string;
  logoUri?: string;
}

export const WELL_KNOWN_TOKENS: DefaultTokenDef[] = [
  // Ethereum ERC-20
  {
    networkId: 'ethereum',
    address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    symbol: 'USDC',
    name: 'USD Coin',
    decimals: 6,
    coingeckoId: 'usd-coin',
  },
  {
    networkId: 'ethereum',
    address: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
    symbol: 'USDT',
    name: 'Tether USD',
    decimals: 6,
    coingeckoId: 'tether',
  },
  {
    networkId: 'ethereum',
    address: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599',
    symbol: 'WBTC',
    name: 'Wrapped BTC',
    decimals: 8,
    coingeckoId: 'wrapped-bitcoin',
  },
  // BSC BEP-20
  {
    networkId: 'bsc',
    address: '0x55d398326f99059fF775485246999027B3197955',
    symbol: 'USDT',
    name: 'Tether USD',
    decimals: 18,
    coingeckoId: 'tether',
  },
  {
    networkId: 'bsc',
    address: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d',
    symbol: 'USDC',
    name: 'USD Coin',
    decimals: 18,
    coingeckoId: 'usd-coin',
  },
  // Polygon
  {
    networkId: 'polygon',
    address: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
    symbol: 'USDC',
    name: 'USD Coin',
    decimals: 6,
    coingeckoId: 'usd-coin',
  },
  {
    networkId: 'polygon',
    address: '0xc2132D05D31c914a87C6611C10748AEb04B58e8F',
    symbol: 'USDT',
    name: 'Tether USD',
    decimals: 6,
    coingeckoId: 'tether',
  },
  // Arbitrum
  {
    networkId: 'arbitrum',
    address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
    symbol: 'USDC',
    name: 'USD Coin',
    decimals: 6,
    coingeckoId: 'usd-coin',
  },
  {
    networkId: 'arbitrum',
    address: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9',
    symbol: 'USDT',
    name: 'Tether USD',
    decimals: 6,
    coingeckoId: 'tether',
  },
  // Optimism
  {
    networkId: 'optimism',
    address: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85',
    symbol: 'USDC',
    name: 'USD Coin',
    decimals: 6,
    coingeckoId: 'usd-coin',
  },
  // Avalanche
  {
    networkId: 'avalanche',
    address: '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E',
    symbol: 'USDC',
    name: 'USD Coin',
    decimals: 6,
    coingeckoId: 'usd-coin',
  },
  // Solana SPL
  {
    networkId: 'solana',
    address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    symbol: 'USDC',
    name: 'USD Coin',
    decimals: 6,
    coingeckoId: 'usd-coin',
  },
  {
    networkId: 'solana',
    address: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
    symbol: 'USDT',
    name: 'Tether USD',
    decimals: 6,
    coingeckoId: 'tether',
  },
  // Ethereum Sepolia canonical test tokens
  {
    networkId: 'sepolia',
    address: '0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14',
    symbol: 'WETH',
    name: 'Wrapped Ether (Sepolia)',
    decimals: 18,
    coingeckoId: 'ethereum',
  },
  {
    networkId: 'sepolia',
    address: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
    symbol: 'USDC',
    name: 'USD Coin (Sepolia)',
    decimals: 6,
    coingeckoId: 'usd-coin',
  },
];

export type NetworkEnvironment = 'mainnet' | 'testnet';
export type NetworkEnvironmentBadgeLabel = 'Mainnet' | 'Testnet' | 'Devnet';

/**
 * Returns the UI environment badge label for a supported network.
 */
export function getNetworkEnvironmentLabel(networkId: NetworkId): NetworkEnvironmentBadgeLabel {
  if (networkId === 'solana-devnet') return 'Devnet';
  return SUPPORTED_NETWORKS[networkId]?.isTestnet ? 'Testnet' : 'Mainnet';
}

/**
 * Returns configured network IDs strictly belonging to either Mainnet or Testnet/Devnet.
 */
export function getNetworksForEnvironment(environment: NetworkEnvironment): NetworkId[] {
  return environment === 'testnet' ? [...TESTNET_NETWORK_IDS] : [...MAINNET_NETWORK_IDS];
}

/**
 * Returns an accurate human-readable expected address format hint for the selected network.
 */
export function getExpectedAddressFormatHint(networkId: NetworkId): string {
  const net = SUPPORTED_NETWORKS[networkId];
  if (!net) return 'Enter recipient address';
  if (net.family === 'evm') {
    return net.isTestnet && net.chainId !== null
      ? `0x... (${net.shortName} EVM address, Chain ID ${net.chainId})`
      : `0x... (${net.shortName} EVM address)`;
  }
  if (net.family === 'bitcoin') {
    return net.isTestnet
      ? 'tb1... / m... / n... / 2... (Bitcoin Testnet)'
      : 'bc1... / 1... / 3... (Bitcoin Mainnet)';
  }
  return net.isTestnet ? 'Base58 address (Solana Devnet)' : 'Base58 address (Solana Mainnet)';
}

/**
 * Validates address format against the specific chain family and Mainnet/Testnet network.
 */
export function isValidRecipientAddressForNetwork(
  networkId: NetworkId,
  address: string
): { valid: boolean; reason?: string } {
  const net = SUPPORTED_NETWORKS[networkId];
  const trimmed = address.trim();
  if (!net || !trimmed) {
    return { valid: false, reason: 'Recipient address is required.' };
  }

  if (net.family === 'evm') {
    if (!/^0x[a-fA-F0-9]{40}$/.test(trimmed)) {
      return {
        valid: false,
        reason: `Invalid ${net.name} address. Expected 0x... (42-character EVM hex address).`,
      };
    }
    return { valid: true };
  }

  if (net.family === 'bitcoin') {
    const isMainnetFormat = /^(bc1[ac-hj-np-z02-9]{25,87}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})$/i.test(trimmed);
    const isTestnetFormat = /^(tb1[ac-hj-np-z02-9]{25,87}|[mn2][a-km-zA-HJ-NP-Z1-9]{25,34})$/i.test(trimmed);
    if (net.isTestnet) {
      if (!isTestnetFormat) {
        return {
          valid: false,
          reason: isMainnetFormat
            ? 'Bitcoin Mainnet address cannot be used on Bitcoin Testnet. Expected tb1..., m..., n..., or 2....'
            : 'Invalid Bitcoin Testnet address. Expected tb1..., m..., n..., or 2....',
        };
      }
      return { valid: true };
    }
    if (!isMainnetFormat) {
      return {
        valid: false,
        reason: isTestnetFormat
          ? 'Bitcoin Testnet address cannot be used on Bitcoin Mainnet. Expected bc1..., 1..., or 3....'
          : 'Invalid Bitcoin Mainnet address. Expected bc1..., 1..., or 3....',
      };
    }
    return { valid: true };
  }

  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(trimmed)) {
    return {
      valid: false,
      reason: `Invalid ${net.name} address. Expected a Solana Base58 address.`,
    };
  }
  return { valid: true };
}

export interface NetworkAssetRegistryResult {
  native: {
    symbol: string;
    name: string;
    decimals: number;
    label: 'Native';
  };
  tokens: Array<{
    address: string;
    symbol: string;
    name: string;
    decimals: number;
    coingeckoId?: string;
    logoUri?: string;
    label: 'Token';
  }>;
}

/**
 * Returns the native coin and configured/custom tokens belonging strictly to the specified network.
 */
export function getConfiguredAssetsForNetwork(
  networkId: NetworkId,
  customTokens: Array<{
    networkId: NetworkId;
    contractAddress: string;
    symbol: string;
    name: string;
    decimals: number;
    coingeckoId?: string;
    logoUri?: string;
  }> = []
): NetworkAssetRegistryResult {
  const net = SUPPORTED_NETWORKS[networkId];
  const byAddr = new Map<string, NetworkAssetRegistryResult['tokens'][number]>();

  for (const wk of WELL_KNOWN_TOKENS) {
    if (wk.networkId !== networkId) continue;
    const key = net.family === 'evm' ? wk.address.toLowerCase() : wk.address;
    byAddr.set(key, {
      address: wk.address,
      symbol: wk.symbol,
      name: wk.name,
      decimals: wk.decimals,
      coingeckoId: wk.coingeckoId,
      logoUri: wk.logoUri,
      label: 'Token',
    });
  }

  for (const ct of customTokens) {
    if (ct.networkId !== networkId) continue;
    const key = net.family === 'evm' ? ct.contractAddress.toLowerCase() : ct.contractAddress;
    if (!byAddr.has(key)) {
      byAddr.set(key, {
        address: ct.contractAddress,
        symbol: ct.symbol,
        name: ct.name,
        decimals: ct.decimals,
        coingeckoId: ct.coingeckoId,
        logoUri: ct.logoUri,
        label: 'Token',
      });
    }
  }

  return {
    native: {
      symbol: net.nativeSymbol,
      name: net.nativeName,
      decimals: net.nativeDecimals,
      label: 'Native',
    },
    tokens: Array.from(byAddr.values()),
  };
}

export interface ParsedScannedRecipientResult {
  valid: boolean;
  address: string;
  parsedScheme?: 'ethereum' | 'bitcoin' | 'solana';
  parsedChainId?: number;
  reason?: string;
}

/**
 * Parses a scanned QR string or payment URI (EIP-681, BIP-21, Solana Pay) and validates
 * it strictly against the currently selected network without ever silently switching networks.
 */
export function parseAndValidateScannedRecipient(
  networkId: NetworkId,
  rawQrText: string
): ParsedScannedRecipientResult {
  const net = SUPPORTED_NETWORKS[networkId];
  const raw = rawQrText.trim();
  if (!net || !raw) {
    return { valid: false, address: '', reason: 'Scanned QR code is empty.' };
  }

  let scheme: 'ethereum' | 'bitcoin' | 'solana' | undefined;
  let body = raw;
  const schemeMatch = /^(ethereum|bitcoin|solana):(.*)$/i.exec(raw);
  if (schemeMatch) {
    scheme = schemeMatch[1]!.toLowerCase() as 'ethereum' | 'bitcoin' | 'solana';
    body = (schemeMatch[2] ?? '').replace(/^\/+/, '');
    if (
      (scheme === 'ethereum' && net.family !== 'evm') ||
      (scheme === 'bitcoin' && net.family !== 'bitcoin') ||
      (scheme === 'solana' && net.family !== 'solana')
    ) {
      return {
        valid: false,
        address: '',
        parsedScheme: scheme,
        reason: `Scanned ${scheme} payment QR does not match selected network ${net.name}.`,
      };
    }
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
    return {
      valid: false,
      address: '',
      reason: `Unsupported QR URI scheme for ${net.name}.`,
    };
  }

  const [pathPart = '', queryPart = ''] = body.split('?');
  let extractedAddress = pathPart.trim();
  let parsedChainId: number | undefined;

  if (scheme === 'ethereum' || (net.family === 'evm' && pathPart.includes('@'))) {
    const atIdx = pathPart.indexOf('@');
    if (atIdx !== -1) {
      extractedAddress = pathPart.slice(0, atIdx).trim();
      const chainRaw = pathPart.slice(atIdx + 1).trim();
      if (!/^\d+$/.test(chainRaw)) {
        return {
          valid: false,
          address: '',
          parsedScheme: scheme,
          reason: 'Malformed chain ID in scanned EIP-681 payment QR.',
        };
      }
      parsedChainId = Number(chainRaw);
      if (net.chainId !== null && parsedChainId !== net.chainId) {
        return {
          valid: false,
          address: '',
          parsedScheme: scheme,
          parsedChainId,
          reason: `Scanned QR targets Chain ID ${parsedChainId}, which does not match ${net.name} (Chain ID ${net.chainId}).`,
        };
      }
    }
  }

  if (net.family === 'solana' && queryPart) {
    const params = new URLSearchParams(queryPart);
    const cluster = params.get('cluster')?.trim().toLowerCase();
    if (cluster) {
      if (networkId === 'solana' && (cluster === 'devnet' || cluster === 'testnet')) {
        return {
          valid: false,
          address: '',
          parsedScheme: scheme,
          reason: `Scanned Solana ${cluster} QR cannot be used on Solana Mainnet.`,
        };
      }
      if (networkId === 'solana-devnet' && (cluster === 'mainnet' || cluster === 'mainnet-beta')) {
        return {
          valid: false,
          address: '',
          parsedScheme: scheme,
          reason: 'Scanned Solana Mainnet QR cannot be used on Solana Devnet.',
        };
      }
    }
  }

  const addrCheck = isValidRecipientAddressForNetwork(networkId, extractedAddress);
  if (!addrCheck.valid) {
    return {
      valid: false,
      address: '',
      parsedScheme: scheme,
      parsedChainId,
      reason: addrCheck.reason ?? `Invalid recipient address for ${net.name}.`,
    };
  }

  return {
    valid: true,
    address: extractedAddress,
    parsedScheme: scheme,
    parsedChainId,
  };
}
