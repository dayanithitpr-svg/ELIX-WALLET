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
    supportsSwaps: false,
    supportsBridge: false,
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

export function getExplorerTxUrl(networkId: NetworkId, hash: string): string {
  const net = SUPPORTED_NETWORKS[networkId];
  return `${net.explorerUrl}${net.txExplorerPath.replace('{hash}', encodeURIComponent(hash))}`;
}

export function getExplorerAddressUrl(networkId: NetworkId, address: string): string {
  const net = SUPPORTED_NETWORKS[networkId];
  return `${net.explorerUrl}${net.addressExplorerPath.replace('{address}', encodeURIComponent(address))}`;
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
];
