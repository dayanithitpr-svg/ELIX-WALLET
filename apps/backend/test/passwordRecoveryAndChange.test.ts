import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createBackendApp } from '../src/app.js';
import type { AppConfig } from '../src/config/env.js';
import type { DataStores } from '../src/db/pool.js';
import type { EmailDelivery } from '../src/services/emailService.js';

function makeTestConfig(overrides?: Partial<AppConfig>): AppConfig {
  return {
    nodeEnv: 'test',
    port: 4000,
    jwtSecret: 'test-jwt-secret-password-recovery-123456',
    jwtRefreshSecret: 'test-refresh-secret-password-recovery-123456',
    jwtAccessTokenExpiry: '15m',
    jwtRefreshTokenExpiry: '7d',
    encryptionPepper: 'test-pepper-password-recovery-123456',
    adminUserIds: [],
    adminEmails: [],
    corsOrigins: ['http://localhost:5173'],
    rateLimitWindowMs: 60_000,
    rateLimitMaxRequests: 1000,
    networkEnvironment: 'testnet',
    enableMainnetTransactions: false,
    enableSwap: false,
    enableBridge: false,
    enableBuySell: false,
    databaseUrl: '',
    redisUrl: '',
    zeroxApiKey: '',
    oneinchApiKey: '',
    jupiterApiKey: '',
    transakApiKey: '',
    transakApiSecret: '',
    moonpayApiKey: '',
    moonpaySecretKey: '',
    etherscanV2ApiKey: '',
    rpc: {},
    ...overrides,
  };
}

function makeInMemoryPasswordDb() {
  const user = {
    id: 'user-pw-1',
    email: 'alice@elix.local',
    display_name: 'Alice',
    auth_provider: 'email' as const,
    password_hash: '',
    token_version: 1,
  };
  // Compute real scrypt hash matching auth.ts format for initial password "OldPassword1!"
  const salt = '0123456789abcdef0123456789abcdef';
  const derived = crypto.scryptSync('OldPassword1!', salt, 64, { N: 16384, r: 8, p: 1 });
  user.password_hash = `scrypt$16384$8$1$${salt}$${derived.toString('hex')}`;

  const sessions = new Map<string, { userId: string; revokedAt: Date | null }>();
  const otps: Array<{
    id: string;
    user_id: string;
    email: string;
    otp_hash: string;
    attempt_count: number;
    max_attempts: number;
    expires_at: Date;
    cooldown_until: Date;
    used_at: Date | null;
    invalidated_at: Date | null;
    created_at: Date;
  }> = [];

  const queryFn = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('INSERT INTO user_sessions')) {
      const hash = String(params[1]);
      sessions.set(hash, { userId: String(params[0]), revokedAt: null });
      return { rows: [{ id: 'sess-1' }], rowCount: 1 };
    }
    if (sql.includes('UPDATE user_sessions') && sql.includes('WHERE user_id')) {
      for (const s of sessions.values()) {
        if (s.userId === String(params[0]) && !s.revokedAt) s.revokedAt = new Date();
      }
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('UPDATE user_sessions') && sql.includes('WHERE refresh_token_hash')) {
      const s = sessions.get(String(params[0]));
      if (!s || s.revokedAt) return { rows: [], rowCount: 0 };
      s.revokedAt = new Date();
      return { rows: [{ id: 'sess-1' }], rowCount: 1 };
    }
    if (sql.includes('SELECT id, email, display_name, auth_provider, password_hash') && sql.includes('LOWER(email)')) {
      if (String(params[0]).toLowerCase() === user.email) {
        return { rows: [user], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('SELECT id, email, password_hash FROM users')) {
      if (String(params[0]).toLowerCase() === user.email) return { rows: [user], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('SELECT COALESCE(token_version, 1) AS token_version FROM users')) {
      return { rows: [{ token_version: user.token_version }], rowCount: 1 };
    }
    if (sql.includes('FROM users') && sql.includes('WHERE id = $1')) {
      if (params[0] === user.id) return { rows: [user], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('UPDATE users') && sql.includes('token_version = COALESCE(token_version, 1) + 1')) {
      user.password_hash = String(params[0]);
      user.token_version += 1;
      return { rows: [{ token_version: user.token_version }], rowCount: 1 };
    }
    if (sql.includes('SELECT id, cooldown_until') && sql.includes('FROM password_reset_otps')) {
      const now = Date.now();
      const activeCooldown = otps.filter(
        (o) => o.user_id === params[0] && !o.used_at && !o.invalidated_at && o.cooldown_until.getTime() > now
      );
      return { rows: activeCooldown, rowCount: activeCooldown.length };
    }
    if (sql.includes('UPDATE password_reset_otps') && sql.includes('SET invalidated_at = NOW()') && sql.includes('WHERE user_id = $1 AND id <> $2')) {
      for (const o of otps) {
        if (o.user_id === params[0] && o.id !== params[1] && !o.used_at && !o.invalidated_at) {
          o.invalidated_at = new Date();
        }
      }
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('UPDATE password_reset_otps') && sql.includes('SET invalidated_at = NOW()') && sql.includes('WHERE user_id = $1')) {
      for (const o of otps) {
        if (o.user_id === params[0] && !o.used_at && !o.invalidated_at) o.invalidated_at = new Date();
      }
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('INSERT INTO password_reset_otps')) {
      const row = {
        id: `otp-${otps.length + 1}`,
        user_id: String(params[0]),
        email: String(params[1]),
        otp_hash: String(params[2]),
        attempt_count: 0,
        max_attempts: Number(params[3]),
        expires_at: new Date(Date.now() + Number(params[4]) * 60_000),
        cooldown_until: new Date(Date.now() + Number(params[5]) * 1000),
        used_at: null,
        invalidated_at: null,
        created_at: new Date(),
      };
      otps.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (sql.includes('FROM password_reset_otps') && sql.includes('LOWER(email) = $1')) {
      const matches = otps
        .filter(
          (o) => o.email.toLowerCase() === String(params[0]).toLowerCase() && !o.used_at && !o.invalidated_at
        )
        .sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
      return { rows: matches.slice(0, 1), rowCount: matches.length > 0 ? 1 : 0 };
    }
    if (sql.includes('UPDATE password_reset_otps') && sql.includes('SET attempt_count = $1')) {
      const target = otps.find((o) => o.id === params[1]);
      if (target) {
        target.attempt_count = Number(params[0]);
        if (target.attempt_count >= target.max_attempts) target.invalidated_at = new Date();
      }
      return { rows: [], rowCount: target ? 1 : 0 };
    }
    if (sql.includes('UPDATE password_reset_otps SET used_at = NOW()')) {
      const target = otps.find((o) => o.id === params[0]);
      if (target) target.used_at = new Date();
      return { rows: [], rowCount: target ? 1 : 0 };
    }
    if (sql.includes('UPDATE password_reset_otps SET invalidated_at = NOW() WHERE id = $1')) {
      const target = otps.find((o) => o.id === params[0]);
      if (target) target.invalidated_at = new Date();
      return { rows: [], rowCount: target ? 1 : 0 };
    }
    return { rows: [], rowCount: 0 };
  });

  return { user, sessions, otps, queryFn };
}

describe('Account Password Change, Forgot Password OTP, Expiry, Cooldown, Attempt Limits & Session Invalidation', () => {
  it('verifies current password, updates password hash securely, rotates session, and invalidates old tokens', async () => {
    const sentNotifications: string[] = [];
    const mockEmail: EmailDelivery = {
      isConfigured: true,
      sendEmail: vi.fn(),
      sendPasswordResetOtpEmail: vi.fn(),
      sendPasswordChangedNotificationEmail: vi.fn(async (to) => {
        sentNotifications.push(to);
      }),
    };

    const { app, stores } = createBackendApp(makeTestConfig(), undefined, { emailService: mockEmail });
    const db = makeInMemoryPasswordDb();
    stores.db.pool = { connect: vi.fn(), query: db.queryFn } as unknown as DataStores['db']['pool'];
    stores.db.query = db.queryFn as unknown as DataStores['db']['query'];

    // Sign in with old password
    const loginRes = await request(app).post('/api/auth/login').send({
      email: 'alice@elix.local',
      password: 'OldPassword1!',
    });
    expect(loginRes.status).toBe(200);
    const oldAccess = loginRes.body.accessToken as string;
    const oldRefresh = loginRes.body.refreshToken as string;

    // Reject wrong current password
    const wrongCurrent = await request(app)
      .post('/api/auth/password/change')
      .set('Authorization', `Bearer ${oldAccess}`)
      .send({ currentPassword: 'WrongPassword1!', newPassword: 'NewPassword2!' });
    expect(wrongCurrent.status).toBe(401);
    expect(wrongCurrent.body.error).toBe('INVALID_CURRENT_PASSWORD');

    // Succeed with valid current & strong new password
    const changeRes = await request(app)
      .post('/api/auth/password/change')
      .set('Authorization', `Bearer ${oldAccess}`)
      .send({ currentPassword: 'OldPassword1!', newPassword: 'NewPassword2!' });
    expect(changeRes.status).toBe(200);
    expect(changeRes.body.changed).toBe(true);
    expect(changeRes.body.sessionsRevoked).toBe(true);
    expect(sentNotifications).toEqual(['alice@elix.local']);

    // Old access token & old refresh token are rejected
    const staleMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${oldAccess}`);
    expect(staleMe.status).toBe(401);

    const staleRefresh = await request(app)
      .post('/api/auth/refresh')
      .send({ refreshToken: oldRefresh });
    expect(staleRefresh.status).toBe(401);

    // Rotated access token works
    const freshMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${changeRes.body.accessToken}`);
    expect(freshMe.status).toBe(200);

    // Old password no longer signs in; new password does
    const oldLoginFail = await request(app).post('/api/auth/login').send({
      email: 'alice@elix.local',
      password: 'OldPassword1!',
    });
    expect(oldLoginFail.status).toBe(401);

    const newLoginOk = await request(app).post('/api/auth/login').send({
      email: 'alice@elix.local',
      password: 'NewPassword2!',
    });
    expect(newLoginOk.status).toBe(200);
  });

  it('implements non-enumerating forgot password OTP with cooldown, expiry, max attempt limits, and full session revocation', async () => {
    const dispatchedOtps: Array<{ to: string; otp: string }> = [];
    const notifications: string[] = [];
    const mockEmail: EmailDelivery = {
      isConfigured: true,
      sendEmail: vi.fn(),
      sendPasswordResetOtpEmail: vi.fn(async (to, otp) => {
        dispatchedOtps.push({ to, otp });
      }),
      sendPasswordChangedNotificationEmail: vi.fn(async (to) => {
        notifications.push(to);
      }),
    };

    const { app, stores } = createBackendApp(makeTestConfig(), undefined, { emailService: mockEmail });
    const db = makeInMemoryPasswordDb();
    stores.db.pool = {
      connect: vi.fn(async () => ({ query: db.queryFn, release: vi.fn() })),
      query: db.queryFn,
    } as unknown as DataStores['db']['pool'];
    stores.db.query = db.queryFn as unknown as DataStores['db']['query'];

    // Sign in to create an active session that must be invalidated on reset
    const activeLogin = await request(app).post('/api/auth/login').send({
      email: 'alice@elix.local',
      password: 'OldPassword1!',
    });
    expect(activeLogin.status).toBe(200);

    // Request for unknown email & registered email return identical non-enumerating response
    const unknownForgot = await request(app)
      .post('/api/auth/password/forgot')
      .send({ email: 'nobody@elix.local' });
    const knownForgot = await request(app)
      .post('/api/auth/password/forgot')
      .send({ email: 'alice@elix.local' });

    expect(unknownForgot.status).toBe(200);
    expect(knownForgot.status).toBe(200);
    expect(unknownForgot.body.message).toBe(knownForgot.body.message);
    expect(dispatchedOtps).toHaveLength(1);
    const issuedOtp = dispatchedOtps[0]!.otp;
    expect(issuedOtp).toMatch(/^\d{6}$/);

    // Immediate resend hits cooldown and does not issue a second OTP
    const resendDuringCooldown = await request(app)
      .post('/api/auth/password/forgot')
      .send({ email: 'alice@elix.local' });
    expect(resendDuringCooldown.status).toBe(200);
    expect(dispatchedOtps).toHaveLength(1);

    // 5 wrong attempts invalidate the OTP (429 on 5th)
    for (let i = 1; i <= 4; i++) {
      const badVerify = await request(app)
        .post('/api/auth/password/verify-otp')
        .send({ email: 'alice@elix.local', otp: '000000' });
      expect(badVerify.status).toBe(400);
    }
    const fifthAttempt = await request(app)
      .post('/api/auth/password/verify-otp')
      .send({ email: 'alice@elix.local', otp: '000000' });
    expect(fifthAttempt.status).toBe(429);

    // Clear cooldown to issue a fresh OTP, test expiry, then valid verification & reset
    db.otps[0]!.cooldown_until = new Date(Date.now() - 1000);
    await request(app).post('/api/auth/password/forgot').send({ email: 'alice@elix.local' });
    expect(dispatchedOtps).toHaveLength(2);
    const secondOtp = dispatchedOtps[1]!.otp;

    // Simulate expired OTP
    db.otps[1]!.expires_at = new Date(Date.now() - 1000);
    const expiredVerify = await request(app)
      .post('/api/auth/password/verify-otp')
      .send({ email: 'alice@elix.local', otp: secondOtp });
    expect(expiredVerify.status).toBe(400);

    // Request fresh OTP (bypassing cooldown cleanly)
    await request(app).post('/api/auth/password/forgot').send({ email: 'alice@elix.local' });
    expect(dispatchedOtps).toHaveLength(3);
    const validOtp = dispatchedOtps[2]!.otp;

    const okVerify = await request(app)
      .post('/api/auth/password/verify-otp')
      .send({ email: 'alice@elix.local', otp: validOtp });
    expect(okVerify.status).toBe(200);
    expect(okVerify.body.verified).toBe(true);

    const resetRes = await request(app).post('/api/auth/password/reset').send({
      email: 'alice@elix.local',
      otp: validOtp,
      newPassword: 'ResetPassword9!',
    });
    expect(resetRes.status).toBe(200);
    expect(resetRes.body.reset).toBe(true);
    expect(resetRes.body.sessionsRevoked).toBe(true);
    expect(notifications).toContain('alice@elix.local');

    // Prior session is invalidated
    const oldMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${activeLogin.body.accessToken}`);
    expect(oldMe.status).toBe(401);

    // Same OTP cannot be reused
    const reuseOtp = await request(app).post('/api/auth/password/reset').send({
      email: 'alice@elix.local',
      otp: validOtp,
      newPassword: 'AnotherPassword9!',
    });
    expect(reuseOtp.status).toBe(400);

    // Login works with new password
    const finalLogin = await request(app).post('/api/auth/login').send({
      email: 'alice@elix.local',
      password: 'ResetPassword9!',
    });
    expect(finalLogin.status).toBe(200);
  });

  it('fails closed cleanly with 503 on forgot-password when email delivery is unconfigured', async () => {
    const { app } = createBackendApp(makeTestConfig());
    const res = await request(app)
      .post('/api/auth/password/forgot')
      .send({ email: 'user@example.com' });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('EMAIL_DELIVERY_UNCONFIGURED');
  });
});
