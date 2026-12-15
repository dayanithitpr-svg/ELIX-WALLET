import crypto from 'node:crypto';
import {
  SUPPORTED_NETWORKS,
  type FiatRampInfo,
  type FiatRampSessionRequest,
} from '@wallet/shared';
import type { AppConfig } from '../config/env.js';
import type { DataStores } from '../db/pool.js';
import { fetchProviderJson } from '../utils/httpClient.js';

const TRANSAK_NETWORK_MAP: Record<string, string> = {
  ethereum: 'ethereum',
  bsc: 'bsc',
  polygon: 'polygon',
  arbitrum: 'arbitrum',
  optimism: 'optimism',
  avalanche: 'avaxcchain',
  bitcoin: 'bitcoin',
  solana: 'solana',
};

const MOONPAY_CRYPTO_MAP: Record<string, string> = {
  ethereum: 'eth',
  bsc: 'bnb_bsc',
  polygon: 'pol_polygon',
  arbitrum: 'eth_arbitrum',
  optimism: 'eth_optimism',
  avalanche: 'avax_cchain',
  bitcoin: 'btc',
  solana: 'sol',
};

export class FiatRampService {
  constructor(
    private readonly config: AppConfig,
    private readonly stores?: DataStores
  ) {}

  private get transakPartnerApiBase(): string {
    return this.config.transakEnvironment === 'PRODUCTION'
      ? 'https://api.transak.com'
      : 'https://api-stg.transak.com';
  }

  private get transakGatewayBase(): string {
    return this.config.transakEnvironment === 'PRODUCTION'
      ? 'https://api-gateway.transak.com'
      : 'https://api-gateway-stg.transak.com';
  }

  /**
   * Queries Transak's live fiat currency endpoint to verify INR and payment method availability
   * instead of blindly assuming regional support.
   */
  async checkTransakFiatSupport(): Promise<{ checked: boolean; inrAvailable: boolean; supportedFiats: string[] }> {
    const cacheKey = `transak:fiats:${this.config.transakEnvironment}`;
    const cached = await this.stores?.cache.getJson<{ inrAvailable: boolean; supportedFiats: string[] }>(cacheKey);
    if (cached) {
      return { checked: true, ...cached };
    }

    if (!this.config.transakApiKey) {
      return { checked: false, inrAvailable: false, supportedFiats: [] };
    }

    try {
      const json = await fetchProviderJson<{
        response?: Array<{ symbol: string; isAllowed: boolean }>;
      }>(
        `${this.transakPartnerApiBase}/api/v2/currencies/fiat-currencies?apiKey=${encodeURIComponent(
          this.config.transakApiKey
        )}`,
        {
          providerName: 'Transak Fiat Currencies',
          timeoutMs: Math.min(this.config.apiTimeoutMs, 10_000),
        }
      );

      const allowed = (json.response ?? [])
        .filter((f) => f.isAllowed)
        .map((f) => f.symbol.toUpperCase());
      const inrAvailable = allowed.includes('INR');
      const result = {
        inrAvailable,
        supportedFiats: allowed.length > 0 ? allowed : ['USD', 'EUR', 'GBP'],
      };
      await this.stores?.cache.setJson(cacheKey, result, 600);
      return { checked: true, ...result };
    } catch {
      return { checked: false, inrAvailable: false, supportedFiats: [] };
    }
  }

  async getProviderCapabilities() {
    const transakFiatStatus = await this.checkTransakFiatSupport();
    return {
      enabled: this.config.enableBuySell,
      transak: {
        configured: Boolean(this.config.transakApiKey && this.config.transakApiSecret),
        environment: this.config.transakEnvironment,
        supportsBuy: true,
        supportsSell: true,
        inrSupported: transakFiatStatus.checked ? transakFiatStatus.inrAvailable : false,
        inrVerifiedByProvider: transakFiatStatus.checked,
        supportedFiats: transakFiatStatus.supportedFiats,
        paymentMethods: ['Card (Visa/Mastercard)', 'SEPA', 'ACH', 'Apple Pay', 'Regional Bank Transfer (subject to provider compliance)'],
        kycRequired: true,
        feeSummary:
          'Exact provider fee and network fee are quoted directly by Transak inside the authenticated session prior to payment.',
        disclosures: [
          'Fiat on-ramp and off-ramp are executed by Transak, a regulated third-party provider.',
          'KYC verification is mandatory and performed by Transak.',
          'INR availability depends on Transak live regional compliance and banking rail status at checkout.',
        ],
      },
      moonpay: {
        configured: Boolean(this.config.moonpayApiKey && this.config.moonpaySecretKey),
        environment: this.config.moonpayEnvironment,
        supportsBuy: true,
        supportsSell: true,
        inrSupported: false,
        inrVerifiedByProvider: true,
        supportedFiats: ['USD', 'EUR', 'GBP'],
        paymentMethods: ['Card (Visa/Mastercard)', 'Apple Pay', 'Google Pay', 'SEPA', 'UK Faster Payments', 'ACH'],
        kycRequired: true,
        feeSummary:
          'Exact provider fee and network fee are quoted inside MoonPay checkout prior to confirmation.',
        disclosures: [
          'MoonPay handles KYC verification, card/bank processing, and compliance checks.',
          'ELIX WALLET never collects or stores payment card or bank credentials.',
        ],
      },
    };
  }

  /**
   * Step 1 of Transak Create Widget URL API: exchange apiKey + apiSecret for a 7-day partner accessToken,
   * cached in Redis/memory to avoid rate limits.
   */
  private async getTransakPartnerAccessToken(): Promise<string> {
    const cacheKey = `transak:partner_token:${this.config.transakEnvironment}`;
    const cached = await this.stores?.cache.getJson<{ accessToken: string }>(cacheKey);
    if (cached?.accessToken) {
      return cached.accessToken;
    }

    const res = await fetchProviderJson<{
      data?: { accessToken?: string; expiresAt?: number };
    }>(`${this.transakPartnerApiBase}/partners/api/v2/refresh-token`, {
      method: 'POST',
      providerName: 'Transak Partner Auth',
      timeoutMs: this.config.apiTimeoutMs,
      headers: {
        'api-secret': this.config.transakApiSecret,
        'x-api-key': this.config.transakApiKey,
      },
      body: { apiKey: this.config.transakApiKey },
    });

    const token = res.data?.accessToken;
    if (!token) {
      throw new Error('Transak did not return a partner accessToken');
    }
    // Cache for 6 days (partner token expires in 7 days)
    await this.stores?.cache.setJson(cacheKey, { accessToken: token }, 6 * 24 * 3600);
    return token;
  }

  async createSession(req: FiatRampSessionRequest): Promise<FiatRampInfo> {
    if (!this.config.enableBuySell) {
      return {
        provider: req.provider,
        configured: false,
        environment: 'disabled',
        widgetUrl: null,
        supportedFiats: [],
        inrSupported: false,
        kycRequired: true,
        disclosures: [],
        feeSummary: '',
        message: 'Fiat Buy/Sell is disabled in the current environment configuration (ENABLE_BUY_SELL=false).',
      };
    }

    const net = SUPPORTED_NETWORKS[req.networkId];
    if (!net) {
      return {
        provider: req.provider,
        configured: false,
        environment: 'unknown',
        widgetUrl: null,
        supportedFiats: [],
        inrSupported: false,
        kycRequired: true,
        disclosures: [],
        feeSummary: '',
        message: `Unsupported network: ${req.networkId}`,
      };
    }

    if (req.provider === 'transak') {
      if (!this.config.transakApiKey || !this.config.transakApiSecret) {
        return {
          provider: 'transak',
          configured: false,
          environment: this.config.transakEnvironment,
          widgetUrl: null,
          supportedFiats: ['USD', 'EUR', 'GBP'],
          inrSupported: false,
          kycRequired: true,
          disclosures: [
            'Transak requires both TRANSAK_API_KEY and TRANSAK_API_SECRET for authenticated Widget Session URL creation.',
          ],
          feeSummary: 'Available after provider session creation.',
          message:
            'API Not Configured: Set TRANSAK_API_KEY and TRANSAK_API_SECRET in .env (https://dashboard.transak.com/) to create authenticated Transak sessions.',
        };
      }

      try {
        const [accessToken, fiatCheck] = await Promise.all([
          this.getTransakPartnerAccessToken(),
          this.checkTransakFiatSupport(),
        ]);

        if (req.fiatCurrency.toUpperCase() === 'INR' && fiatCheck.checked && !fiatCheck.inrAvailable) {
          return {
            provider: 'transak',
            configured: true,
            environment: this.config.transakEnvironment,
            widgetUrl: null,
            supportedFiats: fiatCheck.supportedFiats,
            inrSupported: false,
            kycRequired: true,
            disclosures: [
              'Transak live currency check indicates INR is currently unavailable for this API key / region.',
            ],
            feeSummary: 'N/A',
            message: 'INR is not currently enabled by Transak for this account/environment.',
          };
        }

        const widgetParams: Record<string, unknown> = {
          apiKey: this.config.transakApiKey,
          referrerDomain: this.config.transakReferrerDomain,
          productsAvailed: req.mode === 'sell' ? 'SELL' : 'BUY',
          fiatCurrency: req.fiatCurrency.toUpperCase(),
          cryptoCurrencyCode: req.cryptoCurrency.toUpperCase(),
          network: TRANSAK_NETWORK_MAP[req.networkId] ?? req.networkId,
          walletAddress: req.walletAddress,
          disableWalletAddressForm: true,
        };
        if (req.mode === 'buy' && req.fiatAmount) widgetParams.fiatAmount = req.fiatAmount;
        if (req.mode === 'sell' && req.cryptoAmount) widgetParams.cryptoAmount = req.cryptoAmount;

        const sessionRes = await fetchProviderJson<{
          data?: { widgetUrl?: string };
        }>(`${this.transakGatewayBase}/api/v2/auth/session`, {
          method: 'POST',
          providerName: 'Transak Session API',
          timeoutMs: this.config.apiTimeoutMs,
          headers: {
            'access-token': accessToken,
          },
          body: { widgetParams },
        });

        const widgetUrl = sessionRes.data?.widgetUrl ?? null;
        this.persistOrder(req, 'initiated');

        return {
          provider: 'transak',
          configured: true,
          environment: this.config.transakEnvironment,
          widgetUrl,
          supportedFiats: fiatCheck.supportedFiats.length > 0 ? fiatCheck.supportedFiats : ['USD', 'EUR', 'GBP'],
          inrSupported: fiatCheck.inrAvailable,
          kycRequired: true,
          disclosures: [
            'Session URL expires in 5 minutes and is single-use.',
            'KYC and payment execution are handled directly by Transak.',
          ],
          feeSummary: 'Exact fee displayed inside Transak checkout before payment.',
          message: widgetUrl ? undefined : 'Transak session did not return a widgetUrl',
        };
      } catch (err) {
        return {
          provider: 'transak',
          configured: true,
          environment: this.config.transakEnvironment,
          widgetUrl: null,
          supportedFiats: [],
          inrSupported: false,
          kycRequired: true,
          disclosures: [],
          feeSummary: '',
          message: err instanceof Error ? err.message : 'Transak session creation failed',
        };
      }
    }

    // MoonPay with strict URL-encoded HMAC-SHA256 query signature
    if (!this.config.moonpayApiKey || !this.config.moonpaySecretKey) {
      return {
        provider: 'moonpay',
        configured: false,
        environment: this.config.moonpayEnvironment,
        widgetUrl: null,
        supportedFiats: ['USD', 'EUR', 'GBP'],
        inrSupported: false,
        kycRequired: true,
        disclosures: [],
        feeSummary: '',
        message:
          'API Not Configured: Set MOONPAY_API_KEY and MOONPAY_SECRET_KEY in .env (https://dashboard.moonpay.com/) to generate signed MoonPay sessions.',
      };
    }

    const baseUrl =
      req.mode === 'sell'
        ? this.config.moonpayEnvironment === 'production'
          ? 'https://sell.moonpay.com'
          : 'https://sell-sandbox.moonpay.com'
        : this.config.moonpayEnvironment === 'production'
          ? 'https://buy.moonpay.com'
          : 'https://buy-sandbox.moonpay.com';

    const url = new URL(baseUrl);
    url.searchParams.set('apiKey', this.config.moonpayApiKey);
    url.searchParams.set(
      'currencyCode',
      MOONPAY_CRYPTO_MAP[req.networkId] ?? req.cryptoCurrency.toLowerCase()
    );
    url.searchParams.set('baseCurrencyCode', req.fiatCurrency.toLowerCase());
    if (req.mode === 'buy') {
      url.searchParams.set('walletAddress', req.walletAddress);
      if (req.fiatAmount) url.searchParams.set('baseCurrencyAmount', String(req.fiatAmount));
    } else {
      url.searchParams.set('refundWalletAddress', req.walletAddress);
      if (req.cryptoAmount) url.searchParams.set('quoteCurrencyAmount', String(req.cryptoAmount));
    }

    const signature = crypto
      .createHmac('sha256', this.config.moonpaySecretKey)
      .update(url.search)
      .digest('base64');
    url.searchParams.set('signature', signature);

    this.persistOrder(req, 'initiated');

    return {
      provider: 'moonpay',
      configured: true,
      environment: this.config.moonpayEnvironment,
      widgetUrl: url.toString(),
      supportedFiats: ['USD', 'EUR', 'GBP'],
      inrSupported: false,
      kycRequired: true,
      disclosures: [
        'MoonPay handles KYC verification and card/bank settlement.',
        'INR is not supported on MoonPay; use USD, EUR, or GBP.',
      ],
      feeSummary: 'Exact fee displayed inside MoonPay checkout prior to confirmation.',
    };
  }

  /**
   * Verifies MoonPay webhook Moonpay-Signature-V2 header (`t=...,s=...`) using MOONPAY_WEBHOOK_SECRET.
   */
  verifyMoonpayWebhookSignature(signatureHeader: string, rawBody: string): boolean {
    if (!this.config.moonpayWebhookSecret || !signatureHeader) return false;
    const parts = Object.fromEntries(
      signatureHeader.split(',').map((p) => {
        const [k, v] = p.split('=');
        return [k?.trim(), v?.trim()];
      })
    );
    const t = parts.t;
    const s = parts.s;
    if (!t || !s) return false;

    const expected = crypto
      .createHmac('sha256', this.config.moonpayWebhookSecret)
      .update(`${t}.${rawBody}`)
      .digest('hex');

    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(s, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  private persistOrder(req: FiatRampSessionRequest, status: string) {
    if (!this.stores?.db.pool) return;
    this.stores.db
      .query(
        `INSERT INTO buy_sell_orders (wallet_address, provider, order_mode, fiat_currency, fiat_amount, crypto_currency, crypto_amount, network_id, order_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          req.walletAddress,
          req.provider,
          req.mode,
          req.fiatCurrency,
          req.fiatAmount ?? null,
          req.cryptoCurrency,
          req.cryptoAmount ?? null,
          req.networkId,
          status,
        ]
      )
      .catch(() => undefined);
  }

  async listOrders(walletAddress: string) {
    if (!this.stores?.db.pool) return [];
    try {
      const res = await this.stores.db.query(
        `SELECT id, provider, provider_order_id, order_mode, fiat_currency, fiat_amount, crypto_currency, crypto_amount, network_id, kyc_status, order_status, created_at
         FROM buy_sell_orders
         WHERE wallet_address = $1
         ORDER BY created_at DESC
         LIMIT 25`,
        [walletAddress]
      );
      return res.rows;
    } catch {
      return [];
    }
  }
}
