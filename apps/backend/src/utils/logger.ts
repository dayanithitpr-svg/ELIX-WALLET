import { scrubSecrets } from '@wallet/shared';

export { scrubSecrets };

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
