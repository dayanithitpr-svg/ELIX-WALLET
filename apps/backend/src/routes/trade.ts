import { Router } from 'express';
import { z } from 'zod';
import { SUPPORTED_NETWORKS, type NetworkId } from '@wallet/shared';
import type { AppConfig } from '../config/env.js';
import type { SwapService } from '../services/swapService.js';
import type { BridgeService } from '../services/bridgeService.js';
import type { FiatRampService } from '../services/fiatRampService.js';
import type { AuditService } from '../services/auditService.js';
import { assertMainnetAllowed, validateBody } from '../middleware/security.js';
import { asyncHandler } from '../utils/asyncHandler.js';

const networkIdEnum = z.enum(
  Object.keys(SUPPORTED_NETWORKS) as [NetworkId, ...NetworkId[]]
);

const swapQuoteSchema = z.object({
  networkId: networkIdEnum,
  sellToken: z.string().min(1),
  buyToken: z.string().min(1),
  sellAmountBaseUnits: z.string().regex(/^\d+$/),
  takerAddress: z.string().min(10),
  slippageBps: z.number().int().min(1).max(5000).default(50),
});

const approvalTxSchema = z.object({
  networkId: networkIdEnum.optional(),
  tokenAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
  spenderAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
  amountBaseUnits: z.string().regex(/^\d+$/),
});

const bridgeQuoteSchema = z.object({
  fromNetworkId: networkIdEnum,
  toNetworkId: networkIdEnum,
  fromTokenAddress: z.string().min(1),
  toTokenAddress: z.string().min(1),
  fromAmountBaseUnits: z.string().regex(/^\d+$/),
  fromAddress: z.string().min(10),
  toAddress: z.string().min(10),
  slippage: z.number().min(0.001).max(0.25).default(0.005),
});

const fiatSessionSchema = z.object({
  mode: z.enum(['buy', 'sell']),
  provider: z.enum(['transak', 'moonpay']),
  fiatCurrency: z.string().min(3).max(5),
  fiatAmount: z.number().positive().optional(),
  cryptoCurrency: z.string().min(2).max(12),
  cryptoAmount: z.number().positive().optional(),
  networkId: networkIdEnum,
  walletAddress: z.string().min(10),
  countryCode: z.string().length(2).optional(),
});

export function createTradeRouter(
  config: AppConfig,
  swapService: SwapService,
  bridgeService: BridgeService,
  fiatRampService: FiatRampService,
  audit: AuditService
) {
  const router = Router();

  router.get('/swap/networks', (_req, res) => {
    res.json({ networks: swapService.getSupportedSwapNetworks() });
  });

  router.get('/swap/tokens/:networkId', (req, res) => {
    const netId = req.params.networkId as NetworkId;
    if (!(netId in SUPPORTED_NETWORKS)) {
      res.status(400).json({ error: 'INVALID_NETWORK' });
      return;
    }
    res.json({ networkId: netId, tokens: swapService.getDiscoverableTokens(netId) });
  });

  router.post(
    '/swap/approval-tx',
    validateBody(approvalTxSchema),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof approvalTxSchema>;
      if (body.networkId) {
        if (SUPPORTED_NETWORKS[body.networkId].family !== 'evm') {
          res.status(400).json({
            error: 'INVALID_NETWORK_FAMILY',
            message: `ERC-20 approvals only apply to EVM networks (${body.networkId} rejected).`,
          });
          return;
        }
        const mainnetBlock = assertMainnetAllowed(config, body.networkId);
        if (mainnetBlock) {
          await audit.record({
            eventType: 'MAINNET_APPROVAL_BLOCKED',
            severity: 'warning',
            ipAddress: req.ip,
            metadata: { networkId: body.networkId },
          });
          res.status(403).json({
            error: 'MAINNET_TRANSACTIONS_DISABLED',
            message: mainnetBlock,
          });
          return;
        }
      } else if (!config.enableMainnetTransactions) {
        await audit.record({
          eventType: 'MAINNET_APPROVAL_BLOCKED',
          severity: 'warning',
          ipAddress: req.ip,
          metadata: { reason: 'missing_testnet_network_id' },
        });
        res.status(403).json({
          error: 'MAINNET_TRANSACTIONS_DISABLED',
          message:
            'Specify a testnet networkId or explicitly enable ENABLE_MAINNET_TRANSACTIONS=true before preparing ERC-20 approvals.',
        });
        return;
      }

      const tx = swapService.buildErc20ApprovalTx({
        tokenAddress: body.tokenAddress as `0x${string}`,
        spenderAddress: body.spenderAddress as `0x${string}`,
        amountBaseUnits: body.amountBaseUnits,
      });
      res.json({ status: 'ok', approvalTx: tx });
    })
  );

  router.post(
    '/swap/quote',
    validateBody(swapQuoteSchema),
    asyncHandler(async (req, res) => {
      const mainnetBlock = assertMainnetAllowed(config, req.body.networkId);
      if (mainnetBlock) {
        await audit.record({
          eventType: 'MAINNET_SWAP_BLOCKED',
          severity: 'warning',
          ipAddress: req.ip,
          metadata: { networkId: req.body.networkId },
        });
        res.status(403).json({
          error: 'MAINNET_TRANSACTIONS_DISABLED',
          message: mainnetBlock,
        });
        return;
      }
      const result = await swapService.getQuote(req.body);
      res.json(result);
    })
  );

  router.get('/bridge/networks', (_req, res) => {
    res.json({ networks: bridgeService.getSupportedBridgeNetworks() });
  });

  router.get(
    '/bridge/chains',
    asyncHandler(async (_req, res) => {
      const chains = await bridgeService.getLiveSupportedChains();
      res.json(chains);
    })
  );

  router.post(
    '/bridge/quote',
    validateBody(bridgeQuoteSchema),
    asyncHandler(async (req, res) => {
      const fromBlock = assertMainnetAllowed(config, req.body.fromNetworkId);
      const toBlock = assertMainnetAllowed(config, req.body.toNetworkId);
      const mainnetBlock = fromBlock ?? toBlock;
      if (mainnetBlock) {
        await audit.record({
          eventType: 'MAINNET_BRIDGE_BLOCKED',
          severity: 'warning',
          ipAddress: req.ip,
          metadata: {
            fromNetworkId: req.body.fromNetworkId,
            toNetworkId: req.body.toNetworkId,
          },
        });
        res.status(403).json({
          error: 'MAINNET_TRANSACTIONS_DISABLED',
          message: mainnetBlock,
        });
        return;
      }
      const result = await bridgeService.getQuote(req.body);
      res.json(result);
    })
  );

  router.get(
    '/bridge/status',
    asyncHandler(async (req, res) => {
      const txHash = String(req.query.txHash ?? '');
      const fromChainId = Number(req.query.fromChainId ?? 0);
      const toChainId = Number(req.query.toChainId ?? 0);
      if (!txHash || !fromChainId || !toChainId) {
        res.status(400).json({ error: 'Missing txHash, fromChainId, or toChainId' });
        return;
      }
      const supportedBridgeNets = Object.values(SUPPORTED_NETWORKS).filter(
        (n) => n.supportsBridge && n.chainId !== null
      );
      const fromNet = supportedBridgeNets.find((n) => n.chainId === fromChainId);
      const toNet = supportedBridgeNets.find((n) => n.chainId === toChainId);
      if (!fromNet || !toNet) {
        res.status(400).json({
          error: 'UNSUPPORTED_NETWORK',
          message: 'Unsupported bridge source or destination chainId.',
        });
        return;
      }
      const result = await bridgeService.getBridgeStatus({
        txHash,
        fromChainId,
        toChainId,
        bridge: typeof req.query.bridge === 'string' ? req.query.bridge : undefined,
      });
      res.json(result);
    })
  );

  router.get(
    '/fiat/capabilities',
    asyncHandler(async (_req, res) => {
      const caps = await fiatRampService.getProviderCapabilities();
      res.json(caps);
    })
  );

  router.post(
    '/fiat/session',
    validateBody(fiatSessionSchema),
    asyncHandler(async (req, res) => {
      const session = await fiatRampService.createSession(req.body);
      await audit.record({
        walletAddress: req.body.walletAddress,
        eventType: 'FIAT_RAMP_SESSION_REQUESTED',
        severity: 'info',
        ipAddress: req.ip,
        metadata: {
          provider: req.body.provider,
          mode: req.body.mode,
          fiatCurrency: req.body.fiatCurrency,
          cryptoCurrency: req.body.cryptoCurrency,
          configured: session.configured,
        },
      });
      res.json(session);
    })
  );

  router.get(
    '/fiat/orders/:walletAddress',
    asyncHandler(async (req, res) => {
      const orders = await fiatRampService.listOrders(req.params.walletAddress);
      res.json({ orders });
    })
  );

  router.post(
    '/fiat/moonpay-webhook',
    asyncHandler(async (req, res) => {
      const sig = req.get('Moonpay-Signature-V2') ?? '';
      const rawBody = JSON.stringify(req.body ?? {});
      const valid = fiatRampService.verifyMoonpayWebhookSignature(sig, rawBody);
      if (!valid) {
        res.status(401).json({ error: 'INVALID_WEBHOOK_SIGNATURE' });
        return;
      }
      await audit.record({
        eventType: 'MOONPAY_WEBHOOK_VERIFIED',
        severity: 'info',
        metadata: { type: req.body?.type ?? 'unknown' },
      });
      res.json({ received: true });
    })
  );

  return router;
}
