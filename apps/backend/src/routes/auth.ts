import { Router } from 'express';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { OAuth2Client } from 'google-auth-library';
import { z } from 'zod';
import type { AppConfig } from '../config/env.js';
import type { DataStores } from '../db/pool.js';
import type { AuditService } from '../services/auditService.js';
import type { EmailDelivery } from '../services/emailService.js';
import {
  isServerAuthorizedAdmin,
  requireJwtAuth,
  setMinimumTokenVersion,
  strictAuthRateLimiter,
  validateBody,
  type AuthenticatedRequest,
} from '../middleware/security.js';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const OTP_EXPIRY_MINUTES = 10;
const OTP_RESEND_COOLDOWN_SECONDS = 60;
const OTP_MAX_ATTEMPTS = 5;
const DUMMY_PASSWORD_SALT = '00112233445566778899aabbccddeeff';
const DUMMY_PASSWORD_HASH = `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${DUMMY_PASSWORD_SALT}$${'0'.repeat(SCRYPT_KEYLEN * 2)}`;

const passwordPolicySchema = z
  .string()
  .min(8, 'Password must be at least 8 characters.')
  .max(128, 'Password must be at most 128 characters.')
  .regex(/[A-Z]/, 'Password must include at least one uppercase letter.')
  .regex(/[a-z]/, 'Password must include at least one lowercase letter.')
  .regex(/[0-9]/, 'Password must include at least one number.');

const registerSchema = z
  .object({
    email: z.string().trim().email('Please enter a valid email address.').max(255),
    password: passwordPolicySchema,
    displayName: z.string().trim().min(1, 'Display name cannot be empty.').max(120).optional(),
  })
  .strict();

const loginSchema = z
  .object({
    email: z.string().trim().email('Please enter a valid email address.').max(255),
    password: z.string().min(1, 'Password is required.').max(128),
  })
  .strict();

const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required.').max(128),
    newPassword: passwordPolicySchema,
  })
  .strict();

const forgotPasswordSchema = z
  .object({
    email: z.string().trim().email('Please enter a valid email address.').max(255),
  })
  .strict();

const verifyOtpSchema = z
  .object({
    email: z.string().trim().email('Please enter a valid email address.').max(255),
    otp: z
      .string()
      .trim()
      .regex(/^\d{6}$/, 'Verification code must be 6 numeric digits.'),
  })
  .strict();

const resetPasswordSchema = z
  .object({
    email: z.string().trim().email('Please enter a valid email address.').max(255),
    otp: z
      .string()
      .trim()
      .regex(/^\d{6}$/, 'Verification code must be 6 numeric digits.'),
    newPassword: passwordPolicySchema,
  })
  .strict();

const googleLoginSchema = z.object({
  idToken: z.string().min(20),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(20),
});

const registerWalletMetadataSchema = z.object({
  walletFingerprint: z.string().length(64),
  label: z.string().min(1).max(120),
  accounts: z.array(
    z.object({
      accountIndex: z.number().int().min(0),
      label: z.string().min(1).max(120),
      evmAddress: z.string(),
      bitcoinAddress: z.string(),
      solanaAddress: z.string(),
    })
  ),
});

function hashRefreshToken(token: string, pepper: string): string {
  return crypto.createHmac('sha256', pepper).update(token).digest('hex');
}

function hashPasswordResetOtp(email: string, otp: string, pepper: string): string {
  return crypto
    .createHmac('sha256', pepper)
    .update(`${email.toLowerCase()}:${otp}`)
    .digest('hex');
}

function verifyOtpHashConstantTime(expectedHex: string, actualHex: string): boolean {
  const a = Buffer.from(expectedHex, 'hex');
  const b = Buffer.from(actualHex, 'hex');
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

function hashPassword(password: string): string {
  const saltHex = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, saltHex, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${saltHex}$${derived.toString('hex')}`;
}

function verifyPassword(password: string, storedHash: string | null | undefined): boolean {
  if (!storedHash) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const saltHex = parts[4];
  const expectedHex = parts[5];
  if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p) || !saltHex || !expectedHex) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (expectedBuf.length === 0) return false;
  const actualBuf = crypto.scryptSync(password, saltHex, expectedBuf.length, { N: n, r, p });
  return actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function parseExpirySeconds(raw: string, fallbackSeconds = 7 * 24 * 3600): number {
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.max(60, Number(trimmed));
  }
  const match = /^(\d+)([smhd])$/i.exec(trimmed);
  if (!match) return fallbackSeconds;
  const value = Number(match[1]);
  const unit = match[2]!.toLowerCase();
  const multipliers: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
  return Math.max(60, value * (multipliers[unit] ?? 86400));
}

function isPgUniqueViolation(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && 'code' in err && (err as { code?: string }).code === '23505');
}

export function createAuthRouter(
  config: AppConfig,
  stores: DataStores,
  audit: AuditService,
  emailService?: EmailDelivery
) {
  const router = Router();
  const googleClient = config.googleClientId ? new OAuth2Client(config.googleClientId) : null;
  const revokedRefreshHashes = new Set<string>();
  const activeRefreshHashes = new Set<string>();
  const refreshTtlSeconds = parseExpirySeconds(config.jwtRefreshTokenExpiry, 7 * 24 * 3600);

  async function getUserTokenVersion(userId: string): Promise<number> {
    if (!stores.db.pool) return 1;
    try {
      const res = await stores.db.query(
        `SELECT COALESCE(token_version, 1) AS token_version FROM users WHERE id = $1 LIMIT 1`,
        [userId]
      );
      const val = (res.rows[0] as { token_version?: number } | undefined)?.token_version;
      return typeof val === 'number' && Number.isFinite(val) ? val : Number(val ?? 1) || 1;
    } catch {
      return 1;
    }
  }

  async function issueSessionTokens(params: {
    userId: string;
    email?: string;
    provider: 'google' | 'email' | 'local';
    tokenVersion?: number;
    ip?: string;
    userAgent?: string;
  }) {
    const role: 'user' | 'admin' = isServerAuthorizedAdmin(config, params.userId, params.email)
      ? 'admin'
      : 'user';
    const tv = params.tokenVersion ?? 1;
    const jti = crypto.randomUUID();
    const accessToken = jwt.sign(
      { sub: params.userId, email: params.email, provider: params.provider, role, tv },
      config.jwtSecret,
      { expiresIn: config.jwtAccessTokenExpiry as jwt.SignOptions['expiresIn'] }
    );
    const refreshToken = jwt.sign(
      { sub: params.userId, email: params.email, provider: params.provider, role, tv, jti },
      config.jwtRefreshSecret,
      { expiresIn: config.jwtRefreshTokenExpiry as jwt.SignOptions['expiresIn'] }
    );

    const tokenHash = hashRefreshToken(refreshToken, config.encryptionPepper);
    const expiresAt = new Date(Date.now() + refreshTtlSeconds * 1000);

    if (stores.db.pool) {
      await stores.db.query(
        `INSERT INTO user_sessions (user_id, refresh_token_hash, ip_address, user_agent, expires_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [params.userId, tokenHash, params.ip ?? null, params.userAgent ?? null, expiresAt]
      );
    }

    if (stores.cache.isConfigured) {
      await stores.cache.setStrict(`session:active:${tokenHash}`, params.userId, refreshTtlSeconds);
    }

    if (!stores.db.pool && !stores.cache.isConfigured) {
      activeRefreshHashes.add(tokenHash);
    }

    return { accessToken, refreshToken, role };
  }

  /**
   * Registers a new email/password account in PostgreSQL with salted scrypt hashing.
   * Never creates admin users from client input; fails closed if PostgreSQL is unavailable.
   */
  router.post(
    '/register',
    strictAuthRateLimiter,
    validateBody(registerSchema),
    async (req, res) => {
      if (!stores.db.pool) {
        res.status(503).json({
          error: 'PERSISTENCE_UNAVAILABLE',
          message: 'Database persistence is unavailable. Registration requires a connected PostgreSQL database.',
        });
        return;
      }

      const body = req.body as z.infer<typeof registerSchema>;
      const normalizedEmail = body.email.toLowerCase();
      const displayName = body.displayName ?? normalizedEmail.split('@')[0] ?? 'ELIX User';
      const passwordHash = hashPassword(body.password);

      try {
        const existing = await stores.db.query(
          `SELECT id FROM users WHERE LOWER(email) = $1 LIMIT 1`,
          [normalizedEmail]
        );
        if ((existing.rowCount ?? 0) > 0) {
          res.status(409).json({
            error: 'EMAIL_ALREADY_EXISTS',
            message: 'An account with this email already exists.',
          });
          return;
        }

        const inserted = await stores.db.query(
          `INSERT INTO users (email, display_name, auth_provider, password_hash)
           VALUES ($1, $2, 'email', $3)
           RETURNING id, email, display_name, auth_provider`,
          [normalizedEmail, displayName, passwordHash]
        );

        const row = inserted.rows[0] as {
          id: string;
          email: string;
          display_name: string | null;
          auth_provider: 'email' | 'local' | 'google';
        };
        if (!row?.id) {
          throw new Error('Failed to insert user record');
        }

        const { accessToken, refreshToken, role } = await issueSessionTokens({
          userId: row.id,
          email: row.email,
          provider: 'email',
          tokenVersion: 1,
          ip: req.ip,
          userAgent: req.get('user-agent'),
        });

        await audit.record({
          userId: row.id,
          eventType: 'USER_REGISTERED',
          severity: 'info',
          ipAddress: req.ip,
          metadata: { provider: 'email' },
        });

        res.status(201).json({
          accessToken,
          refreshToken,
          user: {
            id: row.id,
            email: row.email,
            displayName: row.display_name ?? row.email,
            provider: 'email',
            role,
          },
          nonCustodialNotice:
            'Account authentication is separate from your non-custodial wallet keys, which stay encrypted strictly on your device.',
        });
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          res.status(409).json({
            error: 'EMAIL_ALREADY_EXISTS',
            message: 'An account with this email already exists.',
          });
          return;
        }
        res.status(503).json({
          error: 'PERSISTENCE_UNAVAILABLE',
          message: 'Unable to complete registration while database persistence is unavailable.',
        });
      }
    }
  );

  /**
   * Authenticates an existing email/password account against PostgreSQL using constant-time scrypt verification.
   */
  router.post(
    '/login',
    strictAuthRateLimiter,
    validateBody(loginSchema),
    async (req, res) => {
      if (!stores.db.pool) {
        res.status(503).json({
          error: 'PERSISTENCE_UNAVAILABLE',
          message: 'Database persistence is unavailable. Sign-in requires a connected PostgreSQL database.',
        });
        return;
      }

      const body = req.body as z.infer<typeof loginSchema>;
      const normalizedEmail = body.email.toLowerCase();

      try {
        const found = await stores.db.query(
          `SELECT id, email, display_name, auth_provider, password_hash
           FROM users
           WHERE LOWER(email) = $1
           LIMIT 1`,
          [normalizedEmail]
        );
        const row = found.rows[0] as
          | {
              id: string;
              email: string;
              display_name: string | null;
              auth_provider: 'email' | 'local' | 'google';
              password_hash: string | null;
            }
          | undefined;

        if (!row || !row.password_hash) {
          verifyPassword(body.password, DUMMY_PASSWORD_HASH);
          await audit.record({
            eventType: 'LOGIN_FAILED',
            severity: 'warning',
            ipAddress: req.ip,
            metadata: { reason: 'invalid_credentials' },
          });
          res.status(401).json({
            error: 'INVALID_CREDENTIALS',
            message: 'Invalid email or password.',
          });
          return;
        }

        if (!verifyPassword(body.password, row.password_hash)) {
          await audit.record({
            userId: row.id,
            eventType: 'LOGIN_FAILED',
            severity: 'warning',
            ipAddress: req.ip,
            metadata: { reason: 'invalid_credentials' },
          });
          res.status(401).json({
            error: 'INVALID_CREDENTIALS',
            message: 'Invalid email or password.',
          });
          return;
        }

        const tokenVersion = await getUserTokenVersion(row.id);
        const { accessToken, refreshToken, role } = await issueSessionTokens({
          userId: row.id,
          email: row.email,
          provider: 'email',
          tokenVersion,
          ip: req.ip,
          userAgent: req.get('user-agent'),
        });

        await audit.record({
          userId: row.id,
          eventType: 'USER_SIGN_IN',
          severity: 'info',
          ipAddress: req.ip,
          metadata: { provider: 'email' },
        });

        res.json({
          accessToken,
          refreshToken,
          user: {
            id: row.id,
            email: row.email,
            displayName: row.display_name ?? row.email,
            provider: 'email',
            role,
          },
          nonCustodialNotice:
            'Account authentication is separate from your non-custodial wallet keys, which stay encrypted strictly on your device.',
        });
      } catch {
        res.status(503).json({
          error: 'PERSISTENCE_UNAVAILABLE',
          message: 'Unable to complete sign-in while database persistence is unavailable.',
        });
      }
    }
  );

  /**
   * Returns the authenticated user's profile and server-verified role.
   */
  router.get('/me', requireJwtAuth(config), async (req: AuthenticatedRequest, res) => {
    const authUser = req.authUser!;
    if (stores.db.pool) {
      try {
        const result = await stores.db.query(
          `SELECT id, email, display_name, auth_provider FROM users WHERE id = $1 LIMIT 1`,
          [authUser.userId]
        );
        const row = result.rows[0] as
          | {
              id: string;
              email: string;
              display_name: string | null;
              auth_provider: 'email' | 'local' | 'google';
            }
          | undefined;
        if (!row) {
          res.status(401).json({
            error: 'UNAUTHORIZED',
            message: 'Authenticated account no longer exists.',
          });
          return;
        }
        const currentTokenVersion = await getUserTokenVersion(row.id);
        if ((authUser.tokenVersion ?? 1) < currentTokenVersion) {
          res.status(401).json({
            error: 'SESSION_REVOKED',
            message: 'Session has been invalidated after a password change. Please sign in again.',
          });
          return;
        }
        res.json({
          user: {
            id: row.id,
            email: row.email,
            displayName: row.display_name ?? row.email,
            provider: row.auth_provider,
            role: authUser.role,
          },
        });
        return;
      } catch {
        res.status(503).json({
          error: 'PERSISTENCE_UNAVAILABLE',
          message: 'Unable to verify account profile while database persistence is unavailable.',
        });
        return;
      }
    }

    res.json({
      user: {
        id: authUser.userId,
        email: authUser.email ?? null,
        displayName: authUser.email ?? authUser.userId,
        provider: authUser.provider,
        role: authUser.role,
      },
    });
  });

  /**
   * Optional Google Sign-In. Strictly for profile/preferences sync;
   * NEVER controls or accesses wallet private keys or recovery phrases.
   */
  router.post(
    '/google',
    strictAuthRateLimiter,
    validateBody(googleLoginSchema),
    async (req, res) => {
      if (!googleClient || !config.googleClientId) {
        res.status(503).json({
          status: 'api_not_configured',
          message:
            'API Not Configured: Set GOOGLE_OAUTH_CLIENT_ID in .env to enable Google Sign-In.',
        });
        return;
      }

      try {
        const ticket = await googleClient.verifyIdToken({
          idToken: req.body.idToken,
          audience: config.googleClientId,
        });
        const payload = ticket.getPayload();
        if (!payload?.sub || !payload.email || payload.email_verified !== true) {
          await audit.record({
            eventType: 'GOOGLE_AUTH_REJECTED',
            severity: 'warning',
            ipAddress: req.ip,
            metadata: { reason: 'missing_or_unverified_email' },
          });
          res.status(401).json({
            error: 'INVALID_GOOGLE_TOKEN',
            message: 'Verified Google identity is required.',
          });
          return;
        }

        let userId: string = crypto.randomUUID();
        if (stores.db.pool) {
          const result = await stores.db.query(
            `INSERT INTO users (email, google_sub, display_name, avatar_url, auth_provider)
             VALUES ($1, $2, $3, $4, 'google')
             ON CONFLICT (google_sub) DO UPDATE SET
               email = EXCLUDED.email,
               display_name = EXCLUDED.display_name,
               avatar_url = EXCLUDED.avatar_url,
               updated_at = NOW()
             RETURNING id`,
            [payload.email.toLowerCase(), payload.sub, payload.name ?? null, payload.picture ?? null]
          );
          userId = (result.rows[0]?.id as string) ?? userId;
        }

        const { accessToken, refreshToken, role } = await issueSessionTokens({
          userId,
          email: payload.email.toLowerCase(),
          provider: 'google',
          ip: req.ip,
          userAgent: req.get('user-agent'),
        });

        await audit.record({
          userId,
          eventType: 'GOOGLE_SIGN_IN',
          severity: 'info',
          ipAddress: req.ip,
          metadata: { provider: 'google' },
        });

        res.json({
          accessToken,
          refreshToken,
          user: {
            id: userId,
            email: payload.email.toLowerCase(),
            displayName: payload.name ?? payload.email,
            avatarUrl: payload.picture ?? null,
            provider: 'google',
            role,
          },
          nonCustodialNotice:
            'Google Sign-In is used only for optional account preferences. Your wallet keys remain encrypted strictly on your device.',
        });
      } catch {
        res.status(401).json({
          error: 'GOOGLE_AUTH_FAILED',
          message: 'Google identity verification failed.',
        });
      }
    }
  );

  /**
   * Unverified email-only session creation is disabled.
   * Rejects arbitrary email submissions without creating users or issuing JWTs.
   */
  router.post('/session', strictAuthRateLimiter, async (req, res) => {
    await audit.record({
      eventType: 'UNVERIFIED_SESSION_REJECTED',
      severity: 'warning',
      ipAddress: req.ip,
      metadata: { reason: 'arbitrary_email_session_disabled' },
    });
    res.status(403).json({
      error: 'AUTH_VERIFICATION_REQUIRED',
      message:
        'Unverified email session creation is disabled. Use /api/auth/login, /api/auth/register, or /api/auth/google.',
    });
  });

  /**
   * Refresh token rotation: fails closed on persistence failure, enforces authoritative
   * PostgreSQL/Redis revocation checks, prevents replay, and rotates tokens.
   */
  router.post(
    '/refresh',
    strictAuthRateLimiter,
    validateBody(refreshSchema),
    async (req, res) => {
      const { refreshToken } = req.body as z.infer<typeof refreshSchema>;

      let decoded: {
        sub?: string;
        email?: string;
        provider?: 'google' | 'email' | 'local';
        role?: 'user' | 'admin';
        tv?: number;
      };
      try {
        decoded = jwt.verify(refreshToken, config.jwtRefreshSecret) as typeof decoded;
        if (!decoded.sub) {
          throw new Error('Missing subject');
        }
      } catch {
        res.status(401).json({
          error: 'INVALID_REFRESH_TOKEN',
          message: 'Invalid or expired refresh token.',
        });
        return;
      }

      if (config.nodeEnv === 'production' && !stores.db.pool && !stores.cache.isConfigured) {
        res.status(503).json({
          error: 'PERSISTENCE_UNAVAILABLE',
          message: 'Session revocation persistence is unavailable.',
        });
        return;
      }

      const oldHash = hashRefreshToken(refreshToken, config.encryptionPepper);

      // 1. Strict Redis check when Redis is configured (fail closed if Redis is unreachable)
      if (stores.cache.isConfigured) {
        try {
          const isRevoked = await stores.cache.getStrict(`session:revoked:${oldHash}`);
          if (isRevoked) {
            await audit.record({
              userId: decoded.sub,
              eventType: 'REFRESH_TOKEN_REUSE_BLOCKED',
              severity: 'critical',
              ipAddress: req.ip,
            });
            res.status(401).json({
              error: 'TOKEN_REVOKED',
              message: 'Refresh token has already been rotated or revoked.',
            });
            return;
          }
          if (!stores.db.pool) {
            const activeUserId = await stores.cache.getStrict(`session:active:${oldHash}`);
            if (!activeUserId) {
              res.status(401).json({
                error: 'TOKEN_REVOKED',
                message: 'Refresh token is invalid or expired.',
              });
              return;
            }
          }
        } catch {
          res.status(503).json({
            error: 'PERSISTENCE_UNAVAILABLE',
            message: 'Unable to verify token revocation status.',
          });
          return;
        }
      }

      // 2. Authoritative PostgreSQL check & atomic rotation (fail closed on DB failure)
      if (stores.db.pool) {
        try {
          const rotated = await stores.db.query(
            `UPDATE user_sessions
             SET revoked_at = NOW()
             WHERE refresh_token_hash = $1
               AND revoked_at IS NULL
               AND expires_at > NOW()
             RETURNING id`,
            [oldHash]
          );

          if ((rotated.rowCount ?? 0) === 0) {
            await audit.record({
              userId: decoded.sub,
              eventType: 'REFRESH_TOKEN_REUSE_BLOCKED',
              severity: 'critical',
              ipAddress: req.ip,
            });
            res.status(401).json({
              error: 'TOKEN_REVOKED',
              message: 'Refresh token has already been rotated, expired, or revoked.',
            });
            return;
          }
        } catch {
          res.status(503).json({
            error: 'PERSISTENCE_UNAVAILABLE',
            message: 'Unable to verify session revocation against database.',
          });
          return;
        }
      } else if (!stores.cache.isConfigured) {
        // Ephemeral non-prod process store: fail closed if token is revoked OR unknown (e.g. post-restart)
        if (revokedRefreshHashes.has(oldHash) || !activeRefreshHashes.has(oldHash)) {
          await audit.record({
            userId: decoded.sub,
            eventType: 'REFRESH_TOKEN_REUSE_BLOCKED',
            severity: 'critical',
            ipAddress: req.ip,
          });
          res.status(401).json({
            error: 'TOKEN_REVOKED',
            message: 'Refresh token has already been rotated or revoked.',
          });
          return;
        }
      }

      // 3. Persist revocation marker in Redis/memory before issuing rotated tokens
      if (stores.cache.isConfigured) {
        try {
          await stores.cache.setStrict(`session:revoked:${oldHash}`, '1', refreshTtlSeconds);
        } catch {
          res.status(503).json({
            error: 'PERSISTENCE_UNAVAILABLE',
            message: 'Unable to persist token revocation.',
          });
          return;
        }
      }

      revokedRefreshHashes.add(oldHash);
      activeRefreshHashes.delete(oldHash);

      try {
        let nextTokenVersion = decoded.tv ?? 1;
        if (stores.db.pool) {
          const tvRes = await stores.db.query(
            `SELECT COALESCE(token_version, 1) AS token_version FROM users WHERE id = $1 LIMIT 1`,
            [decoded.sub]
          );
          const currentVersion = Number(
            (tvRes.rows[0] as { token_version?: number } | undefined)?.token_version ?? 1
          );
          if ((decoded.tv ?? 1) < currentVersion) {
            res.status(401).json({
              error: 'TOKEN_REVOKED',
              message: 'Session has been invalidated after a password change.',
            });
            return;
          }
          nextTokenVersion = currentVersion;
        }
        const nextTokens = await issueSessionTokens({
          userId: decoded.sub,
          email: decoded.email,
          provider: decoded.provider ?? 'email',
          tokenVersion: nextTokenVersion,
          ip: req.ip,
          userAgent: req.get('user-agent'),
        });

        await audit.record({
          userId: decoded.sub,
          eventType: 'REFRESH_TOKEN_ROTATED',
          severity: 'info',
          ipAddress: req.ip,
        });

        res.json({
          accessToken: nextTokens.accessToken,
          refreshToken: nextTokens.refreshToken,
        });
      } catch {
        res.status(503).json({
          error: 'PERSISTENCE_UNAVAILABLE',
          message: 'Unable to persist rotated session.',
        });
      }
    }
  );

  /**
   * Changes the authenticated user's account login password, rotates the current session,
   * and revokes all prior sessions. Separate from device wallet encryption PIN.
   */
  router.post(
    '/password/change',
    strictAuthRateLimiter,
    requireJwtAuth(config),
    validateBody(changePasswordSchema),
    async (req: AuthenticatedRequest, res) => {
      if (!stores.db.pool) {
        res.status(503).json({
          error: 'PERSISTENCE_UNAVAILABLE',
          message: 'Database persistence is unavailable. Password changes require a connected database.',
        });
        return;
      }

      const authUser = req.authUser!;
      const body = req.body as z.infer<typeof changePasswordSchema>;
      if (body.currentPassword === body.newPassword) {
        res.status(400).json({
          error: 'SAME_PASSWORD',
          message: 'New password must differ from your current password.',
        });
        return;
      }

      try {
        const userRes = await stores.db.query(
          `SELECT id, email, auth_provider, password_hash, COALESCE(token_version, 1) AS token_version
           FROM users
           WHERE id = $1
           LIMIT 1`,
          [authUser.userId]
        );
        const row = userRes.rows[0] as
          | {
              id: string;
              email: string;
              auth_provider: 'email' | 'google' | 'local';
              password_hash: string | null;
              token_version: number;
            }
          | undefined;

        if (!row) {
          res.status(404).json({ error: 'USER_NOT_FOUND', message: 'Account not found.' });
          return;
        }
        if ((authUser.tokenVersion ?? 1) < Number(row.token_version ?? 1)) {
          res.status(401).json({
            error: 'SESSION_REVOKED',
            message: 'Session has been invalidated. Please sign in again.',
          });
          return;
        }
        if (!row.password_hash) {
          res.status(400).json({
            error: 'PASSWORD_NOT_CONFIGURED',
            message:
              'This account does not have an email/password login configured. Your device wallet PIN is managed separately.',
          });
          return;
        }
        if (!verifyPassword(body.currentPassword, row.password_hash)) {
          await audit.record({
            userId: row.id,
            eventType: 'PASSWORD_CHANGE_FAILED',
            severity: 'warning',
            ipAddress: req.ip,
            metadata: { reason: 'invalid_current_password' },
          });
          res.status(401).json({
            error: 'INVALID_CURRENT_PASSWORD',
            message: 'Current password is incorrect.',
          });
          return;
        }

        const newHash = hashPassword(body.newPassword);
        const updatedRes = await stores.db.query(
          `UPDATE users
           SET password_hash = $1,
               token_version = COALESCE(token_version, 1) + 1,
               password_changed_at = NOW(),
               updated_at = NOW()
           WHERE id = $2
           RETURNING token_version`,
          [newHash, row.id]
        );
        const nextVersion = Number(
          (updatedRes.rows[0] as { token_version?: number } | undefined)?.token_version ??
            Number(row.token_version ?? 1) + 1
        );

        await stores.db.query(
          `UPDATE user_sessions
           SET revoked_at = NOW()
           WHERE user_id = $1 AND revoked_at IS NULL`,
          [row.id]
        );
        setMinimumTokenVersion(row.id, nextVersion);

        const nextSession = await issueSessionTokens({
          userId: row.id,
          email: row.email,
          provider: row.auth_provider,
          tokenVersion: nextVersion,
          ip: req.ip,
          userAgent: req.get('user-agent'),
        });

        await audit.record({
          userId: row.id,
          eventType: 'PASSWORD_CHANGED',
          severity: 'info',
          ipAddress: req.ip,
        });

        if (emailService?.isConfigured && row.email) {
          emailService.sendPasswordChangedNotificationEmail(row.email).catch(() => undefined);
        }

        res.json({
          changed: true,
          sessionsRevoked: true,
          accessToken: nextSession.accessToken,
          refreshToken: nextSession.refreshToken,
          message: 'Account password updated and prior sessions revoked.',
        });
      } catch {
        res.status(503).json({
          error: 'PERSISTENCE_UNAVAILABLE',
          message: 'Unable to update password while database persistence is unavailable.',
        });
      }
    }
  );

  /**
   * Forgot-password step 1: initiates email OTP verification without revealing email existence.
   */
  router.post(
    '/password/forgot',
    strictAuthRateLimiter,
    validateBody(forgotPasswordSchema),
    async (req, res) => {
      if (!emailService?.isConfigured) {
        res.status(503).json({
          error: 'EMAIL_DELIVERY_UNCONFIGURED',
          message:
            'Email delivery service is not configured on this server. Configure SMTP_* or RESEND_API_KEY in .env to enable email password recovery.',
        });
        return;
      }
      if (!stores.db.pool) {
        res.status(503).json({
          error: 'PERSISTENCE_UNAVAILABLE',
          message: 'Database persistence is unavailable.',
        });
        return;
      }

      const { email } = req.body as z.infer<typeof forgotPasswordSchema>;
      const normalizedEmail = email.toLowerCase();
      const genericResponse = {
        requested: true,
        cooldownSeconds: OTP_RESEND_COOLDOWN_SECONDS,
        expiryMinutes: OTP_EXPIRY_MINUTES,
        message: 'If an account is registered with that email address, a verification code has been sent.',
      };

      try {
        const userRes = await stores.db.query(
          `SELECT id, email, password_hash FROM users WHERE LOWER(email) = $1 LIMIT 1`,
          [normalizedEmail]
        );
        const userRow = userRes.rows[0] as
          | { id: string; email: string; password_hash: string | null }
          | undefined;

        if (!userRow || !userRow.password_hash) {
          res.json(genericResponse);
          return;
        }

        const recentRes = await stores.db.query(
          `SELECT id, cooldown_until
           FROM password_reset_otps
           WHERE user_id = $1
             AND used_at IS NULL
             AND invalidated_at IS NULL
             AND cooldown_until > NOW()
           ORDER BY created_at DESC
           LIMIT 1`,
          [userRow.id]
        );
        if ((recentRes.rowCount ?? 0) > 0) {
          res.json(genericResponse);
          return;
        }

        const otpCode = String(crypto.randomInt(100000, 1000000));
        const otpHash = hashPasswordResetOtp(userRow.email, otpCode, config.encryptionPepper);

        await stores.db.query(
          `UPDATE password_reset_otps
           SET invalidated_at = NOW()
           WHERE user_id = $1 AND used_at IS NULL AND invalidated_at IS NULL`,
          [userRow.id]
        );

        await stores.db.query(
          `INSERT INTO password_reset_otps (user_id, email, otp_hash, max_attempts, expires_at, cooldown_until)
           VALUES ($1, $2, $3, $4, NOW() + ($5 * INTERVAL '1 minute'), NOW() + ($6 * INTERVAL '1 second'))`,
          [
            userRow.id,
            userRow.email,
            otpHash,
            OTP_MAX_ATTEMPTS,
            OTP_EXPIRY_MINUTES,
            OTP_RESEND_COOLDOWN_SECONDS,
          ]
        );

        await emailService.sendPasswordResetOtpEmail(userRow.email, otpCode, OTP_EXPIRY_MINUTES);
        await audit.record({
          userId: userRow.id,
          eventType: 'PASSWORD_RESET_OTP_SENT',
          severity: 'info',
          ipAddress: req.ip,
        });

        res.json(genericResponse);
      } catch {
        res.status(503).json({
          error: 'RECOVERY_UNAVAILABLE',
          message: 'Unable to dispatch password recovery verification right now.',
        });
      }
    }
  );

  /**
   * Forgot-password step 2: verifies email OTP before password reset form proceeds.
   */
  router.post(
    '/password/verify-otp',
    strictAuthRateLimiter,
    validateBody(verifyOtpSchema),
    async (req, res) => {
      if (!stores.db.pool) {
        res.status(503).json({
          error: 'PERSISTENCE_UNAVAILABLE',
          message: 'Database persistence is unavailable.',
        });
        return;
      }

      const body = req.body as z.infer<typeof verifyOtpSchema>;
      const normalizedEmail = body.email.toLowerCase();

      try {
        const otpRes = await stores.db.query(
          `SELECT id, user_id, email, otp_hash, attempt_count, max_attempts, expires_at
           FROM password_reset_otps
           WHERE LOWER(email) = $1
             AND used_at IS NULL
             AND invalidated_at IS NULL
           ORDER BY created_at DESC
           LIMIT 1`,
          [normalizedEmail]
        );
        const row = otpRes.rows[0] as
          | {
              id: string;
              user_id: string;
              email: string;
              otp_hash: string;
              attempt_count: number;
              max_attempts: number;
              expires_at: string | Date;
            }
          | undefined;

        if (!row) {
          res.status(400).json({
            error: 'INVALID_OR_EXPIRED_OTP',
            message: 'Verification code is invalid or expired.',
          });
          return;
        }

        if (row.attempt_count >= row.max_attempts) {
          await stores.db.query(
            `UPDATE password_reset_otps SET invalidated_at = NOW() WHERE id = $1`,
            [row.id]
          );
          res.status(429).json({
            error: 'OTP_ATTEMPTS_EXCEEDED',
            message: 'Maximum verification attempts exceeded. Request a new code.',
          });
          return;
        }

        if (new Date(row.expires_at).getTime() <= Date.now()) {
          await stores.db.query(
            `UPDATE password_reset_otps SET invalidated_at = NOW() WHERE id = $1`,
            [row.id]
          );
          res.status(400).json({
            error: 'INVALID_OR_EXPIRED_OTP',
            message: 'Verification code is invalid or expired.',
          });
          return;
        }

        const candidateHash = hashPasswordResetOtp(row.email, body.otp, config.encryptionPepper);
        if (!verifyOtpHashConstantTime(row.otp_hash, candidateHash)) {
          const nextAttempts = row.attempt_count + 1;
          await stores.db.query(
            `UPDATE password_reset_otps
             SET attempt_count = $1,
                 invalidated_at = CASE WHEN $1 >= max_attempts THEN NOW() ELSE invalidated_at END
             WHERE id = $2`,
            [nextAttempts, row.id]
          );
          if (nextAttempts >= row.max_attempts) {
            res.status(429).json({
              error: 'OTP_ATTEMPTS_EXCEEDED',
              message: 'Maximum verification attempts exceeded. Request a new code.',
            });
            return;
          }
          res.status(400).json({
            error: 'INVALID_OR_EXPIRED_OTP',
            message: 'Verification code is invalid or expired.',
          });
          return;
        }

        res.json({ verified: true });
      } catch {
        res.status(503).json({
          error: 'PERSISTENCE_UNAVAILABLE',
          message: 'Unable to verify recovery code right now.',
        });
      }
    }
  );

  /**
   * Forgot-password step 3: consumes valid OTP transactionally, updates password,
   * invalidates all active sessions, and notifies registered email.
   */
  router.post(
    '/password/reset',
    strictAuthRateLimiter,
    validateBody(resetPasswordSchema),
    async (req, res) => {
      if (!stores.db.pool) {
        res.status(503).json({
          error: 'PERSISTENCE_UNAVAILABLE',
          message: 'Database persistence is unavailable.',
        });
        return;
      }

      const body = req.body as z.infer<typeof resetPasswordSchema>;
      const normalizedEmail = body.email.toLowerCase();
      const client = await stores.db.pool.connect();

      try {
        await client.query('BEGIN');
        const otpRes = await client.query(
          `SELECT id, user_id, email, otp_hash, attempt_count, max_attempts, expires_at
           FROM password_reset_otps
           WHERE LOWER(email) = $1
             AND used_at IS NULL
             AND invalidated_at IS NULL
           ORDER BY created_at DESC
           LIMIT 1
           FOR UPDATE`,
          [normalizedEmail]
        );
        const row = otpRes.rows[0] as
          | {
              id: string;
              user_id: string;
              email: string;
              otp_hash: string;
              attempt_count: number;
              max_attempts: number;
              expires_at: string | Date;
            }
          | undefined;

        if (!row) {
          await client.query('ROLLBACK');
          res.status(400).json({
            error: 'INVALID_OR_EXPIRED_OTP',
            message: 'Verification code is invalid or expired.',
          });
          return;
        }

        if (row.attempt_count >= row.max_attempts) {
          await client.query(
            `UPDATE password_reset_otps SET invalidated_at = NOW() WHERE id = $1`,
            [row.id]
          );
          await client.query('COMMIT');
          res.status(429).json({
            error: 'OTP_ATTEMPTS_EXCEEDED',
            message: 'Maximum verification attempts exceeded. Request a new code.',
          });
          return;
        }

        if (new Date(row.expires_at).getTime() <= Date.now()) {
          await client.query(
            `UPDATE password_reset_otps SET invalidated_at = NOW() WHERE id = $1`,
            [row.id]
          );
          await client.query('COMMIT');
          res.status(400).json({
            error: 'INVALID_OR_EXPIRED_OTP',
            message: 'Verification code is invalid or expired.',
          });
          return;
        }

        const candidateHash = hashPasswordResetOtp(row.email, body.otp, config.encryptionPepper);
        if (!verifyOtpHashConstantTime(row.otp_hash, candidateHash)) {
          const nextAttempts = row.attempt_count + 1;
          await client.query(
            `UPDATE password_reset_otps
             SET attempt_count = $1,
                 invalidated_at = CASE WHEN $1 >= max_attempts THEN NOW() ELSE invalidated_at END
             WHERE id = $2`,
            [nextAttempts, row.id]
          );
          await client.query('COMMIT');
          if (nextAttempts >= row.max_attempts) {
            res.status(429).json({
              error: 'OTP_ATTEMPTS_EXCEEDED',
              message: 'Maximum verification attempts exceeded. Request a new code.',
            });
            return;
          }
          res.status(400).json({
            error: 'INVALID_OR_EXPIRED_OTP',
            message: 'Verification code is invalid or expired.',
          });
          return;
        }

        const newHash = hashPassword(body.newPassword);
        await client.query(
          `UPDATE password_reset_otps SET used_at = NOW() WHERE id = $1`,
          [row.id]
        );
        await client.query(
          `UPDATE password_reset_otps
           SET invalidated_at = NOW()
           WHERE user_id = $1 AND id <> $2 AND used_at IS NULL AND invalidated_at IS NULL`,
          [row.user_id, row.id]
        );

        const userUpdateRes = await client.query(
          `UPDATE users
           SET password_hash = $1,
               token_version = COALESCE(token_version, 1) + 1,
               password_changed_at = NOW(),
               updated_at = NOW()
           WHERE id = $2
           RETURNING token_version`,
          [newHash, row.user_id]
        );
        const nextVersion = Number(
          (userUpdateRes.rows[0] as { token_version?: number } | undefined)?.token_version ?? 2
        );

        await client.query(
          `UPDATE user_sessions
           SET revoked_at = NOW()
           WHERE user_id = $1 AND revoked_at IS NULL`,
          [row.user_id]
        );
        await client.query('COMMIT');

        setMinimumTokenVersion(row.user_id, nextVersion);
        await audit.record({
          userId: row.user_id,
          eventType: 'PASSWORD_RESET_COMPLETED',
          severity: 'info',
          ipAddress: req.ip,
        });

        if (emailService?.isConfigured) {
          emailService.sendPasswordChangedNotificationEmail(row.email).catch(() => undefined);
        }

        res.json({
          reset: true,
          sessionsRevoked: true,
          message:
            'Your account password has been reset and existing sessions have been invalidated. Your device wallet encryption PIN and seed phrase remain unchanged.',
        });
      } catch {
        await client.query('ROLLBACK').catch(() => undefined);
        res.status(503).json({
          error: 'PERSISTENCE_UNAVAILABLE',
          message: 'Unable to complete password reset right now.',
        });
      } finally {
        client.release();
      }
    }
  );

  /**
   * Explicitly revokes a refresh token on logout. Fails closed on persistence failure.
   */
  router.post('/logout', validateBody(refreshSchema), async (req: AuthenticatedRequest, res) => {
    const { refreshToken } = req.body as z.infer<typeof refreshSchema>;
    const tokenHash = hashRefreshToken(refreshToken, config.encryptionPepper);

    if (stores.db.pool) {
      try {
        await stores.db.query(
          `UPDATE user_sessions SET revoked_at = NOW() WHERE refresh_token_hash = $1`,
          [tokenHash]
        );
      } catch {
        res.status(503).json({
          error: 'PERSISTENCE_UNAVAILABLE',
          message: 'Unable to revoke session in database.',
        });
        return;
      }
    }

    if (stores.cache.isConfigured) {
      try {
        await stores.cache.setStrict(`session:revoked:${tokenHash}`, '1', refreshTtlSeconds);
      } catch {
        res.status(503).json({
          error: 'PERSISTENCE_UNAVAILABLE',
          message: 'Unable to revoke session in cache.',
        });
        return;
      }
    }

    revokedRefreshHashes.add(tokenHash);
    activeRefreshHashes.delete(tokenHash);

    await audit.record({
      userId: req.authUser?.userId,
      eventType: 'SESSION_LOGOUT_REVOKED',
      severity: 'info',
      ipAddress: req.ip,
    });

    res.json({ revoked: true });
  });

  /**
   * Registers non-secret wallet metadata (public addresses & derivation paths only).
   */
  router.post(
    '/wallets/metadata',
    validateBody(registerWalletMetadataSchema),
    async (req: AuthenticatedRequest, res) => {
      const body = req.body as z.infer<typeof registerWalletMetadataSchema>;
      const requesterUserId = req.authUser?.userId ?? null;

      if (stores.db.pool) {
        try {
          const existingRes = await stores.db.query(
            `SELECT id, user_id FROM wallets_metadata WHERE wallet_fingerprint = $1 LIMIT 1`,
            [body.walletFingerprint]
          );
          const existingWallet = existingRes.rows[0] as
            | { id?: string; user_id?: string | null }
            | undefined;

          if (
            existingWallet?.user_id &&
            requesterUserId &&
            existingWallet.user_id !== requesterUserId &&
            req.authUser?.role !== 'admin'
          ) {
            res.status(403).json({
              error: 'FORBIDDEN',
              message: 'Access denied to another user wallet metadata.',
            });
            return;
          }

          const wRes = await stores.db.query(
            `INSERT INTO wallets_metadata (user_id, wallet_fingerprint, label, backup_verified)
             VALUES ($1, $2, $3, TRUE)
             ON CONFLICT (wallet_fingerprint) DO UPDATE SET
               user_id = COALESCE(wallets_metadata.user_id, EXCLUDED.user_id),
               label = EXCLUDED.label,
               updated_at = NOW()
             RETURNING id`,
            [requesterUserId, body.walletFingerprint, body.label]
          );
          const walletId = wRes.rows[0]?.id as string;

          for (const acc of body.accounts) {
            const accRes = await stores.db.query(
              `INSERT INTO wallet_accounts_metadata (wallet_id, account_index, label)
               VALUES ($1, $2, $3)
               ON CONFLICT (wallet_id, account_index) DO UPDATE SET label = EXCLUDED.label
               RETURNING id`,
              [walletId, acc.accountIndex, acc.label]
            );
            const accountId = accRes.rows[0]?.id as string;
            const entries: Array<[string, string, string]> = [
              ['evm', acc.evmAddress, `m/44'/60'/0'/0/${acc.accountIndex}`],
              ['bitcoin', acc.bitcoinAddress, `m/84'/0'/0'/0/${acc.accountIndex}`],
              ['solana', acc.solanaAddress, `m/44'/501'/${acc.accountIndex}'/0'`],
            ];
            for (const [family, addr, path] of entries) {
              await stores.db.query(
                `INSERT INTO wallet_addresses (account_id, network_family, address, derivation_path, is_testnet)
                 VALUES ($1, $2, $3, $4, FALSE)
                 ON CONFLICT (account_id, network_family, is_testnet) DO UPDATE SET address = EXCLUDED.address`,
                [accountId, family, addr, path]
              );
            }
          }
        } catch {
          // Non-fatal if DB unavailable
        }
      }

      await audit.record({
        walletAddress: body.accounts[0]?.evmAddress,
        eventType: 'WALLET_METADATA_REGISTERED',
        severity: 'info',
        ipAddress: req.ip,
        metadata: { fingerprint: body.walletFingerprint, accountCount: body.accounts.length },
      });

      res.json({ status: 'ok', walletFingerprint: body.walletFingerprint });
    }
  );

  return router;
}
