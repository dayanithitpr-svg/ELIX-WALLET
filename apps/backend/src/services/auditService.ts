import type { DataStores } from '../db/pool.js';
import { scrubSecrets } from '../utils/logger.js';

export interface AuditEventInput {
  userId?: string;
  walletAddress?: string;
  eventType: string;
  severity: 'info' | 'warning' | 'critical';
  ipAddress?: string;
  metadata?: Record<string, unknown>;
}

export interface StoredAuditEvent {
  id: string;
  userId?: string;
  walletAddress?: string;
  eventType: string;
  severity: 'info' | 'warning' | 'critical';
  metadata: Record<string, unknown>;
  createdAt: string;
}

export class AuditService {
  private readonly recentEvents: StoredAuditEvent[] = [];
  private readonly maxMemoryEvents = 200;

  constructor(private readonly stores: DataStores) {}

  async record(input: AuditEventInput): Promise<void> {
    const cleanMeta = scrubSecrets(input.metadata ?? {}) as Record<string, unknown>;
    const event: StoredAuditEvent = {
      id: crypto.randomUUID(),
      userId: input.userId,
      walletAddress: input.walletAddress,
      eventType: input.eventType,
      severity: input.severity,
      metadata: cleanMeta,
      createdAt: new Date().toISOString(),
    };

    this.recentEvents.unshift(event);
    if (this.recentEvents.length > this.maxMemoryEvents) {
      this.recentEvents.pop();
    }

    if (this.stores.db.pool) {
      try {
        await this.stores.db.query(
          `INSERT INTO security_audit_logs (id, user_id, wallet_address, event_type, severity, ip_address, metadata)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            event.id,
            input.userId ?? null,
            input.walletAddress ?? null,
            input.eventType,
            input.severity,
            input.ipAddress ?? null,
            JSON.stringify(cleanMeta),
          ]
        );
      } catch {
        // Non-blocking audit persistence on event write
      }
    }
  }

  /**
   * Lists audit events scoped strictly at the database level.
   * Never exposes IP addresses or un-scrubbed secrets.
   */
  async listForSubject(params: {
    requesterUserId: string;
    requesterRole: 'user' | 'admin';
    filterUserId?: string;
    limit?: number;
  }): Promise<StoredAuditEvent[]> {
    const limit = Math.min(100, Math.max(1, params.limit ?? 50));

    if (this.stores.db.pool) {
      if (params.requesterRole === 'admin') {
        const res = params.filterUserId
          ? await this.stores.db.query(
              `SELECT id, user_id, wallet_address, event_type, severity, metadata, created_at
               FROM security_audit_logs
               WHERE user_id = $1
               ORDER BY created_at DESC
               LIMIT $2`,
              [params.filterUserId, limit]
            )
          : await this.stores.db.query(
              `SELECT id, user_id, wallet_address, event_type, severity, metadata, created_at
               FROM security_audit_logs
               ORDER BY created_at DESC
               LIMIT $1`,
              [limit]
            );

        return res.rows.map((r) => ({
          id: r.id as string,
          userId: (r.user_id as string | null) ?? undefined,
          walletAddress: (r.wallet_address as string | null) ?? undefined,
          eventType: r.event_type as string,
          severity: r.severity as 'info' | 'warning' | 'critical',
          metadata: scrubSecrets((r.metadata as Record<string, unknown>) ?? {}) as Record<string, unknown>,
          createdAt: new Date(r.created_at as string).toISOString(),
        }));
      }

      const res = await this.stores.db.query(
        `SELECT id, user_id, wallet_address, event_type, severity, metadata, created_at
         FROM security_audit_logs
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT $2`,
        [params.requesterUserId, limit]
      );
      return res.rows.map((r) => ({
        id: r.id as string,
        userId: (r.user_id as string | null) ?? undefined,
        walletAddress: (r.wallet_address as string | null) ?? undefined,
        eventType: r.event_type as string,
        severity: r.severity as 'info' | 'warning' | 'critical',
        metadata: scrubSecrets((r.metadata as Record<string, unknown>) ?? {}) as Record<string, unknown>,
        createdAt: new Date(r.created_at as string).toISOString(),
      }));
    }

    if (params.requesterRole === 'admin') {
      const rows = params.filterUserId
        ? this.recentEvents.filter((e) => e.userId === params.filterUserId)
        : this.recentEvents;
      return rows.slice(0, limit);
    }

    return this.recentEvents
      .filter((e) => e.userId === params.requesterUserId)
      .slice(0, limit);
  }
}
