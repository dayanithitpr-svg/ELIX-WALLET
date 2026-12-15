import { Pool } from 'pg';
import { Redis } from 'ioredis';
import type { AppConfig } from '../config/env.js';
import { logger } from '../utils/logger.js';

export class CacheStore {
  private readonly memory = new Map<string, { value: string; expiresAt: number }>();
  private readonly redis: Redis | null;

  constructor(redisUrl: string) {
    if (redisUrl) {
      this.redis = new Redis(redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
      });
      this.redis.on('error', (err) => {
        logger.warn('Redis connection error (using in-memory cache fallback)', {
          error: err.message,
        });
      });
    } else {
      this.redis = null;
    }
  }

  async connect(): Promise<boolean> {
    if (!this.redis) return false;
    try {
      await this.redis.connect();
      await this.redis.ping();
      return true;
    } catch {
      return false;
    }
  }

  async isHealthy(): Promise<{ configured: boolean; connected: boolean; latencyMs?: number; message?: string }> {
    if (!this.redis) {
      return { configured: false, connected: false, message: 'REDIS_URL not configured (in-memory fallback active)' };
    }
    const start = Date.now();
    try {
      await this.redis.ping();
      return { configured: true, connected: true, latencyMs: Date.now() - start };
    } catch (err) {
      return {
        configured: true,
        connected: false,
        latencyMs: Date.now() - start,
        message: err instanceof Error ? err.message : 'Redis unreachable',
      };
    }
  }

  get isConfigured(): boolean {
    return this.redis !== null;
  }

  /**
   * Strict Redis read for security-critical checks (e.g. token revocation).
   * Throws if Redis is configured but unavailable so callers fail closed.
   */
  async getStrict(key: string): Promise<string | null> {
    if (!this.redis) {
      throw new Error('Redis is not configured');
    }
    if (this.redis.status !== 'ready') {
      throw new Error('Redis connection is not ready');
    }
    return this.redis.get(key);
  }

  /**
   * Strict Redis write for security-critical checks (e.g. token revocation).
   * Throws if Redis is configured but unavailable so callers fail closed.
   */
  async setStrict(key: string, value: string, ttlSeconds: number): Promise<void> {
    if (!this.redis) {
      throw new Error('Redis is not configured');
    }
    if (this.redis.status !== 'ready') {
      throw new Error('Redis connection is not ready');
    }
    await this.redis.set(key, value, 'EX', ttlSeconds);
  }

  async getJson<T>(key: string): Promise<T | null> {
    if (this.redis && this.redis.status === 'ready') {
      try {
        const raw = await this.redis.get(key);
        return raw ? (JSON.parse(raw) as T) : null;
      } catch {
        // fallback to memory
      }
    }
    const item = this.memory.get(key);
    if (!item) return null;
    if (Date.now() > item.expiresAt) {
      this.memory.delete(key);
      return null;
    }
    return JSON.parse(item.value) as T;
  }

  async setJson<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
    const encoded = JSON.stringify(value);
    if (this.redis && this.redis.status === 'ready') {
      try {
        await this.redis.set(key, encoded, 'EX', ttlSeconds);
        return;
      } catch {
        // fallback to memory
      }
    }
    this.memory.set(key, {
      value: encoded,
      expiresAt: Date.now() + ttlSeconds * 1000,
    });
  }

  async close(): Promise<void> {
    if (this.redis) {
      await this.redis.quit().catch(() => undefined);
    }
  }
}

export class DatabaseClient {
  readonly pool: Pool | null;

  constructor(databaseUrl: string) {
    if (!databaseUrl) {
      this.pool = null;
      return;
    }
    this.pool = new Pool({
      connectionString: databaseUrl,
      max: 15,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });
    this.pool.on('error', (err) => {
      logger.error('Unexpected PostgreSQL pool error', { error: err.message });
    });
  }

  async isHealthy(): Promise<{ configured: boolean; connected: boolean; latencyMs?: number; message?: string }> {
    if (!this.pool) {
      return { configured: false, connected: false, message: 'DATABASE_URL not configured' };
    }
    const start = Date.now();
    try {
      await this.pool.query('SELECT 1');
      return { configured: true, connected: true, latencyMs: Date.now() - start };
    } catch (err) {
      return {
        configured: true,
        connected: false,
        latencyMs: Date.now() - start,
        message: err instanceof Error ? err.message : 'PostgreSQL unreachable',
      };
    }
  }

  async query(sql: string, params: unknown[] = []) {
    if (!this.pool) {
      throw new Error('PostgreSQL is not configured');
    }
    return this.pool.query(sql, params);
  }

  async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end().catch(() => undefined);
    }
  }
}

export interface DataStores {
  db: DatabaseClient;
  cache: CacheStore;
}

export function createDataStores(config: AppConfig): DataStores {
  return {
    db: new DatabaseClient(config.databaseUrl),
    cache: new CacheStore(config.redisUrl),
  };
}
