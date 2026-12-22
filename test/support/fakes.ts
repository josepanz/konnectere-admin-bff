/* eslint-disable complexity -- fakes en memoria que imitan la lógica de los repositorios */
import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import { cookieNames, type CookieNames, type RedisWritable } from '@konnectere/bff-kit';
import {
  AuditRepository,
  type AuditEventInput,
  type AuditEventRecord,
  type AuditFilter,
} from '../../src/audit/audit.repository.js';
import { GENESIS_HASH, eventHash, type ChainRow } from '../../src/audit/audit-chain.js';
import { deriveCode } from '../../src/audit/audit-codes.js';
import type { DataChangeFilter, DataChangeRecord } from '../../src/audit/audit.model.js';
import {
  DataChangeRepository,
  type DataChangeInput,
} from '../../src/audit/data-change.repository.js';
import { computeFields } from '../../src/audit/data-changes.js';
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

/** Origen del shell en los tests (`APP_BASE_URL`): las mutaciones con sesión lo mandan como un navegador. */
export const ORIGIN = 'http://localhost:5173';

/**
 * Crea una sesión en el FakeRedis y devuelve las cookies a enviar. Por defecto los nombres de la configuración por
 * defecto (`knx_sid` y `__Host-knx_csrf`, `COOKIE_SECURE=true`).
 */
export function loginAs(
  redis: FakeRedis,
  permissions: string[],
  userId = 'user-admin-1',
  names: CookieNames = cookieNames(),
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
  return {
    cookie: `${names.session}=${sid}; ${names.csrf}=csrf-token-123`,
    csrf: 'csrf-token-123',
  };
}

export class InMemoryAuditRepository extends AuditRepository {
  readonly events: (AuditEventRecord & { key?: string; bodyHash?: string; prevHash?: string })[] =
    [];
  private seq = 0;
  failInsert = false;
  /** Si es un número, `list` lanza a partir de la llamada N (1-based). */
  failListFrom: number | undefined;
  private listCalls = 0;

  async ping() {}

  async insert(input: AuditEventInput) {
    if (this.failInsert) throw new Error('db caída');
    const existing = input.idempotencyKey
      ? this.events.find((e) => e.key === input.idempotencyKey)
      : input.eventId
        ? this.events.find((e) => e.source === input.source && e.eventId === input.eventId)
        : undefined;
    if (existing) {
      if (input.idempotencyKey && existing.bodyHash !== input.bodyHash) {
        throw new ConflictException('Idempotency-Key reutilizada');
      }
      return { record: existing, created: false };
    }
    this.seq += 1;
    const last = this.events.at(-1);
    const prevHash = last?.hash ?? GENESIS_HASH;
    const code = input.code ?? deriveCode(input.action);
    const result = input.result ?? input.outcome;
    const detail = input.detail ?? input.metadata ?? null;
    const traceId = input.traceId ?? input.requestId ?? null;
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
      eventId: input.eventId ?? null,
      code,
      result,
      traceId,
      ip: input.ip ?? null,
      userAgent: input.userAgent ?? null,
      detail,
      seq: this.seq,
      hash: eventHash(prevHash, {
        seq: this.seq,
        source: input.source,
        eventId: input.eventId ?? null,
        code,
        result,
        actorUserId: input.actor.userId,
        actorProvider: input.actor.provider,
        resourceType: input.resource.type,
        resourceId: input.resource.id ?? null,
        module: input.module,
        traceId,
        ip: input.ip ?? null,
        userAgent: input.userAgent ?? null,
        occurredAt: input.occurredAt,
        detail,
      }),
      prevHash,
      canonVersion: 1,
      key: input.idempotencyKey,
      bodyHash: input.bodyHash,
    };
    this.events.push(record);
    return { record, created: true };
  }

  async findById(id: string) {
    return this.events.find((e) => e.id === id) ?? null;
  }

  async sources() {
    const map = new Map<string, Date>();
    for (const e of this.events) map.set(e.source, e.receivedAt);
    return [...map].map(([source, lastReceivedAt]) => ({ source, lastReceivedAt }));
  }

  async chainBatch(afterSeq: number, limit: number): Promise<ChainRow[]> {
    return this.events
      .filter((e) => e.seq !== null && e.seq > afterSeq)
      .slice(0, limit)
      .map((e) => ({
        seq: e.seq as number,
        source: e.source,
        eventId: e.eventId,
        code: e.code ?? '',
        result: e.result ?? e.outcome,
        actorUserId: e.actor.userId,
        actorProvider: e.actor.provider,
        resourceType: e.resource.type,
        resourceId: e.resource.id,
        module: e.module,
        traceId: e.traceId,
        ip: e.ip,
        userAgent: e.userAgent,
        occurredAt: e.occurredAt,
        detail: e.detail,
        prevHash: e.prevHash ?? '',
        hash: e.hash ?? '',
        canonVersion: e.canonVersion ?? 1,
      }));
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
    const outcomeOf = (e: AuditEventRecord) => e.result ?? e.outcome;
    return this.events
      .filter((e) => !f.actor || e.actor.userId === f.actor)
      .filter((e) => !f.module || e.module === f.module)
      .filter((e) => !f.source || e.source === f.source)
      .filter((e) => !f.code || e.code === f.code)
      .filter((e) => !f.resourceType || e.resource.type === f.resourceType)
      .filter((e) => !f.resourceId || e.resource.id === f.resourceId)
      .filter((e) => !f.traceId || e.traceId === f.traceId || e.requestId === f.traceId)
      .filter((e) => !f.action || e.action.toLowerCase().includes(f.action.toLowerCase()))
      .filter(
        (e) =>
          !f.q ||
          `${e.code} ${e.action} ${e.resource.type}`.toLowerCase().includes(f.q.toLowerCase()),
      )
      .filter((e) => !f.outcome || outcomeOf(e) === f.outcome)
      .filter((e) => !f.from || e.occurredAt >= f.from)
      .filter((e) => !f.to || e.occurredAt <= f.to)
      .filter((e) => !f.cursor || e.id < f.cursor)
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .slice(0, f.limit);
  }
}

export class InMemoryDataChangeRepository extends DataChangeRepository {
  readonly rows: DataChangeRecord[] = [];
  private n = 0;

  async insertMany(inputs: DataChangeInput[]) {
    let inserted = 0;
    for (const c of inputs) {
      if (this.rows.some((r) => r.source === c.source && r.seq === c.seq)) continue;
      this.n += 1;
      inserted += 1;
      const prev = this.rows.filter(
        (r) => r.source === c.source && r.table === c.table && r.recordId === c.recordId,
      );
      this.rows.push({
        id: `00000000-0000-7000-8000-${String(this.n).padStart(12, '0')}`,
        source: c.source,
        seq: c.seq,
        module: c.module,
        table: c.table,
        recordId: c.recordId,
        operation: c.operation,
        version: c.version ?? (c.operation === 'I' ? 1 : prev.length + 1),
        changedColumns: c.changedColumns,
        fields: computeFields(c.operation, c.changedColumns, c.oldData, c.newData),
        oldData: c.oldData,
        newData: c.newData,
        checksum: c.checksum,
        actor: c.actor,
        reason: c.reason,
        traceId: c.traceId,
        at: c.at,
      });
    }
    return { inserted, duplicates: inputs.length - inserted };
  }

  async list(f: DataChangeFilter) {
    return this.rows
      .filter((r) => !f.source || r.source === f.source)
      .filter((r) => !f.module || r.module === f.module)
      .filter((r) => !f.table || r.table === f.table)
      .filter((r) => !f.recordId || r.recordId === f.recordId)
      .filter((r) => !f.actor || r.actor === f.actor)
      .filter((r) => !f.operation || r.operation === f.operation)
      .filter((r) => !f.traceId || r.traceId === f.traceId)
      .filter((r) => !f.from || r.at >= f.from)
      .filter((r) => !f.to || r.at <= f.to)
      .filter((r) => !f.cursor || r.id < f.cursor)
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .slice(0, f.limit);
  }

  async recordChanges(source: string, table: string, recordId: string, cap: number) {
    return this.rows
      .filter((r) => r.source === source && r.table === table && r.recordId === recordId)
      .sort((a, b) => a.seq - b.seq)
      .slice(-cap);
  }

  async byTrace(traceId: string, limit: number) {
    return this.rows
      .filter((r) => r.traceId === traceId)
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .slice(0, limit);
  }

  async countByTrace(traceIds: string[]) {
    const out = new Map<string, number>();
    for (const r of this.rows) {
      if (r.traceId && traceIds.includes(r.traceId))
        out.set(r.traceId, (out.get(r.traceId) ?? 0) + 1);
    }
    return out;
  }

  async sources() {
    const map = new Map<string, Date>();
    for (const r of this.rows) map.set(r.source, r.at);
    return [...map].map(([source, lastReceivedAt]) => ({ source, lastReceivedAt }));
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
