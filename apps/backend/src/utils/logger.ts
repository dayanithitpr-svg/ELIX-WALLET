const SENSITIVE_KEYS = new Set([
  'password',
  'passwordhash',
  'secret',
  'apikey',
  'api_key',
  'authorization',
  'token',
  'mnemonic',
  'seed',
  'seedphrase',
  'privatekey',
  'private_key',
  'jwtsecret',
]);

/**
 * Recursively scrubs secret fields and 64-hex private key patterns before logging.
 */
export function scrubSecrets(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    // Mask URL query api keys (including hyphenated api-key=), Alchemy /v2/<key> paths, and 64-hex private keys
    return value
      .replace(/([?&](?:api-key|apikey|api_key|key|token)=)[^&\s"'`]+/gi, '$1[REDACTED]')
      .replace(/(\/v2\/)[A-Za-z0-9_-]{8,}/g, '$1[REDACTED]')
      .replace(/\b0x[a-fA-F0-9]{64}\b/g, '0x[REDACTED_HEX_64]');
  }
  if (Array.isArray(value)) {
    return value.map(scrubSecrets);
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = scrubSecrets(v);
      }
    }
    return out;
  }
  return value;
}

export const logger = {
  info(message: string, meta?: Record<string, unknown>) {
    const line = {
      level: 'info',
      ts: new Date().toISOString(),
      message: scrubSecrets(message),
      ...(meta ? { meta: scrubSecrets(meta) } : {}),
    };
    console.log(JSON.stringify(line));
  },
  warn(message: string, meta?: Record<string, unknown>) {
    const line = {
      level: 'warn',
      ts: new Date().toISOString(),
      message: scrubSecrets(message),
      ...(meta ? { meta: scrubSecrets(meta) } : {}),
    };
    console.warn(JSON.stringify(line));
  },
  error(message: string, meta?: Record<string, unknown>) {
    const line = {
      level: 'error',
      ts: new Date().toISOString(),
      message: scrubSecrets(message),
      ...(meta ? { meta: scrubSecrets(meta) } : {}),
    };
    console.error(JSON.stringify(line));
  },
};
