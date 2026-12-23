const SENSITIVE_KEYS = new Set([
  'password',
  'passwordhash',
  'password_hash',
  'secret',
  'secretkey',
  'secret_key',
  'apikey',
  'api_key',
  'api-key',
  'x-api-key',
  'x-cg-pro-api-key',
  'x-cg-demo-api-key',
  '0x-api-key',
  'x-lifi-api-key',
  'authorization',
  'token',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'mnemonic',
  'seed',
  'seedphrase',
  'seed_phrase',
  'recoveryphrase',
  'recovery_phrase',
  'privatekey',
  'private_key',
  'jwtsecret',
  'jwt_secret',
  'jwtrefreshsecret',
  'jwt_refresh_secret',
  'encryptionpepper',
  'encryption_pepper',
  'projectid',
  'project_id',
]);

const NON_SECRET_IDENTIFIER_KEYS = new Set([
  'txhash',
  'transactionhash',
  'blockhash',
  'txid',
  'signature',
  'genesishash',
  'address',
  'walletaddress',
  'from',
  'to',
  'fromaddress',
  'toaddress',
  'contractaddress',
  'owneraddress',
]);

const TX_OR_BLOCK_CONTEXT_RE =
  /(?:tx|txhash|tx_hash|transaction|transactionhash|txid|block|blockhash|block_hash|hash|receipt|signature|\/tx\/|\/block\/)\s*[:=#]?\s*$/i;

const KEYED_HEX64_RE =
  /(\b(?:private[-_\s]?key|secret[-_\s]?key|key|secret|pepper)\s*[:= ]?\s*)0x[a-fA-F0-9]{64}\b/gi;

function applyKnownSecrets(text: string, secrets?: ReadonlyArray<string | undefined>): string {
  let out = text;
  if (!secrets) return out;
  for (const raw of secrets) {
    const s = raw?.trim();
    if (!s || s.length < 6) continue;
    out = out.split(s).join('[REDACTED]');
    const encoded = encodeURIComponent(s);
    if (encoded !== s && encoded.length >= 6) {
      out = out.split(encoded).join('[REDACTED]');
    }
  }
  return out;
}

/**
 * Redacts provider secrets, URL credentials, API keys, and credential headers from text
 * while preserving normal transaction hashes, block hashes, and wallet addresses.
 */
export function redactSecretPatterns(
  text: string,
  options?: {
    secrets?: ReadonlyArray<string | undefined>;
    redactStandaloneHex64?: boolean;
  }
): string {
  let out = applyKnownSecrets(text, options?.secrets);

  // 1. URL userinfo credentials (https://user:pass@host -> https://[REDACTED]@host)
  out = out.replace(/((?:https?|wss?):\/\/)([^/\s"'`<>@]+)@/gi, '$1[REDACTED]@');

  // 2. Query parameter credentials (?api-key=, ?apikey=, ?x_cg_demo_api_key=, ?key=, ?token=, ?auth=, ?secret=, etc.)
  out = out.replace(
    /([?&](?:[a-z0-9_-]*api[-_]?key|apikey|key|token|auth|secret|access[-_]?token|refresh[-_]?token|password|pwd|project[-_]?id)=)[^&\s"'`<>]+/gi,
    '$1[REDACTED]'
  );

  // 3. Alchemy /v2/<API_KEY> path segments (preserving non-secret REST paths like /v2/currencies)
  out = out.replace(
    /(\/v2\/)(?!(?:currencies|tokens|markets|assets|status|health)(?:[/?#\s"'`]|$))[A-Za-z0-9_-]{6,}/gi,
    '$1[REDACTED]'
  );

  // 4. Infura /v3/<PROJECT_ID> path segments (preserving CoinGecko /api/v3/* endpoints)
  out = out.replace(
    /(\/v3\/)(?!(?:simple|coins|ping|search|trending|companies|exchange_rates|derivatives|categories|asset_platforms)(?:[/?#\s"'`]|$))[A-Za-z0-9_-]{8,}/gi,
    '$1[REDACTED]'
  );

  // 5. QuickNode path tokens (https://name.quiknode.pro/<token>/ or quicknode.com/<token>)
  out = out.replace(
    /((?:https?|wss?):\/\/[^\s/?"'`]*qui(?:c)?knode[^\s/?"'`]*\/)[A-Za-z0-9_-]{8,}/gi,
    '$1[REDACTED]'
  );

  // 6. Authorization / API-key headers and Bearer/Basic tokens
  out = out.replace(
    /(authorization\s*[:=]\s*)(?:(?:Bearer|Basic)\s+)?[^\s"'`,;]+/gi,
    '$1[REDACTED]'
  );
  out = out.replace(/(\b(?:Bearer|Basic)\s+)[A-Za-z0-9._~+/-]{8,}=*/gi, '$1[REDACTED]');
  out = out.replace(
    /(\b(?:x-api-key|x-cg-pro-api-key|x-cg-demo-api-key|0x-api-key|x-lifi-api-key)\s*[:=]\s*)[^\s"'`,;]+/gi,
    '$1[REDACTED]'
  );

  // 7. Key-prefixed 64-hex private keys (never touches txHash/blockHash labeled identifiers)
  out = out.replace(KEYED_HEX64_RE, '$10x[REDACTED_HEX_64]');

  if (options?.redactStandaloneHex64) {
    out = out.replace(/\b0x[a-fA-F0-9]{64}\b/g, (match, offset: number, full: string) => {
      const prefix = full.slice(Math.max(0, offset - 32), offset);
      if (TX_OR_BLOCK_CONTEXT_RE.test(prefix)) {
        return match;
      }
      return '0x[REDACTED_HEX_64]';
    });
  }

  return out;
}

/**
 * Recursively scrubs secret object fields, URLs, credentials, and private-key patterns.
 */
export function scrubSecrets(
  value: unknown,
  secrets?: ReadonlyArray<string | undefined>
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return redactSecretPatterns(value, { secrets, redactStandaloneHex64: true });
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubSecrets(item, secrets));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const lowerKey = k.toLowerCase();
      if (SENSITIVE_KEYS.has(lowerKey)) {
        out[k] = '[REDACTED]';
      } else if (NON_SECRET_IDENTIFIER_KEYS.has(lowerKey) && typeof v === 'string') {
        out[k] = redactSecretPatterns(v, { secrets, redactStandaloneHex64: false });
      } else {
        out[k] = scrubSecrets(v, secrets);
      }
    }
    return out;
  }
  return value;
}

/**
 * Sanitizes an unknown error into a safe string without credentials or raw secret paths.
 */
export function sanitizeErrorMessage(
  err: unknown,
  secrets?: ReadonlyArray<string | undefined>,
  fallback = 'Provider request failed'
): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : fallback;
  const trimmed = raw.trim() || fallback;
  return redactSecretPatterns(trimmed, { secrets, redactStandaloneHex64: false });
}

/**
 * Masks full HTTP/WS URLs inside error text down to scheme + hostname + /[REDACTED]
 * so raw request URLs, paths, and query strings are not exposed in HTTP/API responses.
 */
export function maskUrlsInText(
  text: string,
  secrets?: ReadonlyArray<string | undefined>
): string {
  const redacted = redactSecretPatterns(text, { secrets, redactStandaloneHex64: false });
  return redacted.replace(/(?:https?|wss?):\/\/[^\s"'`<>()]+/gi, (rawUrl) => {
    try {
      const u = new URL(rawUrl);
      return `${u.protocol}//${u.hostname}/[REDACTED]`;
    } catch {
      return '[REDACTED_URL]';
    }
  });
}

/**
 * Extracts a safe, bounded error summary from an upstream HTTP error response body.
 * Discards HTML/XML pages and redacts any embedded URLs or credentials.
 */
export function sanitizeUpstreamResponseBody(
  rawBody: string,
  maxLength = 160,
  secrets?: ReadonlyArray<string | undefined>
): string {
  const trimmed = rawBody.trim();
  if (!trimmed || trimmed.startsWith('<') || /<!doctype|<html/i.test(trimmed)) {
    return '';
  }

  let candidate = trimmed;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const msg =
          typeof parsed.message === 'string'
            ? parsed.message
            : typeof parsed.error === 'string'
              ? parsed.error
              : typeof parsed.reason === 'string'
                ? parsed.reason
                : '';
        const code =
          typeof parsed.code === 'string' || typeof parsed.code === 'number'
            ? String(parsed.code)
            : '';
        if (msg && code) candidate = `${code}: ${msg}`;
        else if (msg) candidate = msg;
        else if (code) candidate = `code ${code}`;
        else candidate = '';
      }
    } catch {
      // Malformed JSON error body: fall through to scrubbed snippet
    }
  }

  if (!candidate) return '';
  const safe = maskUrlsInText(candidate.replace(/\s+/g, ' ').trim(), secrets);
  return safe.length > maxLength ? `${safe.slice(0, maxLength)}...` : safe;
}

export interface ProviderFailureRecord {
  role: 'primary' | 'backup';
  error: unknown;
}

/**
 * Formats single or multi-provider failures while preserving sanitized primary and backup context.
 */
export function formatProviderFailures(
  failures: ReadonlyArray<ProviderFailureRecord>,
  secrets?: ReadonlyArray<string | undefined>,
  fallback = 'All RPC providers failed'
): string {
  if (failures.length === 0) return fallback;
  if (failures.length === 1) {
    return sanitizeErrorMessage(failures[0]!.error, secrets, fallback);
  }
  return failures
    .map((f) => `[${f.role}] ${sanitizeErrorMessage(f.error, secrets, fallback)}`)
    .join('; ');
}
