import {
  maskUrlsInText,
  sanitizeErrorMessage,
  sanitizeUpstreamResponseBody,
} from '@wallet/shared';
import { logger } from './logger.js';

export interface HttpRequestOptions {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  retries?: number;
  providerName: string;
}

export class ProviderApiError extends Error {
  readonly statusCode: number;
  readonly providerName: string;
  readonly isRateLimit: boolean;

  constructor(providerName: string, statusCode: number, message: string) {
    super(maskUrlsInText(sanitizeErrorMessage(message)));
    this.providerName = providerName;
    this.statusCode = statusCode;
    this.isRateLimit = statusCode === 429;
  }
}

const apiUsageCounters = new Map<string, { requests: number; errors: number; rateLimited: number; lastCallAt: string }>();

export function getApiUsageStats() {
  return Object.fromEntries(apiUsageCounters.entries());
}

function recordUsage(provider: string, ok: boolean, rateLimited = false) {
  const prev = apiUsageCounters.get(provider) ?? {
    requests: 0,
    errors: 0,
    rateLimited: 0,
    lastCallAt: '',
  };
  apiUsageCounters.set(provider, {
    requests: prev.requests + 1,
    errors: prev.errors + (ok ? 0 : 1),
    rateLimited: prev.rateLimited + (rateLimited ? 1 : 0),
    lastCallAt: new Date().toISOString(),
  });
}

/**
 * Centralized HTTP client with timeouts, retries on 5xx/429, and usage tracking.
 */
export async function fetchProviderJson<T>(url: string, opts: HttpRequestOptions): Promise<T> {
  const retries = opts.retries ?? 2;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  let lastErr: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        method: opts.method ?? 'GET',
        headers: {
          Accept: 'application/json',
          ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
          ...opts.headers,
        },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (res.status === 429) {
        recordUsage(opts.providerName, false, true);
        if (attempt < retries) {
          await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
          continue;
        }
        throw new ProviderApiError(opts.providerName, 429, `${opts.providerName} rate limit exceeded`);
      }

      if (!res.ok) {
        const text = await res.text();
        recordUsage(opts.providerName, false, false);
        if (res.status >= 500 && attempt < retries) {
          await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
          continue;
        }
        const safeDetail = sanitizeUpstreamResponseBody(text, 160);
        throw new ProviderApiError(
          opts.providerName,
          res.status,
          safeDetail
            ? `${opts.providerName} HTTP ${res.status}: ${safeDetail}`
            : `${opts.providerName} HTTP ${res.status}`
        );
      }

      recordUsage(opts.providerName, true, false);
      return (await res.json()) as T;
    } catch (err) {
      lastErr = err;
      if (err instanceof ProviderApiError && err.statusCode < 500 && !err.isRateLimit) {
        throw err;
      }
      if (attempt === retries) {
        logger.warn(`Provider request failed: ${opts.providerName}`, {
          error: maskUrlsInText(sanitizeErrorMessage(err)),
        });
      }
    }
  }

  if (lastErr instanceof ProviderApiError) {
    throw lastErr;
  }
  throw new Error(
    maskUrlsInText(sanitizeErrorMessage(lastErr, undefined, `${opts.providerName} request failed`))
  );
}
