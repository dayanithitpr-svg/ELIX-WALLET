import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBackendApp } from '../src/app.js';

interface DbUserRow {
  id: string;
  email: string;
  display_name: string | null;
  auth_provider: string;
  password_hash: string | null;
}

interface DbSessionRow {
  id: string;
  user_id: string;
  refresh_token_hash: string;
  expires_at: Date;
  revoked_at: Date | null;
}

/**
 * Stateful PostgreSQL SQL harness matching 001_initial_schema.sql users & user_sessions
 * behavior for unit/integration testing when live Postgres credentials are unavailable.
 */
function attachMockPg(ctx: ReturnType<typeof createBackendApp>) {
  const users: DbUserRow[] = [];
  const sessions: DbSessionRow[] = [];

  (ctx.stores.db as unknown as { pool: object | null }).pool = {};

  const spy = vi.spyOn(ctx.stores.db, 'query').mockImplementation(async (sql: string, params: unknown[] = []) => {
    const normalized = sql.replace(/\s+/g, ' ').trim();

    if (normalized.startsWith('SELECT id FROM users WHERE LOWER(email) = $1')) {
      const email = String(params[0] ?? '').toLowerCase();
      const found = users.filter((u) => u.email.toLowerCase() === email);
      return { rows: found.map((u) => ({ id: u.id })), rowCount: found.length } as never;
    }

    if (normalized.startsWith('INSERT INTO users (email, display_name, auth_provider, password_hash)')) {
      const email = String(params[0] ?? '').toLowerCase();
      if (users.some((u) => u.email.toLowerCase() === email)) {
        const err = new Error('duplicate key value violates unique constraint') as Error & { code?: string };
        err.code = '23505';
        throw err;
      }
      const row: DbUserRow = {
        id: crypto.randomUUID(),
        email,
        display_name: (params[1] as string | null) ?? null,
        auth_provider: 'email',
        password_hash: String(params[2] ?? ''),
      };
      users.push(row);
      return {
        rows: [
          {
            id: row.id,
            email: row.email,
            display_name: row.display_name,
            auth_provider: row.auth_provider,
          },
        ],
        rowCount: 1,
      } as never;
    }

    if (normalized.startsWith('SELECT id, email, display_name, auth_provider, password_hash FROM users WHERE LOWER(email) = $1')) {
      const email = String(params[0] ?? '').toLowerCase();
      const found = users.filter((u) => u.email.toLowerCase() === email);
      return { rows: found, rowCount: found.length } as never;
    }

    if (normalized.startsWith('SELECT id, email, display_name, auth_provider FROM users WHERE id = $1')) {
      const id = String(params[0] ?? '');
      const found = users.filter((u) => u.id === id);
      return {
        rows: found.map((u) => ({
          id: u.id,
          email: u.email,
          display_name: u.display_name,
          auth_provider: u.auth_provider,
        })),
        rowCount: found.length,
      } as never;
    }

    if (normalized.startsWith('INSERT INTO user_sessions')) {
      const session: DbSessionRow = {
        id: crypto.randomUUID(),
        user_id: String(params[0] ?? ''),
        refresh_token_hash: String(params[1] ?? ''),
        expires_at: params[4] instanceof Date ? params[4] : new Date(Date.now() + 7 * 86400 * 1000),
        revoked_at: null,
      };
      sessions.push(session);
      return { rows: [{ id: session.id }], rowCount: 1 } as never;
    }

    if (normalized.startsWith('UPDATE user_sessions SET revoked_at = NOW() WHERE refresh_token_hash = $1 AND revoked_at IS NULL')) {
      const hash = String(params[0] ?? '');
      const match = sessions.find(
        (s) => s.refresh_token_hash === hash && s.revoked_at === null && s.expires_at.getTime() > Date.now()
      );
      if (!match) {
        return { rows: [], rowCount: 0 } as never;
      }
      match.revoked_at = new Date();
      return { rows: [{ id: match.id }], rowCount: 1 } as never;
    }

    if (normalized.startsWith('UPDATE user_sessions SET revoked_at = NOW() WHERE refresh_token_hash = $1')) {
      const hash = String(params[0] ?? '');
      let count = 0;
      for (const s of sessions) {
        if (s.refresh_token_hash === hash) {
          s.revoked_at = new Date();
          count++;
        }
      }
      return { rows: [], rowCount: count } as never;
    }

    if (normalized.startsWith('INSERT INTO security_audit_logs')) {
      return { rows: [], rowCount: 1 } as never;
    }

    return { rows: [], rowCount: 0 } as never;
  });

  return { users, sessions, spy };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('email/password register, login, JWT validation, refresh rotation, logout & DB failure handling', () => {
  it('supports registration, scrypt password hashing, duplicate email rejection, and non-admin default role', async () => {
    const ctx = createBackendApp({ nodeEnv: 'test', databaseUrl: '', redisUrl: '' });
    const { users } = attachMockPg(ctx);

    const regRes = await request(ctx.app).post('/api/auth/register').send({
      email: 'Alice@Example.com',
      password: 'Password123',
      displayName: 'Alice',
    });

    expect(regRes.status).toBe(201);
    expect(regRes.body.accessToken).toBeTruthy();
    expect(regRes.body.refreshToken).toBeTruthy();
    expect(regRes.body.user).toEqual({
      id: expect.any(String),
      email: 'alice@example.com',
      displayName: 'Alice',
      provider: 'email',
      role: 'user',
    });
    expect(regRes.body.user.password_hash).toBeUndefined();
    expect(users).toHaveLength(1);
    expect(users[0]!.password_hash).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(users[0]!.password_hash).not.toContain('Password123');

    // Duplicate email (different casing) must be rejected with 409
    const dupRes = await request(ctx.app).post('/api/auth/register').send({
      email: 'alice@example.com',
      password: 'Password123',
    });
    expect(dupRes.status).toBe(409);
    expect(dupRes.body.error).toBe('EMAIL_ALREADY_EXISTS');

    // Attempted role injection on registration must be rejected
    const roleInjectRes = await request(ctx.app).post('/api/auth/register').send({
      email: 'attacker@example.com',
      password: 'Password123',
      role: 'admin',
    });
    expect(roleInjectRes.status).toBe(400);
    expect(roleInjectRes.body.error).toBe('VALIDATION_ERROR');
  });

  it('rejects invalid input on registration and login', async () => {
    const ctx = createBackendApp({ nodeEnv: 'test', databaseUrl: '', redisUrl: '' });
    attachMockPg(ctx);

    const badEmail = await request(ctx.app).post('/api/auth/register').send({
      email: 'not-an-email',
      password: 'Password123',
    });
    expect(badEmail.status).toBe(400);
    expect(badEmail.body.error).toBe('VALIDATION_ERROR');

    const weakPass = await request(ctx.app).post('/api/auth/register').send({
      email: 'weak@example.com',
      password: 'weak',
    });
    expect(weakPass.status).toBe(400);
    expect(weakPass.body.error).toBe('VALIDATION_ERROR');

    const emptyLogin = await request(ctx.app).post('/api/auth/login').send({
      email: '',
      password: '',
    });
    expect(emptyLogin.status).toBe(400);
    expect(emptyLogin.body.error).toBe('VALIDATION_ERROR');
  });

  it('authenticates valid login, rejects wrong password and unknown email, and protects /me + /audit-logs', async () => {
    const ctx = createBackendApp({ nodeEnv: 'test', databaseUrl: '', redisUrl: '' });
    attachMockPg(ctx);

    await request(ctx.app).post('/api/auth/register').send({
      email: 'bob@example.com',
      password: 'SecretPassword9',
      displayName: 'Bob',
    });

    const wrongPass = await request(ctx.app).post('/api/auth/login').send({
      email: 'bob@example.com',
      password: 'WrongPassword9',
    });
    expect(wrongPass.status).toBe(401);
    expect(wrongPass.body.error).toBe('INVALID_CREDENTIALS');
    expect(wrongPass.body.accessToken).toBeUndefined();

    const unknownEmail = await request(ctx.app).post('/api/auth/login').send({
      email: 'nobody@example.com',
      password: 'SecretPassword9',
    });
    expect(unknownEmail.status).toBe(401);
    expect(unknownEmail.body.error).toBe('INVALID_CREDENTIALS');

    const validLogin = await request(ctx.app).post('/api/auth/login').send({
      email: 'BOB@example.com',
      password: 'SecretPassword9',
    });
    expect(validLogin.status).toBe(200);
    expect(validLogin.body.accessToken).toBeTruthy();
    expect(validLogin.body.refreshToken).toBeTruthy();
    expect(validLogin.body.user.email).toBe('bob@example.com');

    // Unauthenticated protected route access must return 401
    const unauthMe = await request(ctx.app).get('/api/auth/me');
    expect(unauthMe.status).toBe(401);

    // Valid JWT accesses /api/auth/me and /api/security/audit-logs
    const meRes = await request(ctx.app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${validLogin.body.accessToken}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.email).toBe('bob@example.com');

    const logsRes = await request(ctx.app)
      .get('/api/security/audit-logs')
      .set('Authorization', `Bearer ${validLogin.body.accessToken}`);
    expect(logsRes.status).toBe(200);
    expect(Array.isArray(logsRes.body.logs)).toBe(true);

    // Expired JWT must be rejected
    const expiredJwt = jwt.sign(
      { sub: validLogin.body.user.id, email: 'bob@example.com', provider: 'email', role: 'user' },
      ctx.config.jwtSecret,
      { expiresIn: -10 }
    );
    const expiredMe = await request(ctx.app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${expiredJwt}`);
    expect(expiredMe.status).toBe(401);
    expect(expiredMe.body.error).toBe('INVALID_TOKEN');
  });

  it('rotates refresh tokens cleanly and revokes sessions on logout', async () => {
    const ctx = createBackendApp({ nodeEnv: 'test', databaseUrl: '', redisUrl: '' });
    attachMockPg(ctx);

    const regRes = await request(ctx.app).post('/api/auth/register').send({
      email: 'carol@example.com',
      password: 'StrongPass123',
    });
    const refresh1 = regRes.body.refreshToken as string;

    const rotRes = await request(ctx.app).post('/api/auth/refresh').send({ refreshToken: refresh1 });
    expect(rotRes.status).toBe(200);
    expect(rotRes.body.accessToken).toBeTruthy();
    expect(rotRes.body.refreshToken).toBeTruthy();
    expect(rotRes.body.refreshToken).not.toBe(refresh1);

    // Replay of rotated token must fail
    const replayRes = await request(ctx.app).post('/api/auth/refresh').send({ refreshToken: refresh1 });
    expect(replayRes.status).toBe(401);
    expect(replayRes.body.error).toBe('TOKEN_REVOKED');

    // Logout revokes current refresh token
    const refresh2 = rotRes.body.refreshToken as string;
    const logoutRes = await request(ctx.app).post('/api/auth/logout').send({ refreshToken: refresh2 });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.body.revoked).toBe(true);

    const postLogoutRefresh = await request(ctx.app)
      .post('/api/auth/refresh')
      .send({ refreshToken: refresh2 });
    expect(postLogoutRefresh.status).toBe(401);
    expect(postLogoutRefresh.body.error).toBe('TOKEN_REVOKED');
  });

  it('fails closed (503) on /register and /login when PostgreSQL is unavailable or fails authentication', async () => {
    const noDbCtx = createBackendApp({ nodeEnv: 'test', databaseUrl: '', redisUrl: '' });

    const regNoDb = await request(noDbCtx.app).post('/api/auth/register').send({
      email: 'nodb@example.com',
      password: 'Password123',
    });
    expect(regNoDb.status).toBe(503);
    expect(regNoDb.body.error).toBe('PERSISTENCE_UNAVAILABLE');

    const loginNoDb = await request(noDbCtx.app).post('/api/auth/login').send({
      email: 'nodb@example.com',
      password: 'Password123',
    });
    expect(loginNoDb.status).toBe(503);
    expect(loginNoDb.body.error).toBe('PERSISTENCE_UNAVAILABLE');

    // Configured pool that throws DB auth error must fail with 503 without leaking credentials
    const brokenDbCtx = createBackendApp({ nodeEnv: 'test', databaseUrl: '', redisUrl: '' });
    (brokenDbCtx.stores.db as unknown as { pool: object | null }).pool = {};
    vi.spyOn(brokenDbCtx.stores.db, 'query').mockRejectedValue(
      new Error('password authentication failed for user "wallet_user"')
    );

    const brokenLogin = await request(brokenDbCtx.app).post('/api/auth/login').send({
      email: 'user@example.com',
      password: 'Password123',
    });
    expect(brokenLogin.status).toBe(503);
    expect(brokenLogin.body.error).toBe('PERSISTENCE_UNAVAILABLE');
    expect(brokenLogin.body.message).not.toContain('wallet_user');
  });
});
