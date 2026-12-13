import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import type { RedisWritable } from '@konnectere/bff-kit';
import {
  AuditRepository,
  type AuditEventInput,
  type AuditEventRecord,
  type AuditFilter,
} from '../../src/audit/audit.repository.js';
import {
  SettingsRepository,
  type SettingHistoryRow,
  type SettingRow,
} from '../../src/settings/settings.repository.js';

export class FakeRedis implements RedisWritable {
  readonly data = new Map<string, string>();
  async get(key: string) {
    return this.data.get(key) ?? null;
  }
  async set(key: string, value: string) {
    this.data.set(key, value);
    return 'OK';
  }
  async del(...keys: string[]) {
    keys.forEach((k) => this.data.delete(k));
    return keys.length;
  }
  async ping() {
    return 'PONG';
  }
}

export const SERVICE_KEY = 'test-writer-key';

/** Crea una sesión en el FakeRedis y devuelve las cookies a enviar. */
export function loginAs(
  redis: FakeRedis,
  permissions: string[],
  userId = 'user-admin-1',
): { cookie: string; csrf: string } {
  const sid = `sid-${randomUUID()}`;
  redis.data.set(
    `knx:sess:${sid}`,
    JSON.stringify({
      sid,
      userId,
      provider: 'local',
      authMethod: 'local',
      username: 'admin',
      roles: [],
      permissions,
      expiresAt: Date.now() + 3_600_000,
      createdAt: Date.now(),
      tokens: { accessToken: '', accessTokenExpiresAt: 0 },
    }),
  );
  return { cookie: `knx_sid=${sid}; knx_csrf=csrf-token-123`, csrf: 'csrf-token-123' };
}

export class InMemoryAuditRepository extends AuditRepository {
  readonly events: (AuditEventRecord & { key?: string; hash?: string })[] = [];
  private seq = 0;
  failInsert = false;
  /** Si es un número, `list` lanza a partir de la llamada N (1-based). */
  failListFrom: number | undefined;
  private listCalls = 0;

  async ping() {}

  async insert(input: AuditEventInput) {
    if (this.failInsert) throw new Error('db caída');
    if (input.idempotencyKey) {
      const existing = this.events.find((e) => e.key === input.idempotencyKey);
      if (existing) {
        if (existing.hash !== input.bodyHash)
          throw new ConflictException('Idempotency-Key reutilizada');
        return { record: existing, created: false };
      }
    }
    this.seq += 1;
    const record = {
      id: `00000000-0000-7000-8000-${String(this.seq).padStart(12, '0')}`,
      occurredAt: input.occurredAt,
      receivedAt: new Date(),
      actor: input.actor,
      action: input.action,
      resource: { type: input.resource.type, id: input.resource.id ?? null },
      module: input.module,
      outcome: input.outcome,
      metadata: input.metadata ?? null,
      requestId: input.requestId ?? null,
      source: input.source,
      key: input.idempotencyKey,
      hash: input.bodyHash,
    };
    this.events.push(record);
    return { record, created: true };
  }

  async purgeOlderThan(cutoff: Date) {
    const keep = this.events.filter((e) => e.occurredAt >= cutoff);
    const removed = this.events.length - keep.length;
    this.events.splice(0, this.events.length, ...keep);
    return removed;
  }

  async list(f: AuditFilter) {
    this.listCalls += 1;
    if (this.failListFrom !== undefined && this.listCalls >= this.failListFrom) {
      throw new Error('db caída al listar');
    }
    return this.events
      .filter((e) => !f.actor || e.actor.userId === f.actor)
      .filter((e) => !f.module || e.module === f.module)
      .filter((e) => !f.action || e.action.toLowerCase().includes(f.action.toLowerCase()))
      .filter((e) => !f.outcome || e.outcome === f.outcome)
      .filter((e) => !f.from || e.occurredAt >= f.from)
      .filter((e) => !f.to || e.occurredAt <= f.to)
      .filter((e) => !f.cursor || e.id < f.cursor)
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .slice(0, f.limit);
  }
}

export class InMemorySettingsRepository extends SettingsRepository {
  readonly rows = new Map<string, SettingRow>();
  readonly log: SettingHistoryRow[] = [];
  private seq = 0;

  private push(
    key: string,
    change: { oldValue: unknown; newValue: unknown },
    by: string,
    requestId?: string,
  ) {
    this.seq += 1;
    this.log.push({
      id: `00000000-0000-7000-8000-${String(this.seq).padStart(12, '0')}`,
      key,
      oldValue: change.oldValue ?? null,
      newValue: change.newValue ?? null,
      changedBy: by,
      changedAt: new Date(),
      requestId: requestId ?? null,
    });
  }

  async all() {
    return [...this.rows.values()];
  }
  async get(key: string) {
    return this.rows.get(key) ?? null;
  }
  async set(key: string, value: unknown, by: string, requestId?: string) {
    this.push(key, { oldValue: this.rows.get(key)?.value, newValue: value }, by, requestId);
    const row = { key, value, updatedAt: new Date(), updatedBy: by };
    this.rows.set(key, row);
    return row;
  }
  async reset(key: string, by: string, requestId?: string) {
    const previous = this.rows.get(key);
    if (!previous) return false;
    this.rows.delete(key);
    this.push(key, { oldValue: previous.value, newValue: null }, by, requestId);
    return true;
  }
  async history(key: string, limit: number, cursor?: string) {
    return this.log
      .filter((r) => r.key === key && (!cursor || r.id < cursor))
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .slice(0, limit);
  }
}
