import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient, clearStoredAuthSession } from '../src/services/apiClient';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  clearStoredAuthSession();
  delete (globalThis as { localStorage?: Storage }).localStorage;
  vi.restoreAllMocks();
});

function installMemoryStorage() {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: Storage }).localStorage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };
}

describe('web apiClient error handling & auth session rotation', () => {
  it('surfaces backend error messages on 4xx/5xx responses without faking data', async () => {
    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          error: 'MAINNET_TRANSACTIONS_DISABLED',
          message: 'Mainnet transactions are disabled in development mode.',
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    await expect(
      apiClient.broadcastTransaction('ethereum', '0x02deadbeef')
    ).rejects.toThrow('Mainnet transactions are disabled in development mode.');
  });

  it('propagates network timeouts cleanly', async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new Error('Network unreachable');
    }) as typeof fetch;

    await expect(apiClient.getHealth()).rejects.toThrow('Network unreachable');
  });

  it('stores JWT session on login, sends Bearer header, rotates expired access token on 401, and revokes on logout', async () => {
    installMemoryStorage();
    let step = 0;
    const calls: Array<{ url: string; auth?: string }> = [];

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, auth: headers.Authorization });

      if (url.endsWith('/api/auth/login')) {
        return new Response(
          JSON.stringify({
            accessToken: 'access-1',
            refreshToken: 'refresh-1',
            user: {
              id: 'u1',
              email: 'alice@example.com',
              displayName: 'Alice',
              provider: 'email',
              role: 'user',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.endsWith('/api/security/audit-logs')) {
        step++;
        if (step === 1) {
          return new Response(
            JSON.stringify({ error: 'INVALID_TOKEN', message: 'Expired' }),
            { status: 401, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ logs: [{ id: 'log-1' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.endsWith('/api/auth/refresh')) {
        return new Response(
          JSON.stringify({ accessToken: 'access-2', refreshToken: 'refresh-2' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.endsWith('/api/auth/logout')) {
        return new Response(JSON.stringify({ revoked: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const session = await apiClient.loginAccount({ email: 'alice@example.com', password: 'Password123' });
    expect(session.user.email).toBe('alice@example.com');

    const logs = await apiClient.getAuditLogs();
    expect(logs.logs).toEqual([{ id: 'log-1' }]);
    expect(calls.some((c) => c.url.endsWith('/api/security/audit-logs') && c.auth === 'Bearer access-2')).toBe(
      true
    );

    const logoutRes = await apiClient.logoutAccount();
    expect(logoutRes.revoked).toBe(true);
  });
});
