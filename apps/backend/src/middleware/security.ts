import type { NextFunction, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import cors from 'cors';
import jwt from 'jsonwebtoken';
import { z, type ZodSchema } from 'zod';
import { SUPPORTED_NETWORKS, type NetworkId } from '@wallet/shared';
import type { AppConfig } from '../config/env.js';

const FORBIDDEN_SECRET_FIELDS = [
  'mnemonic',
  'seedphrase',
  'seed_phrase',
  'recoveryphrase',
  'recovery_phrase',
  'privatekey',
  'private_key',
  'secretkey',
  'secret_key',
];

export function createSecurityMiddleware(config: AppConfig) {
  return [
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          objectSrc: ["'none'"],
          upgradeInsecureRequests: config.nodeEnv === 'production' ? [] : null,
        },
      },
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      hsts: config.nodeEnv === 'production',
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    }),
    cors({
      origin: (origin, cb) => {
        if (!origin || config.corsOrigins.includes(origin) || config.nodeEnv === 'development') {
          cb(null, true);
          return;
        }
        cb(new Error('Origin not allowed by CORS'));
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    }),
  ];
}

export function createApiRateLimiter(config: AppConfig) {
  return rateLimit({
    windowMs: config.rateLimitWindowMs,
    max: config.rateLimitMaxRequests,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      status: 'rate_limited',
      message: 'Too many requests. Please slow down and try again shortly.',
    },
  });
}

export const strictAuthRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    status: 'rate_limited',
    message: 'Too many authentication attempts. Try again later.',
  },
});

/**
 * Enforces non-custodial architecture at the API boundary:
 * Rejects any request payload attempting to transmit seed phrases or private keys to the server.
 */
export function rejectSecretKeyPayloads(req: Request, res: Response, next: NextFunction) {
  if (req.body && typeof req.body === 'object') {
    const containsForbiddenKey = (obj: unknown): string | null => {
      if (!obj || typeof obj !== 'object') return null;
      if (Array.isArray(obj)) {
        for (const item of obj) {
          const hit = containsForbiddenKey(item);
          if (hit) return hit;
        }
        return null;
      }
      for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
        if (FORBIDDEN_SECRET_FIELDS.includes(k.toLowerCase())) {
          return k;
        }
        const nested = containsForbiddenKey(v);
        if (nested) return nested;
      }
      return null;
    };

    const hit = containsForbiddenKey(req.body);
    if (hit) {
      res.status(400).json({
        error: 'NON_CUSTODIAL_VIOLATION',
        message: `Forbidden field "${hit}": private keys and recovery phrases must NEVER be transmitted to the backend.`,
      });
      return;
    }
  }
  next();
}

/**
 * Prevents accidental mainnet transaction broadcasting when ENABLE_MAINNET_TRANSACTIONS=false.
 */
export function assertMainnetAllowed(config: AppConfig, networkId: NetworkId): string | null {
  const net = SUPPORTED_NETWORKS[networkId];
  if (!net) return `Unsupported network: ${networkId}`;
  if (!net.isTestnet && !config.enableMainnetTransactions) {
    return `Mainnet transactions are disabled in ${config.nodeEnv} mode (ENABLE_MAINNET_TRANSACTIONS=false). Use a testnet or enable ENABLE_MAINNET_TRANSACTIONS=true explicitly.`;
  }
  return null;
}

export function validateBody<T>(schema: ZodSchema<T>) {
  return (req: Request, res: Response, next: NextFunction) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => ({
        path: i.path.join('.'),
        message: i.message,
      }));
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: issues[0]?.message ?? 'Invalid request body',
        issues,
      });
      return;
    }
    req.body = parsed.data;
    next();
  };
}

export interface AuthenticatedRequest extends Request {
  authUser?: {
    userId: string;
    email?: string;
    provider: 'google' | 'email' | 'local';
    role: 'user' | 'admin';
    tokenVersion?: number;
  };
}

const minTokenVersionByUser = new Map<string, number>();

export function setMinimumTokenVersion(userId: string, minVersion: number): void {
  const prev = minTokenVersionByUser.get(userId) ?? 1;
  if (minVersion > prev) {
    minTokenVersionByUser.set(userId, minVersion);
  }
}

export interface AuthSecurityConfig {
  jwtSecret: string;
  adminUserIds?: string[];
  adminEmails?: string[];
}

export function isServerAuthorizedAdmin(
  config: Pick<AuthSecurityConfig, 'adminUserIds' | 'adminEmails'>,
  userId?: string,
  email?: string
): boolean {
  if (userId && config.adminUserIds?.includes(userId)) {
    return true;
  }
  if (email && config.adminEmails?.includes(email.toLowerCase())) {
    return true;
  }
  return false;
}

function toAuthSecurityConfig(configOrSecret: string | AuthSecurityConfig): AuthSecurityConfig {
  return typeof configOrSecret === 'string' ? { jwtSecret: configOrSecret } : configOrSecret;
}

function parseBearerAuth(
  req: Request,
  configOrSecret: string | AuthSecurityConfig
): AuthenticatedRequest['authUser'] | null {
  const authCfg = toAuthSecurityConfig(configOrSecret);
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token) return null;
  const decoded = jwt.verify(token, authCfg.jwtSecret) as {
    sub?: string;
    email?: string;
    provider?: 'google' | 'email' | 'local';
    role?: 'user' | 'admin';
    tv?: number;
  };
  if (!decoded.sub) return null;

  const minVersion = minTokenVersionByUser.get(decoded.sub) ?? 1;
  if (typeof decoded.tv === 'number' && decoded.tv < minVersion) {
    return null;
  }

  // Admin privileges require BOTH a signed admin claim AND an explicit server-side admin allowlist match.
  const isAdmin =
    decoded.role === 'admin' && isServerAuthorizedAdmin(authCfg, decoded.sub, decoded.email);

  return {
    userId: decoded.sub,
    email: decoded.email,
    provider: decoded.provider ?? 'local',
    role: isAdmin ? 'admin' : 'user',
    tokenVersion: typeof decoded.tv === 'number' ? decoded.tv : 1,
  };
}

export function optionalJwtAuth(configOrSecret: string | AuthSecurityConfig) {
  return (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
    try {
      const user = parseBearerAuth(req, configOrSecret);
      if (user) req.authUser = user;
    } catch {
      // Optional auth ignores expired/invalid token unless route requires auth
    }
    next();
  };
}

export function requireJwtAuth(configOrSecret: string | AuthSecurityConfig) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const user = parseBearerAuth(req, configOrSecret);
      if (!user) {
        res.status(401).json({
          error: 'UNAUTHORIZED',
          message: 'Authentication required.',
        });
        return;
      }
      req.authUser = user;
      next();
    } catch {
      res.status(401).json({
        error: 'INVALID_TOKEN',
        message: 'Invalid or expired authentication token.',
      });
    }
  };
}

export function requireAdminAuth(configOrSecret: string | AuthSecurityConfig) {
  const jwtGate = requireJwtAuth(configOrSecret);
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    jwtGate(req, res, () => {
      if (req.authUser?.role !== 'admin') {
        res.status(403).json({
          error: 'FORBIDDEN',
          message: 'Administrator privileges are required for this endpoint.',
        });
        return;
      }
      next();
    });
  };
}
